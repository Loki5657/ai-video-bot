import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import Parser from "rss-parser";
import { listChannels, loadSettings } from "../config";
import { searchNews } from "../news/fetch";

// Video Studio: a small web page on this Mac to pick a channel and topic, start a video,
// watch it, and post it. Run with "npm run studio". It only listens on 127.0.0.1 and uses
// your logged-in GitHub CLI (gh); no keys are stored or shown here.

const PORT = Number(process.env.STUDIO_PORT) || 4321;
const TOKEN = randomBytes(16).toString("hex"); // every request must carry it, so other websites cannot use the Studio
const ROOT = process.cwd();
// Videos are made and posted on GitHub; this Mac only keeps a copy of the ones you open to watch, in a hidden
// cache folder (not the Desktop), and deletes each copy KEEP_DAYS after it was downloaded (GitHub keeps them 3 days too).
const VIDEOS = join(homedir(), "Library", "Caches", "ai-video-bot", "videos");
const KEEP_DAYS = 3;
const WORKFLOW = join(ROOT, ".github", "workflows", "script.yml");
const run = promisify(execFile);

const gh = async (...args: string[]) => (await run("gh", args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })).stdout;
const git = async (...args: string[]) => (await run("git", args, { cwd: ROOT })).stdout;

// --- time: the Studio shows India time; GitHub cron is UTC -------------------------------
const toCron = (ist: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(ist.trim());
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error("Time must look like 06:00");
  const total = (((+m[1] * 60 + +m[2] - 330) % 1440) + 1440) % 1440;
  return `${total % 60} ${Math.floor(total / 60)} * * *`;
};
/** Weekdays of a cron's last field ("*", "1-5", "0,6"); null = every day. */
const daysOf = (cron: string) => {
  const dow = cron.trim().split(/\s+/)[4] ?? "*";
  if (dow === "*") return null;
  return new Set(dow.split(",").flatMap((p) => { const [a, b] = p.split("-").map(Number); return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i); }));
};
const fromCron = (cron: string) => {
  const m = /^(\d+) (\d+) \* \* (?:\*|[\d,-]+)$/.exec(cron.trim());
  if (!m) return "";
  const total = (+m[2] * 60 + +m[1] + 330) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

// --- channels -----------------------------------------------------------------------------
// Which accounts are connected changes rarely: ask GitHub at most every 5 minutes.
let secretCache: { at: number; names: Set<string> } | null = null;
async function secretNames() {
  if (!secretCache || Date.now() - secretCache.at > 5 * 60_000) {
    secretCache = { at: Date.now(), names: new Set((JSON.parse(await gh("secret", "list", "--json", "name")) as { name: string }[]).map((s) => s.name)) };
  }
  return secretCache.names;
}

async function channels() {
  const secrets = await secretNames();
  return listChannels().sort((a, b) => Number(b === "news") - Number(a === "news")).map((id) => {
    const s = loadSettings(id);
    const has = (n: string) => secrets.has(`${s.secretPrefix}${n}`);
    return {
      id, name: s.channelName, kind: s.kind, language: s.language, time: fromCron(s.schedule || s.schedules[0]?.cron || ""), schedule: s.schedule,
      // Today's slots only (a weekly schedule has other times on other days).
      times: [...(s.schedule?.trim() ? [{ cron: s.schedule }] : []), ...s.schedules]
        .filter((x: { cron: string }) => { const d = daysOf(x.cron); return !d || d.has(new Date(Date.now() + 330 * 60_000).getUTCDay()); })
        .map((x: { cron: string; format?: string; from?: string }) => ({ time: fromCron(x.cron), cron: x.cron.trim(), format: x.format ?? "", from: x.from ?? "" }))
        .filter((x) => x.time).sort((a, b) => a.time.localeCompare(b.time)),
      autoPublish: s.publish.autoPublish, topics: s.topics, links: s.publish.links, shortsFor: s.publish.youtube.shortsFor, shortsSkipDays: s.publish.youtube.shortsSkipDays,
      accounts: { youtube: has("YT_REFRESH_TOKEN"), facebook: has("FB_PAGE_ID"), instagram: has("IG_USER_ID") },
      setup: id === "news" ? "" : ` -- --channel=${id}`,
    };
  });
}

/** Saves a channel's name / daily time / auto-post, rewrites the workflow's schedule lines, commits and pushes. */
async function saveChannel(b: { id: string; name?: string; time?: string; autoPublish?: boolean }) {
  if (!listChannels().includes(b.id)) throw new Error("Unknown channel");
  const file = join(ROOT, "config", "channels", `${b.id}.json`);
  const cfg = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { publish?: Record<string, unknown> };
  if (typeof b.name === "string" && b.name.trim()) cfg.channelName = b.name.trim().slice(0, 60);
  if (typeof b.time === "string") cfg.schedule = b.time.trim() ? toCron(b.time) : "";
  if (typeof b.autoPublish === "boolean") cfg.publish = { ...(cfg.publish ?? {}), autoPublish: b.autoPublish };

  // Two channels cannot share a time: a scheduled run finds its channel by the time it fired.
  const timesOf = (c: string) => { const st = loadSettings(c); return [st.schedule, ...st.schedules.map((x) => x.cron)].filter(Boolean); };
  const others = [...listChannels().filter((c) => c !== b.id).flatMap(timesOf), ...loadSettings(b.id).schedules.map((x) => x.cron)];
  if (cfg.schedule && others.includes(cfg.schedule as string)) throw new Error("Another channel already runs at that time; pick a different minute.");
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");

  // Every channel's daily time, plus each kind of video with its own time (kids: song, rhyme, story).
  const lines = listChannels().flatMap((c) => {
    const st = loadSettings(c);
    return [...(st.schedule ? [`    - cron: "${st.schedule}"   # ${c}`] : []),
      ...st.schedules.filter((x) => !x.from || x.from < "2090").map((x) => `    - cron: "${x.cron}"   # ${c} ${x.format ?? ""}`.trimEnd())];
  });
  const yml = readFileSync(WORKFLOW, "utf8");
  const block = lines.length ? `  schedule:\n${lines.join("\n")}\n` : "  # (no channel has a daily time)\n";
  const next = yml.replace(/(  # BEGIN schedules[^\n]*\n)[\s\S]*?(  # END schedules)/, `$1${block}$2`);
  if (next === yml && !yml.includes("# BEGIN schedules")) throw new Error("Schedule markers missing in script.yml");
  writeFileSync(WORKFLOW, next);

  await git("add", file, WORKFLOW);
  const changed = await git("diff", "--cached", "--name-only");
  if (changed.trim()) {
    await git("commit", "-q", "-m", `Studio: update ${b.id} channel settings`);
    await git("pull", "--rebase", "-q");
    await git("push", "-q");
  }
}

// --- topics ---------------------------------------------------------------------------------
type TrendItem = { title: string; traffic?: string; news?: { title?: string; url?: string; source?: string }[] };
async function trends() {
  const parser: Parser<object, Record<string, unknown>> = new Parser({
    customFields: { item: [["ht:approx_traffic", "traffic"], ["ht:news_item", "news", { keepArray: true }]] },
  });
  const feed = await parser.parseURL("https://trends.google.com/trending/rss?geo=IN");
  return feed.items.slice(0, 20).map((i) => {
    const news = (i.news as Record<string, string[]>[] | undefined) ?? [];
    return {
      title: String(i.title ?? ""), traffic: String(i.traffic ?? ""),
      news: news.slice(0, 2).map((n) => ({ title: n["ht:news_item_title"]?.[0], url: n["ht:news_item_url"]?.[0], source: n["ht:news_item_source"]?.[0] })),
    } satisfies TrendItem;
  });
}

// --- runs -----------------------------------------------------------------------------------
async function runs() {
  const list = JSON.parse(await gh("run", "list", "--workflow", "script.yml", "--limit", "25", "--json",
    "databaseId,displayTitle,status,conclusion,createdAt,event,url")) as Record<string, unknown>[];
  const crons = new Map(listChannels().map((c) => [loadSettings(c).schedule, c]));
  return list.map((r) => {
    // Title is "<channel or cron> | <topic>"; runs from before channels existed are news runs.
    const title = String(r.displayTitle);
    const [who, what] = title.includes(" | ") ? title.split(" | ") : ["news", "daily topic"];
    const channel = listChannels().includes(who) ? who : crons.get(who) ?? "news";
    const folder = join(VIDEOS, channel, String(r.databaseId));
    return { ...r, channel, topic: what ?? "", downloaded: existsSync(folder) ? videosIn(folder, channel, String(r.databaseId)) : null };
  });
}

function videosIn(folder: string, channel: string, runId: string) {
  const found: { name: string; url: string }[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mp4|jpg|txt)$/.test(f)) found.push({ name: f, url: `/videos/${channel}/${runId}/${relative(folder, p).split(sep).join("/")}?t=${TOKEN}` });
    }
  };
  walk(folder);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

async function download(runId: string, channel: string) {
  const folder = join(VIDEOS, channel, runId);
  mkdirSync(folder, { recursive: true });
  await gh("run", "download", runId, "-n", "videos", "-D", folder);
  const now = new Date();
  utimesSync(folder, now, now); // the 3 days count from this download
  return videosIn(folder, channel, runId);
}

/** Deletes downloaded copies older than KEEP_DAYS (checked when the Studio starts and every hour). */
function cleanVideos() {
  if (!existsSync(VIDEOS)) return;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  let removed = 0;
  for (const channel of readdirSync(VIDEOS)) {
    const dir = join(VIDEOS, channel);
    if (!statSync(dir).isDirectory()) continue;
    for (const id of readdirSync(dir)) {
      const folder = join(dir, id);
      if (statSync(folder).mtimeMs < cutoff) { rmSync(folder, { recursive: true, force: true }); removed++; }
    }
  }
  if (removed) console.log(`Deleted ${removed} downloaded video folder(s) older than ${KEEP_DAYS} days.`);
}
cleanVideos();
setInterval(cleanVideos, 3600 * 1000).unref();

// --- drafts: every script is saved in drafts/<id>/ (id = the run that wrote it) -----------------
const DRAFTS = join(ROOT, "drafts");
let gitQueue: Promise<unknown> = Promise.resolve();
/** Git steps one at a time (the page may ask for two things at once). */
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = gitQueue.then(fn, fn);
  gitQueue = next.catch(() => {});
  return next;
};
let lastPull = 0;
const pull = () => serial(async () => {
  if (Date.now() - lastPull < 60_000) return; // at most once a minute: keeps every page fast
  await git("pull", "--rebase", "--autostash", "-q").catch(() => {});
  lastPull = Date.now();
});

