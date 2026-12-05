import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channelId, loadSettings, type Settings } from "../config";
import type { PublishManifest } from "../types";
import { facebookConfigured, facebookVideoSource, instagramConfigured, postFacebookReel, postInstagramReel } from "./meta";
import { uploadToYoutube, youtubeConfigured } from "./youtube";
import { type Platform, withLinks } from "./links";
import { withProducts } from "./affiliate";
import { shortCover } from "./cover";
import { run } from "../video/exec";

// Phase 3: posts a day's videos. Platforms without keys are skipped, so this is safe to run any time.
//   npm run publish                 -> newest folder in out/
//   npm run publish -- --dir=PATH   -> a folder with publish.json (or one that contains date folders)
//   --auto                          -> only does something when settings.publish.autoPublish is true
//   --only=facebook,instagram       -> post only to these platforms (e.g. YouTube is uploaded by hand)
//   --all-shorts                    -> also the Shorts booked for later (owner asked to post everything now)
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.split("=")[1]?.split(",").map((p) => p.trim()).filter(Boolean) ?? [];
const auto = args.includes("--auto");
const allShortsNow = args.includes("--all-shorts");
const dirArg = args.find((a) => a.startsWith("--dir="))?.split("=")[1] ?? "out";

const stateDir = join("state", channelId());
const stateFile = join(stateDir, "published.json");
interface Post {
  date: string;
  title?: string; // several videos can be made on one day (e.g. a requested one-off)
  platform: string;
  kind: string;
  language: string;
  id: string;
  at: string;
  run?: string; // the GitHub run that made the video (compilations use only videos that were really posted)
}

function loadPosts(): Post[] {
  return existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as { posts: Post[] }).posts : [];
}
function savePost(p: Post): void {
  const posts = [...loadPosts(), p].slice(-1000);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ posts }, null, 2)); // saved after every post, so a crash never re-posts
}

// YouTube's upload limit: farm and kids share one Google project, about 6 uploads a day, reset at 1:30 PM IST
// (08:00 UTC). Past it an upload fails and its retries push the backlog into the next days (Dec 5: a late song's
// extra Shorts would have pushed every day after it over the limit). So once 6 are used, YouTube is skipped for
// that video (Facebook/Instagram still get it), and the next day starts in sync again.
const YT_DAILY_UPLOADS = 6;
const YT_SHARED_CHANNELS = ["farm", "kids"];
function youtubeUploadsSinceReset(): number {
  const reset = new Date();
  reset.setUTCHours(8, 0, 0, 0);
  if (reset.getTime() > Date.now()) reset.setUTCDate(reset.getUTCDate() - 1);
  return YT_SHARED_CHANNELS.map((c) => join("state", c, "published.json")).filter((f) => existsSync(f))
    .flatMap((f) => (JSON.parse(readFileSync(f, "utf8")) as { posts: Post[] }).posts)
    .filter((p) => p.platform === "youtube" && Date.parse(p.at) >= reset.getTime()).length;
}

function findManifest(dir: string): string {
  if (existsSync(join(dir, "publish.json"))) return dir;
  const dated = existsSync(dir)
    ? readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && existsSync(join(dir, d, "publish.json"))).sort()
    : [];
  if (!dated.length) throw new Error(`No publish.json found in ${dir}. Run "npm run video" first.`);
  return join(dir, dated[dated.length - 1]);
}

const langCode = (settings: Settings, language: string) =>
  (settings.video.voices[language]?.languageCode ?? "en").split("-")[0];

