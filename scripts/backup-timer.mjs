#!/usr/bin/env node
// Backup for GitHub's timers (they sometimes stop for a repository for hours or days).
// Run every 15 minutes on the Mac (scripts/install-backup-timer.sh sets that up). For each of today's daily runs
// whose time has come (India time) and that no run has started yet today, it starts it with "Run workflow".
// It also posts a due post-queue item and starts the weekly compilations. It never starts the same thing twice:
// any run already there for that time today (GitHub's own, or an earlier backup start, even a failed one) counts.
// Late GitHub runs that come after a backup start are stopped by the guard in script.yml.
import { execFileSync } from "node:child_process";

const REPO = process.env.REPO || "Loki5657/ai-video-bot";
const LATEST_HOURS = 10; // a run more than this late is left out (the next day's run comes instead)
const DRY = Boolean(process.env.DRY_RUN); // DRY_RUN=1: only says what it would start
// Home internet drops for a moment now and then: each call is tried 3 times before this check gives up
// (the next check comes 15 minutes later anyway).
const gh = (...a) => {
  if (DRY && a[0] === "workflow") return console.log(`  (dry run) gh ${a.join(" ")}`), "";
  for (let i = 1; ; i++) {
    try { return execFileSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60e3 }); }
    catch (e) { if (i >= 3 || a[0] === "workflow") throw e; execFileSync("sleep", [String(10 * i)]); }
  }
};
const json = (...a) => JSON.parse(gh(...a));
const log = (m) => console.log(`${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}  ${m}`);

const IST = 5.5 * 3600e3;
const now = process.env.NOW ? Date.parse(process.env.NOW) : Date.now(); // NOW=... pretends another time (testing)
const today = new Date(now + IST).toISOString().slice(0, 10);
const midnight = Date.parse(`${today}T00:00:00+05:30`);
const weekday = new Date(now + IST).getUTCDay();
// "43 2 * * *" (UTC) -> today's time in ms; only plain daily "M H * * *" and weekly "M H * * D" lines.
const timeOf = (cron) => {
  const [m, h, , , dow] = cron.trim().split(/\s+/);
  let t = Date.parse(`${today}T${h.padStart(2, "0")}:${m.padStart(2, "0")}:00Z`);
  if (t < midnight) t += 24 * 3600e3; // late-evening UTC times are the next India day
  if (t >= midnight + 24 * 3600e3) t -= 24 * 3600e3;
  const days = dow === "*" ? null : new Set(dow.split(",").flatMap((p) => {
    const [a, b] = p.split("-").map(Number);
    return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }));
  return { t, dow: days ? [...days][0] : null, days };
};
const GRACE = 10 * 60e3; // GitHub gets the first 10 minutes
const due = (t) => t + GRACE <= now && now - t < LATEST_HOURS * 3600e3;
const runsToday = (workflow) => json("run", "list", "-R", REPO, "--workflow", workflow, "--created", `>=${new Date(midnight).toISOString()}`,
  "--limit", "100", "--json", "displayTitle,event,status,conclusion,createdAt");
const file = (path) => Buffer.from(json("api", `repos/${REPO}/contents/${path}`).content, "base64").toString("utf8");

// 1. Daily videos (config/channels/*.json: "schedule" or "schedules" [{cron, format, from}]).
const runs = runsToday("script.yml");
for (const f of json("api", `repos/${REPO}/contents/config/channels`).filter((x) => x.name.endsWith(".json"))) {
  const ch = f.name.replace(/\.json$/, "");
  const c = JSON.parse(file(`config/channels/${f.name}`));
  const slots = [...(c.schedule?.trim() ? [{ cron: c.schedule }] : []), ...(c.schedules ?? [])];
  for (const s of slots) {
    if (s.from && today < s.from) continue;
    const { t, days } = timeOf(s.cron);
    if (days && !days.has(weekday)) continue; // a weekday time: not today
    if (!due(t)) continue;
    const fmt = s.format ? ` | ${s.format}` : "";
    // Only runs created from 30 minutes before this slot count (a channel can have 2 slots of the same kind a day).
    const started = runs.filter((r) => !r.createdAt || Date.parse(r.createdAt) >= t - 30 * 60e3).some((r) => r.displayTitle.startsWith(`${s.cron.trim()} |`)
      || (r.displayTitle.startsWith(`${ch} |`) && r.displayTitle.endsWith(`${fmt} | auto`) && (fmt || !/ \| (song|rhyme|story) \| auto$/.test(r.displayTitle))));
    if (started) continue;
    log(`starting ${ch}${fmt} (due ${new Date(t + IST).toISOString().slice(11, 16)} IST, GitHub's timer did not start it)`);
    gh("workflow", "run", "script.yml", "-R", REPO, "-f", `channel=${ch}`, "-f", `format=${s.format ?? "default"}`, "-f", "auto=true");
  }
}

// 1b. The daily planner chain (at.yml "plan"): if no planner is waiting for tomorrow, book one (GitHub sometimes loses
// a long-waiting run, which would stop all following days).
try {
  const tomorrow = new Date(now + IST + 24 * 3600e3).toISOString().slice(0, 10);
  const waiting = json("run", "list", "-R", REPO, "--workflow", "at.yml", "--limit", "100", "--json", "displayTitle,status")
    .filter((r) => r.status !== "completed" && r.displayTitle.includes(`at ${tomorrow}T`) && r.displayTitle.includes("| plan"));
  if (!waiting.length) {
    log(`no planner waiting for ${tomorrow}: booking one`);
    gh("workflow", "run", "at.yml", "-R", REPO, "-f", `at=${tomorrow}T00:05:00+05:30`, "-f", "workflow=plan", "-f", "fields=");
  }
} catch (e) { log(`planner check failed: ${e.message.slice(0, 120)}`); }

// 2. Post queue: an item whose time has come, when no posting run is going on.
try {
  const items = json("api", `repos/${REPO}/contents/publish-queue`).filter((x) => x.name.endsWith(".json"));
  const ready = items.map((x) => JSON.parse(file(`publish-queue/${x.name}`))).filter((x) => Date.parse(x.at) <= now);
  const busy = runsToday("publish.yml").some((r) => r.status !== "completed");
  if (ready.length && !busy) {
    log(`posting a due queue item (${ready.length} due)`);
    gh("workflow", "run", "publish.yml", "-R", REPO, "-f", "run_id=queue");
  }
} catch { /* no publish-queue folder: nothing waiting */ }

// 3. Weekly compilations (compile.yml: Sunday songs, Wednesday stories).
const comps = runsToday("compile.yml");
for (const [cron, format] of []) { // compilations paused 2026-12-03 (Shorts only: no long videos to compile)
  const { t, dow } = timeOf(cron);
  if (dow !== weekday || !due(t)) continue;
  if (comps.some((r) => r.displayTitle.endsWith(`| ${format}`))) continue;
  log(`starting the ${format} compilation`);
  gh("workflow", "run", "compile.yml", "-R", REPO, "-f", "channel=kids", "-f", `format=${format}`);
}