const draftFile = (id: string) => {
  if (!/^[\w-]+$/.test(id)) throw new Error("Bad draft id");
  const ok = join(DRAFTS, id, "script.json");
  const rejected = join(DRAFTS, id, "script.rejected.json");
  return existsSync(ok) ? ok : existsSync(rejected) ? rejected : null;
};

/** Finished runs that made videos, newest first: draft id -> run ids (the run that wrote the draft, plus re-renders). */
async function videoRuns(): Promise<Map<string, { id: string; at: string }[]>> {
  type Run = { databaseId: number; displayTitle: string; status: string; conclusion: string; createdAt: string };
  const list = async (wf: string) => JSON.parse(await gh("run", "list", "--workflow", wf, "--limit", "60", "--json",
    "databaseId,displayTitle,status,conclusion,createdAt").catch(() => "[]")) as Run[];
  const [renders, scripts] = await Promise.all([list("render.yml"), list("script.yml")]);
  const map = new Map<string, { id: string; at: string }[]>();
  const add = (draft: string, r: Run) => map.set(draft, [...(map.get(draft) ?? []), { id: String(r.databaseId), at: r.createdAt }]);
  for (const r of renders) {
    const m = /^draft (\S+) \|/.exec(r.displayTitle);
    if (m && r.conclusion === "success" && !r.displayTitle.includes("script only")) add(m[1], r);
  }
  for (const r of scripts) if (r.conclusion === "success" && !r.displayTitle.includes("script only")) add(String(r.databaseId), r);
  for (const v of map.values()) v.sort((a, b) => b.at.localeCompare(a.at));
  return map;
}

