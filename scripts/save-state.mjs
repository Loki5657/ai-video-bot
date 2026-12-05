#!/usr/bin/env node
// Saves a run's changes to state/, drafts/ and publish-queue/ on top of the LATEST main, merging JSON records instead of
// overwriting them. Usage: node scripts/save-state.mjs "<commit message>" state drafts publish-queue
//
// Why (Dec 4 2026): two runs saved state/farm/published.json at the same time; "git pull --rebase -X theirs" kept one
// run's whole file, the other run's posts vanished from the records, and a retry then posted a Reel a second time.
// Here each changed file is applied as a change to a fresh checkout of origin/main: added/changed files are copied (JSON
// records under state/ are merged: lists are joined without duplicates), deleted files are deleted. Push; if someone
// pushed in between, start again from their version (up to 6 times).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const [message = "Update state", ...paths] = process.argv.slice(2);
const git = (args, cwd = ".") => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const keyOf = (x) => JSON.stringify(x && typeof x === "object"
  ? ("id" in x ? { id: x.id, platform: x.platform, kind: x.kind, language: x.language } : x) : x);
function merge(theirs, mine) {
  if (Array.isArray(theirs) && Array.isArray(mine)) {
    const have = new Set(theirs.map(keyOf));
    return [...theirs, ...mine.filter((x) => !have.has(keyOf(x)))];
  }
  if (theirs && mine && typeof theirs === "object" && typeof mine === "object") {
    const out = { ...theirs };
    for (const k of Object.keys(mine)) out[k] = k in theirs ? merge(theirs[k], mine[k]) : mine[k];
    return out;
  }
  return mine;
}

const present = paths.filter((p) => existsSync(p));
if (!present.length) process.exit(0);
git(["add", "-A", ...present]);
const changes = git(["diff", "--cached", "--name-status", "HEAD", "--", ...present]).trim().split("\n").filter(Boolean)
  .map((l) => { const [st, ...rest] = l.split("\t"); return { st: st[0], path: rest[rest.length - 1], from: st[0] === "R" ? rest[0] : null }; });
if (!changes.length) { console.log("Nothing to save."); process.exit(0); }

for (let attempt = 1; ; attempt++) {
  git(["fetch", "-q", "origin", "main"]);
  const wt = mkdtempSync(join(tmpdir(), "state-"));
  git(["worktree", "add", "-q", "--detach", wt, "origin/main"]);
  try {
    for (const c of changes) {
      const dest = join(wt, c.path);
      if (c.from) rmSync(join(wt, c.from), { force: true });
      if (c.st === "D") { rmSync(dest, { force: true }); continue; }
      mkdirSync(dirname(dest), { recursive: true });
      if (c.path.startsWith("state/") && c.path.endsWith(".json") && existsSync(dest)) {
        const merged = merge(JSON.parse(readFileSync(dest, "utf8")), JSON.parse(readFileSync(c.path, "utf8")));
        writeFileSync(dest, `${JSON.stringify(merged, null, 2)}\n`);
      } else cpSync(c.path, dest);
    }
    git(["add", "-A", ...paths.filter((p) => existsSync(join(wt, p)) || changes.some((c) => c.path.startsWith(p)))], wt);
    if (!git(["status", "--porcelain"], wt).trim()) { console.log("Nothing new to save."); break; }
    git(["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-q", "-m", message], wt);
    git(["push", "-q", "origin", "HEAD:main"], wt);
    console.log(`Saved (${changes.length} file(s)) on try ${attempt}.`);
    break;
  } catch (e) {
    if (attempt >= 6) throw e;
    console.log(`Save try ${attempt} failed (${String(e.stderr || e.message).slice(0, 120)}), trying again on the newest version...`);
    execFileSync("sleep", [String(3 * attempt)]);
  } finally {
    git(["worktree", "remove", "--force", wt]);
  }
}
