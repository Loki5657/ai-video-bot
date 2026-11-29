import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channelId, loadSettings, type Settings } from "../config";
import type { PublishManifest } from "../types";
import { facebookConfigured, facebookVideoSource, instagramConfigured, postFacebookReel, postInstagramReel } from "./meta";
import { uploadToYoutube, youtubeConfigured } from "./youtube";

// Phase 3: posts a day's videos. Platforms without keys are skipped, so this is safe to run any time.
//   npm run publish                 -> newest folder in out/
//   npm run publish -- --dir=PATH   -> a folder with publish.json (or one that contains date folders)
//   --auto                          -> only does something when settings.publish.autoPublish is true
//   --only=facebook,instagram       -> post only to these platforms (e.g. YouTube is uploaded by hand)
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.split("=")[1]?.split(",").map((p) => p.trim()).filter(Boolean) ?? [];
const auto = args.includes("--auto");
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
}

function loadPosts(): Post[] {
  return existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as { posts: Post[] }).posts : [];
}
function savePost(p: Post): void {
  const posts = [...loadPosts(), p].slice(-1000);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ posts }, null, 2)); // saved after every post, so a crash never re-posts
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

  const done = loadPosts();
  const failures: string[] = [];
  // Links to the channel's other platforms, right under the "Like · Share · Subscribe" line (or the first paragraph).
  const withLinks = (text: string, platform: "youtube" | "facebook" | "instagram") => {
    const names = { youtube: "▶️ YouTube", facebook: "📘 Facebook", instagram: "📸 Instagram" } as const;
    const lines = (Object.keys(names) as (keyof typeof names)[])
      .filter((p) => p !== platform && cfg.links[p]).map((p) => `${names[p]}: ${cfg.links[p]}`);
    if (!lines.length) return text;
    const parts = text.split("\n\n");
    const at = parts.findIndex((p) => p.includes("Subscribe"));
    parts.splice((at >= 0 ? at : 0) + 1, 0, lines.join("\n"));
    return parts.join("\n\n");
  };
  const job = async (platform: string, kind: string, language: string, configured: boolean, fn: () => Promise<string>) => {
    const label = `${platform} ${kind} (${language})`;
    if (only.length && !only.includes(platform)) return console.log(`  - ${label}: skipped (not chosen this time)`);
    if (!configured) return console.log(`  - ${label}: skipped, keys not set (see docs/SETUP.md)`);
    if (done.some((p) => p.date === m.date && (p.title ?? m.title) === m.title && p.platform === platform && p.kind === kind && p.language === language)) {
      return console.log(`  - ${label}: already posted`);
    }
    try {
      console.log(`  - ${label}: uploading...`);
      const id = await fn();
      savePost({ date: m.date, title: m.title, platform, kind, language, id, at: new Date().toISOString() });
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
      uploadToYoutube({ file: join(dir, long), title: m.title, description: withLinks(m.description, "youtube"), tags: m.tags,
        language: langCode(settings, m.language), privacy: cfg.youtube.privacy, madeForKids: settings.kind === "kids",
        thumbnail: m.thumbnail ? join(dir, m.thumbnail) : undefined }));
  }
  // Every short of a language: "English", plus extra shorts "English-2", "English-3" (e.g. kids teaser / best moment / lesson).
  const shortsOf = (lang: string) => Object.entries(m.shorts).filter(([k]) => k === lang || k.startsWith(`${lang}-`));
  // The video's own language is always posted (a Telugu channel's shorts are Telugu), plus any listed ones.
  const withOwn = (list: string[]) => [...new Set([m.language, ...list])];
  for (const lang of withOwn(cfg.youtube.shortLanguages)) {
    for (const [key, s] of shortsOf(lang)) {
      const name = s.title?.trim() || s.hook;
      const title = `${name.length > 88 ? `${name.slice(0, 85)}...` : name} #Shorts`;
      await job("youtube", "short", key, youtubeConfigured(), () =>
        uploadToYoutube({ file: join(dir, s.file), title, description: withLinks(s.caption, "youtube"), tags: m.tags,
          language: langCode(settings, lang), privacy: cfg.youtube.privacy, madeForKids: settings.kind === "kids" }));
    }
  }

  // Facebook and Instagram Reels
  for (const lang of withOwn(cfg.facebook.languages)) {
    for (const [key, s] of shortsOf(lang)) await job("facebook", "reel", key, facebookConfigured(), () => postFacebookReel(join(dir, s.file), withLinks(s.caption, "facebook")));
  }
  for (const lang of withOwn(cfg.instagram.languages)) {
    for (const [key, s] of shortsOf(lang)) await job("instagram", "reel", key, instagramConfigured(), () => postInstagramReel(join(dir, s.file), withLinks(s.caption, "instagram"), true, async () => {
      // The same short's Facebook Reel (posted just before, or on an earlier run)
      const fb = loadPosts().find((p) => p.date === m.date && (p.title ?? m.title) === m.title && p.platform === "facebook" && p.language === key);
      return fb ? facebookVideoSource(fb.id) : null;
    }));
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