async function drafts(channel: string) {
  await pull();
  if (!existsSync(DRAFTS)) return [];
  const videos = await videoRuns();
  return readdirSync(DRAFTS).filter((id) => draftFile(id)).map((id) => {
    const f = draftFile(id)!;
    const s = JSON.parse(readFileSync(f, "utf8"));
    return { id, channel: s.channel ?? "news", title: s.title, date: s.date, kind: s.kind ?? s.topic, revisions: s.revisions ?? 0,
      rejected: f.endsWith("rejected.json"), issues: s.safety?.issues ?? [], latestVideoRun: videos.get(id)?.[0]?.id ?? null };
  }).filter((d) => !channel || d.channel === channel).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true })).slice(0, 40);
}

async function draft(id: string) {
  await pull();
  const f = draftFile(id);
  if (!f) throw new Error("Draft not found (it may still be writing).");
  const history = existsSync(join(DRAFTS, id, "history.jsonl"))
    ? readFileSync(join(DRAFTS, id, "history.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const renders = (JSON.parse(await gh("run", "list", "--workflow", "render.yml", "--limit", "60", "--json",
    "databaseId,displayTitle,status,conclusion,createdAt,url")) as { displayTitle: string }[])
    .filter((r) => r.displayTitle.startsWith(`draft ${id} |`));
  const first = JSON.parse(await gh("run", "view", id, "--json", "databaseId,displayTitle,status,conclusion,createdAt,url").catch(() => "null"));
  const script = JSON.parse(readFileSync(f, "utf8"));
  const runs = [...renders, ...(first ? [first] : [])].map((r) => {
    const rid = String((r as { databaseId: number }).databaseId);
    const folder = join(VIDEOS, script.channel ?? "news", rid);
    return { ...r, downloaded: existsSync(folder) ? videosIn(folder, script.channel ?? "news", rid) : null };
  });
  return { id, rejected: f.endsWith("rejected.json"), script, history, runs };
}