async function main(): Promise<number> {
  const settings = loadSettings();
  if (auto && !settings.publish.autoPublish) {
    console.log("Auto-publish is off (settings.publish.autoPublish). Review the videos, then run the \"Publish videos\" workflow.");
    return 0;
  }
  let dir: string;
  try {
    dir = findManifest(dirArg);
  } catch (e) {
    if (auto) return console.log((e as Error).message), 0; // nothing rendered today (e.g. video keys not set yet)
    throw e;
  }
  const m = JSON.parse(readFileSync(join(dir, "publish.json"), "utf8")) as PublishManifest;
  if ((m.channel ?? "news") !== settings.channel) {
    throw new Error(`These videos are for channel "${m.channel ?? "news"}" but this run is for "${settings.channel}". Nothing was posted.`);
  }
  const cfg = settings.publish;
  console.log(`\n== Publishing ${m.date}: ${m.title}`);

  // Owner's rule (2026-12-03): posts go out only between 07:00 and 22:00 India time. Outside it, the whole bundle is put in
  // the post queue for 07:05 (the daily planner runs a queue check then). --now posts anyway (a person asked for it).
  const istMin = Math.floor((Date.now() / 60000 + 330) % 1440);
  if ((istMin < 7 * 60 || istMin >= 22 * 60) && !args.includes("--now")) {
    const next = new Date(Date.now() + 330 * 60000 + (istMin < 7 * 60 ? 0 : 24 * 3600e3)).toISOString().slice(0, 10);
    const at = `${next}T07:05:00+05:30`;
    if (process.env.SOURCE_RUN) {
      mkdirSync("publish-queue", { recursive: true });
      const f = join("publish-queue", `${m.date}-${settings.channel}-window-${process.env.SOURCE_RUN}.json`);
      writeFileSync(f, `${JSON.stringify({ run_id: process.env.SOURCE_RUN, at, platforms: "all", note: `${m.title}: ready outside 07:00-22:00` }, null, 2)}\n`);
      console.log(`  Outside the posting hours (07:00-22:00 India): queued for ${at} (${f})`);
    } else console.log(`  Outside the posting hours (07:00-22:00 India): post it after 07:00 (or use --now)`);
    return 0;
  }

  const done = loadPosts();
  const failures: string[] = [];
  // Channel links, plus Amazon product links where they can be clicked (long YouTube video, Facebook).
  const links = (text: string, platform: Platform, short = false) =>
    withProducts(withLinks(text, platform, cfg.links), short && platform === "youtube" ? "youtube-short" : platform, m.products, cfg.affiliate.amazonTag);
  const job = async (platform: string, kind: string, language: string, configured: boolean, fn: () => Promise<string>) => {
    const label = `${platform} ${kind} (${language})`;
    // --only wins; the daily automatic run posts only to settings.publish.autoPublishTo.
    const allowed = only.length ? only : auto ? cfg.autoPublishTo : [];
    if (allowed.length && !allowed.includes(platform)) return console.log(`  - ${label}: skipped (not chosen this time)`);
    if (!configured) return console.log(`  - ${label}: skipped, keys not set (see docs/SETUP.md)`);
    if (done.some((p) => p.date === m.date && (p.title ?? m.title) === m.title && p.platform === platform && p.kind === kind && p.language === language)) {
      return console.log(`  - ${label}: already posted`);
    }
    if (platform === "youtube" && YT_SHARED_CHANNELS.includes(settings.channel)) {
      const used = youtubeUploadsSinceReset();
      if (used >= YT_DAILY_UPLOADS) return console.log(`  - ${label}: skipped, YouTube's ${YT_DAILY_UPLOADS} uploads for today are used (${used}; resets 1:30 PM IST)`);
    }
    try {
      console.log(`  - ${label}: uploading...`);
      const id = await fn();
      savePost({ date: m.date, title: m.title, platform, kind, language, id, at: new Date().toISOString(), ...(process.env.SOURCE_RUN ? { run: process.env.SOURCE_RUN } : {}) });
      console.log(`    posted: ${id}`);
    } catch (e) {
      failures.push(`${label}: ${(e as Error).message}`);
      console.error(`    FAILED: ${(e as Error).message}`);
    }
  };

  // YouTube: the long video, then Shorts
  const long = m.long;
  if (cfg.youtube.uploadLong && long) {
    await job("youtube", "long", m.language, youtubeConfigured(), () =>
      uploadToYoutube({ file: join(dir, long), title: m.title, description: links(m.description, "youtube"), tags: m.tags,
        language: langCode(settings, m.language), privacy: cfg.youtube.privacy, madeForKids: settings.kind === "kids",
        thumbnail: m.thumbnail ? join(dir, m.thumbnail) : undefined }));
  }
  // Every short of a language: "English", plus extra shorts "English-2", "English-3" (e.g. kids teaser / best moment / lesson).
  // One Short/Reel per video by default (the extra ones stay in the folder for posting by hand).
  // A Short with a later postAt (e.g. the kids' second song Short at 12:30) waits: it is put in the post queue below.
  const later = (s: { postAt?: string }) => !allShortsNow && Boolean(s.postAt && Date.parse(s.postAt) > Date.now());
  const shortsOf = (lang: string) => Object.entries(m.shorts).filter(([k, s]) => (k === lang || (cfg.allShorts && k.startsWith(`${lang}-`))) && !later(s));
  // The video's own language is always posted (a Telugu channel's shorts are Telugu), plus any listed ones.
  const withOwn = (list: string[]) => [...new Set([m.language, ...list])];
  // Kids: only some kinds of video get a YouTube Short (YouTube allows ~6 uploads a day for all channels together).
  const istDay = new Date(Date.now() + 330 * 60_000).getUTCDay();
  const skipToday = Boolean(m.format && (cfg.youtube.shortsSkipDays[m.format] ?? []).includes(istDay));
  const ytShorts = (!m.format || cfg.youtube.shortsFor.includes(m.format)) && !skipToday;
  if (skipToday) console.log(`  - youtube short: skipped today (compilation day: YouTube's ~6 uploads a day are used up)`);
  else if (!ytShorts) console.log(`  - youtube short: skipped (a ${m.format}'s Short goes to Facebook and Instagram only)`);
  // Every Short / Reel gets a cover picture (owner's rule, Dec 2026), made once per short from the video's thumbnail.
  const covers = new Map<string, string | null>();
  const coverOf = async (key: string, s: { file: string }) => {
    // Kids songs/rhymes: a full-screen frame of the Short itself (their Shorts fill the screen; the wide thumbnail would sit in blur).
    const kidsTall = m.format === "song" || m.format === "rhyme";
    if (!covers.has(key)) covers.set(key, await shortCover({ thumbnail: m.thumbnail && !kidsTall ? join(dir, m.thumbnail) : undefined,
      short: join(dir, s.file), out: join(dir, `cover-${key}.jpg`) }));
    return covers.get(key) ?? null;
  };
  for (const lang of ytShorts ? withOwn(cfg.youtube.shortLanguages) : []) {
    for (const [key, s] of shortsOf(lang)) {
      const name = s.title?.trim() || s.hook;
      const title = `${name.length > 88 ? `${name.slice(0, 85)}...` : name} #Shorts`;
      await job("youtube", "short", key, youtubeConfigured(), async () =>
        uploadToYoutube({ file: join(dir, s.file), title, description: links(s.caption, "youtube", true), tags: m.tags,
          language: langCode(settings, lang), privacy: cfg.youtube.privacy, madeForKids: settings.kind === "kids",
          thumbnail: (await coverOf(key, s)) ?? undefined }));
    }
  }

  // Facebook and Instagram Reels
  for (const lang of withOwn(cfg.facebook.languages)) {
    for (const [key, s] of shortsOf(lang)) await job("facebook", "reel", key, facebookConfigured(), async () => postFacebookReel(join(dir, s.file), links(s.caption, "facebook"), true, await coverOf(key, s)));
  }
  for (const lang of withOwn(cfg.instagram.languages)) {
    for (const [key, s] of shortsOf(lang)) await job("instagram", "reel", key, instagramConfigured(), async () => postInstagramReel(join(dir, s.file), links(s.caption, "instagram"), true, async () => {
      // The same short's Facebook Reel (posted just before, or on an earlier run)
      const fb = loadPosts().find((p) => p.date === m.date && (p.title ?? m.title) === m.title && p.platform === "facebook" && p.language === key);
      return fb ? facebookVideoSource(fb.id) : null;
    }, await coverOf(key, s)));
  }

  // Shorts for later: a post-queue item for each (posted by "Publish videos" when its time comes; see publish.yml).
  for (const [key, s] of Object.entries(m.shorts).filter(([, s]) => later(s))) {
    const runId = process.env.SOURCE_RUN;
    if (!runId) { console.log(`  - ${key}: to post at ${s.postAt} (post it then with "Publish videos")`); continue; }
    mkdirSync("publish-queue", { recursive: true });
    const f = join("publish-queue", `${m.date}-${settings.channel}-${key}.json`);
    writeFileSync(f, `${JSON.stringify({ run_id: runId, at: s.postAt, platforms: "all", note: `${m.title}: Short ${key}` }, null, 2)}\n`);
    console.log(`  - ${key}: queued for ${s.postAt} (${f})`);
    // Its own posting check 2 minutes later (the planner's fixed checks may be at other times, e.g. a late song's Shorts).
    if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY && s.postAt) {
      const check = new Date(Date.parse(s.postAt) + 2 * 60_000 + 330 * 60_000).toISOString().slice(0, 19) + "+05:30";
      await run("gh", ["workflow", "run", "at.yml", "-R", process.env.GITHUB_REPOSITORY, "-f", `at=${check}`, "-f", "workflow=publish.yml", "-f", "fields=run_id=queue"])
        .then(() => console.log(`    posting check booked for ${check}`)).catch((e: Error) => console.warn(`    (posting check not booked: ${e.message.slice(0, 100)})`));
    }
  }

  // Facebook/Instagram sometimes refuse a Reel and accept the same file 20-30 minutes later (Instagram 2207076,
  // Dec 2026): a retry is queued for 25 minutes later (07:05 next morning if that is past 22:00) and a timer is
  // started for it, so nobody has to do it by hand. "Publish videos" tries a queue item at most 3 times.
  const metaFailed = failures.some((f) => /^(instagram|facebook) /.test(f));
  // Each retry is a new numbered queue item (…-retry-<run>-1/2/3); after the 3rd it stops.
  const prevTry = Number(process.env.QUEUE_FILE?.match(/-retry-\d+-(\d+)\.json$/)?.[1] ?? 0);
  if (metaFailed && prevTry >= 3) console.warn("  Facebook/Instagram: 3 retries done, giving up on this one.");
  if (metaFailed && process.env.SOURCE_RUN && prevTry < 3) {
    const later = Date.now() + [25, 60, 120][prevTry] * 60_000; // Instagram often accepts the same file an hour later
    const minIst = Math.floor((later / 60000 + 330) % 1440);
    const day = new Date(later + 330 * 60000 + (minIst >= 22 * 60 ? 24 * 3600e3 : 0)).toISOString().slice(0, 10);
    const at = minIst >= 22 * 60 || minIst < 7 * 60 ? `${day}T07:05:00+05:30` : new Date(later + 330 * 60000).toISOString().slice(0, 19) + "+05:30";
    mkdirSync("publish-queue", { recursive: true });
    const f = join("publish-queue", `${m.date}-${settings.channel}-retry-${process.env.SOURCE_RUN}-${prevTry + 1}.json`);
    writeFileSync(f, `${JSON.stringify({ run_id: process.env.SOURCE_RUN, at, platforms: "facebook and instagram", ...(allShortsNow ? { all_shorts: true } : {}), note: `${m.title}: retry ${prevTry + 1} of 3 (Facebook/Instagram)` }, null, 2)}\n`);
    console.log(`  Facebook/Instagram retry queued for ${at} (${f})`);
    if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
      await run("gh", ["workflow", "run", "at.yml", "-R", process.env.GITHUB_REPOSITORY, "-f", `at=${at}`, "-f", "workflow=publish.yml", "-f", "fields=run_id=queue"])
        .then(() => console.log("  timer started for the retry")).catch((e: Error) => console.warn(`  (retry timer not started: ${e.message.slice(0, 100)})`));
    }
  }

  // Only Facebook/Instagram failed and a retry is queued: the run still counts as done (exit 0). A failed run is treated
  // as "nothing made" by the duplicate guard, and on Dec 4 that let two more videos be made for an already-posted slot.
  if (failures.length && metaFailed && failures.every((f) => /^(instagram|facebook) /.test(f)) && process.env.SOURCE_RUN) {
    console.warn(`\n${failures.length} Facebook/Instagram upload(s) failed; retry queued:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
    return 0;
  }
  if (failures.length) {
    console.error(`\n${failures.length} upload(s) failed:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
    return 1;
  }
  console.log("\nDone.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e: Error) => {
    console.error("\nFAILED:", e.message);
    process.exit(1);
  });
