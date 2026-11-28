import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const VIDEOS = join(homedir(), "Desktop", "Bot videos");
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
const fromCron = (cron: string) => {
  const m = /^(\d+) (\d+) \* \* \*$/.exec(cron.trim());
  if (!m) return "";
  const total = (+m[2] * 60 + +m[1] + 330) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

// --- channels -----------------------------------------------------------------------------
async function channels() {
  const secrets = new Set((JSON.parse(await gh("secret", "list", "--json", "name")) as { name: string }[]).map((s) => s.name));
  return listChannels().sort((a, b) => Number(b === "news") - Number(a === "news")).map((id) => {
    const s = loadSettings(id);
    const has = (n: string) => secrets.has(`${s.secretPrefix}${n}`);
    return {
      id, name: s.channelName, kind: s.kind, language: s.language, time: fromCron(s.schedule), schedule: s.schedule,
      autoPublish: s.publish.autoPublish, topics: s.topics,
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
  const others = listChannels().filter((c) => c !== b.id).map((c) => loadSettings(c).schedule).filter(Boolean);
  if (cfg.schedule && others.includes(cfg.schedule as string)) throw new Error("Another channel already runs at that time; pick a different minute.");
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");

  const lines = listChannels().map((c) => [c, loadSettings(c).schedule] as const).filter(([, s]) => s)
    .map(([c, s]) => `    - cron: "${s}"   # ${c}`);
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
  return videosIn(folder, channel, runId);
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

    if (req.method !== "POST") return json(res, 404, { error: "not found" });
    const b = await body(req);
    if (p === "/api/generate") {
      const channel = str(b.channel, 40);
      if (!listChannels().includes(channel)) throw new Error("Pick a channel");
      const make = ["everything", "shorts only", "long video only"].includes(str(b.make)) ? str(b.make) : "everything";
      const minutes = str(b.minutes, 4);
      if (minutes && !(+minutes >= 1 && +minutes <= 15)) throw new Error("Minutes must be 1 to 15");
      await gh("workflow", "run", "script.yml", "-f", `channel=${channel}`, "-f", `make=${make}`,
        "-f", `query=${str(b.query, 200)}`, "-f", `minutes=${minutes}`);
      return json(res, 200, { ok: true });
    }
    const runId = str(b.runId, 20);
    if (p === "/api/download") {
      if (!/^\d+$/.test(runId)) throw new Error("Bad run");
      const channel = listChannels().includes(str(b.channel, 40)) ? str(b.channel, 40) : "news";
      return json(res, 200, await download(runId, channel));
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