/** Saves your own edits to a draft (text, cards, photos/pictures, title...), then uploads it. */
async function saveDraft(id: string, edits: Record<string, unknown>) {
  const f = draftFile(id);
  if (!f || f.endsWith("rejected.json")) throw new Error("Only approved drafts can be edited.");
  const script = JSON.parse(readFileSync(f, "utf8"));
  const sceneFields = (list: unknown, old: Record<string, unknown>[]) => {
    if (!Array.isArray(list)) return old;
    return list.map((x: Record<string, unknown>, i) => {
      const o = old[i] ?? { visual_keywords: ["background"] };
      const t = (k: string, max: number) => (typeof x[k] === "string" ? (x[k] as string).trim().slice(0, max) || null : o[k] ?? null);
      return { ...o, text: t("text", 2000) ?? o.text, card: t("card", 60), photo: t("photo", 120), picture: t("picture", 1000) };
    }).filter((sc) => typeof sc.text === "string" && sc.text.length >= 5);
  };
  if (typeof edits.title === "string" && edits.title.trim()) script.title = edits.title.trim().slice(0, 100);
  if (typeof edits.description === "string") script.description = edits.description.slice(0, 5000);
  script.long.scenes = sceneFields(edits.longScenes, script.long.scenes);
  script.short.scenes = sceneFields(edits.shortScenes, script.short.scenes);
  if (typeof edits.hook === "string" && edits.hook.trim()) script.short.hook = edits.hook.trim();
  if (typeof edits.caption === "string") script.short.caption = edits.caption;
  script.revisions = (script.revisions ?? 0) + 1;
  await serial(async () => {
    writeFileSync(f, JSON.stringify(script, null, 2));
    appendFileSync(join(DRAFTS, id, "history.jsonl"), JSON.stringify({ at: new Date().toISOString(), feedback: "(your own edits)", applied: true }) + "\n");
    await git("add", join(DRAFTS, id));
    await git("commit", "-q", "-m", `Draft ${id}: edited in the Studio`);
    await git("pull", "--rebase", "-q");
    await git("push", "-q");
  });
}

// --- stats (collected on GitHub by the Stats workflow into stats/<channel>/) -------------------
async function stats(channel: string, fresh = false) {
  if (!listChannels().includes(channel)) throw new Error("Unknown channel");
  if (fresh) lastPull = 0; // a stats update just finished: fetch the new numbers now
  await pull();
  const dir = join(ROOT, "stats", channel);
  const latest = existsSync(join(dir, "latest.json")) ? JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) : null;
  const history = existsSync(join(dir, "history.jsonl"))
    ? readFileSync(join(dir, "history.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const [run] = JSON.parse(await gh("run", "list", "--workflow", "stats.yml", "--limit", "1", "--json", "status,conclusion,createdAt,url")) as Record<string, unknown>[];
  return { latest, history, lastRun: run ?? null };
}

/** Everything the Home screen shows, for every channel at once: accounts, key numbers, latest posts. */
// --- today: what happened to each daily slot (posted, being made, draft, failed...) -----------
type Post = { date: string; title?: string; platform: string; kind: string; language: string; id: string; at: string; run?: string };
type Slot = { time: string; cron: string; format: string; from: string };
type GhRun = { databaseId: number; displayTitle: string; status: string; conclusion: string; createdAt: string; url: string };
const IST_MS = 330 * 60_000;
const istDate = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const istHM = (ms: number) => new Date(ms + IST_MS).toISOString().slice(11, 16);
const STEP: Record<string, string> = { "Generate script": "Writing the script", "Make videos": "Making the video",
  "Install video tools": "Getting ready", "Publish (only if autoPublish is true in config/settings.json)": "Posting" };

async function stepOf(id: number): Promise<string> {
  try {
    const jobs = JSON.parse(await gh("run", "view", String(id), "--json", "jobs")) as { jobs: { steps: { name: string; status: string }[] }[] };
    const step = jobs.jobs.flatMap((j) => j.steps).find((x) => x.status === "in_progress");
    return step ? STEP[step.name] ?? "Getting ready" : "Starting";
  } catch { return "Working"; }
}

async function todayOf(c: { id: string; times: Slot[] }, runs: GhRun[], posts: Post[]) {
  const now = Date.now(), today = istDate(now), hm = istHM(now);
  const single = c.times.length === 1;
  return Promise.all(c.times.map(async (t) => {
    const base = { time: t.time, format: t.format || "video" };
    if (t.from && today < t.from) return { ...base, state: "later", from: t.from };
    const fmt = t.format ? ` | ${t.format}` : "";
    // Several runs can start for one slot (planner, starters, GitHub's timer); the extra ones stop themselves.
    // Show the one that posted, else one still making, else a failed one, else the newest.
    const cands = runs.filter((r) => istDate(Date.parse(r.createdAt)) === today && (r.displayTitle.startsWith(`${t.cron} |`)
      || (r.displayTitle.startsWith(`${c.id} |`) && r.displayTitle.endsWith(`${fmt} | auto`) && (fmt !== "" || single))));
    const run = cands.find((r) => posts.some((p) => p.run === String(r.databaseId)))
      ?? cands.find((r) => r.status !== "completed") ?? cands.find((r) => r.conclusion === "failure") ?? cands[0];
    if (!run) {
      if (hm < t.time) return { ...base, state: "upcoming" };
      const late = (Date.parse(`${today}T${t.time}:00+05:30`) - now) / -60_000;
      return { ...base, state: late < 30 ? "starting" : "missed" };
    }
    const mine = posts.filter((p) => p.run === String(run.databaseId));
    const done = { youtube: mine.some((p) => p.platform === "youtube" && p.kind === "long"),
      short: mine.some((p) => p.platform === "youtube" && p.kind !== "long"),
      facebook: mine.some((p) => p.platform === "facebook"), instagram: mine.some((p) => p.platform === "instagram") };
    const info = { ...base, run: run.databaseId, url: run.url, title: mine[0]?.title ?? "", done, at: run.createdAt };
    if (run.status !== "completed") return { ...info, state: "making", step: await stepOf(run.databaseId) };
    if (mine.length) return { ...info, state: run.conclusion === "success" ? "posted" : "partial" };
    return { ...info, state: run.conclusion === "success" ? "draft" : "failed" };
  }));
}

async function overview() {
  await pull();
  const list = await channels();
  const runs = JSON.parse(await gh("run", "list", "--workflow", "script.yml", "--limit", "40", "--json",
    "databaseId,displayTitle,status,conclusion,createdAt,url").catch(() => "[]")) as GhRun[];
  return Promise.all(list.map(async (c) => {
    const dir = join(ROOT, "stats", c.id);
    const latest = existsSync(join(dir, "latest.json")) ? JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) : null;
    const pick = (p: string) => {
      const d = latest?.[p];
      return d?.ok ? { ok: true, name: d.name, url: d.url, allTime: d.allTime ?? {}, totals: d.totals ?? {} } : { ok: false, reason: d?.reason ?? null };
    };
    const file = join(ROOT, "state", c.id, "published.json");
    const all = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { posts: Post[] }).posts : [];
    const posts = all.slice(-8).reverse();
    return { ...c, statsAt: latest?.updatedAt ?? null, period: latest?.period ?? null,
      stats: { youtube: pick("youtube"), instagram: pick("instagram"), facebook: pick("facebook") }, posts,
      today: await todayOf(c, runs, all.slice(-60)) };
  }));
}

// --- http -----------------------------------------------------------------------------------
const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".jpg": "image/jpeg", ".txt": "text/plain; charset=utf-8" };

function sendFile(req: IncomingMessage, res: ServerResponse, file: string) {
  const size = statSync(file).size;
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? +range[1] : 0;
    const end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
    createReadStream(file).pipe(res);
  }
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 100_000) throw new Error("Too large");
  }
  return data ? (JSON.parse(data) as Record<string, unknown>) : {};
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const page = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.html"), "utf8");

createServer(async (req, res) => {
  try {
    // Only this Mac, by its own address (blocks DNS-rebinding tricks from websites).
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host ?? "")) return json(res, 403, { error: "forbidden" });
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(page.replace("__TOKEN__", TOKEN));
    }
    const token = req.headers["x-studio-token"] ?? url.searchParams.get("t");
    if (token !== TOKEN) return json(res, 401, { error: "Reload the Studio page." });

    if (url.pathname.startsWith("/videos/")) {
      const file = resolve(VIDEOS, decodeURIComponent(url.pathname.slice("/videos/".length)));
      if (!file.startsWith(VIDEOS + sep) || !existsSync(file)) return json(res, 404, { error: "not found" });
      return sendFile(req, res, file);
    }

    const p = url.pathname;
    if (req.method === "GET" && p === "/api/channels") return json(res, 200, await channels());
    if (req.method === "GET" && p === "/api/trends") return json(res, 200, await trends());
    if (req.method === "GET" && p === "/api/search") {
      const q = str(url.searchParams.get("q"));
      if (!q) return json(res, 400, { error: "Type something to search" });
      const items = await searchNews(q, 7 * 24);
      return json(res, 200, items.slice(0, 12).map((i) => ({ title: i.title, source: i.source, url: i.link, published: i.published })));
    }
    if (req.method === "GET" && p === "/api/runs") return json(res, 200, await runs());
    if (req.method === "GET" && p === "/api/overview") return json(res, 200, await overview());
    if (req.method === "GET" && p === "/api/stats") return json(res, 200, await stats(str(url.searchParams.get("channel"), 40), url.searchParams.get("fresh") === "1"));
    if (req.method === "GET" && p === "/api/drafts") return json(res, 200, await drafts(str(url.searchParams.get("channel"), 40)));
    if (req.method === "GET" && p === "/api/draft") return json(res, 200, await draft(str(url.searchParams.get("id"), 40)));

    if (req.method !== "POST") return json(res, 404, { error: "not found" });
    const b = await body(req);
    if (p === "/api/generate") {
      const channel = str(b.channel, 40);
      if (!listChannels().includes(channel)) throw new Error("Pick a channel");
      const make = ["everything", "shorts only", "long video only", "script only"].includes(str(b.make)) ? str(b.make) : "everything";
      const minutes = str(b.minutes, 4);
      if (minutes && !(+minutes >= 1 && +minutes <= 15)) throw new Error("Minutes must be 1 to 15");
      const language = ["default", "English", "Telugu"].includes(str(b.language)) ? str(b.language) : "default";
      await gh("workflow", "run", "script.yml", "-f", `channel=${channel}`, "-f", `make=${make}`,
        "-f", `query=${str(b.query, 200)}`, "-f", `minutes=${minutes}`, "-f", `language=${language}`);
      return json(res, 200, { ok: true });
    }
    const runId = str(b.runId, 20);
    if (p === "/api/download") {
      if (!/^\d+$/.test(runId)) throw new Error("Bad run");
      const channel = listChannels().includes(str(b.channel, 40)) ? str(b.channel, 40) : "news";
      return json(res, 200, await download(runId, channel));
    }
    if (p === "/api/stats/refresh") {
      const channel = str(b.channel, 40);
      if (!listChannels().includes(channel)) throw new Error("Unknown channel");
      await gh("workflow", "run", "stats.yml", "-f", `channel=${channel}`);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/draft/save") {
      await saveDraft(str(b.id, 40), (b.edits ?? {}) as Record<string, unknown>);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/draft/render") {
      const id = str(b.id, 40);
      const f = draftFile(id);
      if (!f || f.endsWith("rejected.json")) throw new Error("This draft did not pass the checks; write a new one.");
      const make = ["everything", "shorts only", "long video only", "script only"].includes(str(b.make)) ? str(b.make) : "everything";
      await gh("workflow", "run", "render.yml", "-f", `draft=${id}`, "-f", `make=${make}`, "-f", `feedback=${str(b.feedback, 1000)}`);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/publish") {
      if (!/^\d+$/.test(runId)) throw new Error("Bad run");
      await gh("workflow", "run", "publish.yml", "-f", `run_id=${runId}`);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/channel") {
      await saveChannel({ id: str(b.id, 40), name: b.name as string, time: b.time as string, autoPublish: b.autoPublish as boolean });
      return json(res, 200, { ok: true });
    }
    if (p === "/api/open-folder") {
      mkdirSync(VIDEOS, { recursive: true });
      spawn("open", [VIDEOS], { stdio: "ignore" });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    const msg = (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
    return json(res, 500, { error: msg.split("\n").slice(-3).join(" ") });
  }
}).listen(PORT, "127.0.0.1", () => {
  const link = `http://127.0.0.1:${PORT}/`;
  console.log(`Video Studio is running: ${link}\nKeep this window open while you use it. Press Ctrl+C to stop.`);
  if (!process.env.STUDIO_NO_OPEN) spawn("open", [link], { stdio: "ignore" }).on("error", () => {});
});
