import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettings, type Settings } from "../config";
import type { PublishManifest, Scene, ShortScript } from "../types";
import { sceneCaptions, titleCaption, type CaptionStyle } from "./captions";
import { duration, run } from "./exec";
import { Footage, footageSource } from "./footage";
import { concat, renderScene, thumbnail } from "./render";
import { speak, type Voice } from "./tts";

// Phase 2: turns out/DATE/script.json into a YouTube video, a thumbnail and one short per language.
// --mock: no API calls (tone instead of voice, plain background instead of footage) to test rendering.
const args = process.argv.slice(2);
const mock = args.includes("--mock");
// --mock-voice: real footage, but a tone instead of the voice (tests footage without a TTS key).
const mockVoice = mock || args.includes("--mock-voice");
// --shorts-only: skip the long YouTube video and thumbnail (quicker test of the Shorts).
const shortsOnly = args.includes("--shorts-only");
const dateArg = args.find((a) => a.startsWith("--date="))?.split("=")[1];
const scriptArg = args.find((a) => a.startsWith("--script="))?.split("=")[1]; // render any script file (used by the test workflow)

interface Script {
  date: string;
  title: string;
  description: string;
  tags: string[];
  sources: string[];
  language: string;
  long: { scenes: Scene[] };
  short: ShortScript;
  shortTranslations?: Record<string, ShortScript>;
}

type Layout = Omit<CaptionStyle, "font">;
const LONG: Layout = { width: 1920, height: 1080, fontSize: 64, alignment: 2, marginV: 70, wordsPerLine: 7 };
const SHORT: Layout = { width: 1080, height: 1920, fontSize: 80, alignment: 5, marginV: 0, wordsPerLine: 4 };
const PAUSE = 0.35; // seconds of silence after each scene

function voiceFor(settings: Settings, language: string): Voice {
  const v = settings.video.voices[language];
  if (!v) throw new Error(`No voice for "${language}" in config/settings.json > video.voices`);
  return { ...v, engine: settings.video.tts };
}

async function renderVideo(o: {
  name: string;
  scenes: Scene[];
  language: string;
  layout: Layout;
  footage: Footage;
  settings: Settings;
  workDir: string;
  out: string;
  reuseClips?: (string | null)[];
}): Promise<(string | null)[]> {
  const dir = join(o.workDir, o.name);
  mkdirSync(dir, { recursive: true });
  const style: CaptionStyle = { ...o.layout, font: o.settings.video.fonts[o.language] ?? "Noto Sans" };
  const voice = voiceFor(o.settings, o.language);
  const clips: (string | null)[] = [];
  const parts: string[] = [];

  for (let i = 0; i < o.scenes.length; i++) {
    const scene = o.scenes[i];
    const n = String(i).padStart(3, "0");
    const audio = join(dir, `a${n}.wav`);
    await speak(scene.text, voice, audio, mockVoice);
    const spoken = await duration(audio);

    const clip = o.reuseClips && i < o.reuseClips.length ? o.reuseClips[i] : await o.footage.clipFor(scene.visual_keywords);
    clips.push(clip);

    const ass = join(dir, `c${n}.ass`);
    writeFileSync(ass, sceneCaptions(scene.text, spoken, style));
    const part = join(dir, `s${n}.mp4`);
    await renderScene({ clip, audio, seconds: spoken + PAUSE, width: style.width, height: style.height, ass, out: part });
    parts.push(part);
    process.stdout.write(`\r    ${o.name}: scene ${i + 1}/${o.scenes.length}${clip ? "" : " (no clip found, plain background)"}   `);
  }
  await concat(parts, join(dir, "list.txt"), o.out);
  const total = await duration(o.out);
  console.log(`\n    -> ${o.out} (${Math.floor(total / 60)}m ${Math.round(total % 60)}s)`);
  return clips;
}

async function main(): Promise<number> {
  const settings = loadSettings();
  if (!mock) {
    const missing = [
      ...(settings.video.tts === "edge" || process.env.GOOGLE_TTS_API_KEY || mockVoice ? [] : ["GOOGLE_TTS_API_KEY"]),
      ...(footageSource() ? [] : ["PIXABAY_API_KEY"]),
    ];
    if (missing.length) {
      console.log(`Skipping videos: ${missing.join(" and ")} not set yet (see docs/SETUP.md). The script was still saved.`);
      return 0;
    }
  }
  const filters = await run("ffmpeg", ["-hide_banner", "-filters"]);
  if (!/\bass\b/.test(filters)) {
    throw new Error("This ffmpeg has no subtitle support (libass). On Ubuntu: sudo apt-get install ffmpeg");
  }

  const scriptFile = scriptArg ?? join("out", dateArg ?? new Date().toISOString().slice(0, 10), "script.json");
  if (!existsSync(scriptFile)) throw new Error(`${scriptFile} not found. Run "npm run script" first.`);
  const script = JSON.parse(readFileSync(scriptFile, "utf8")) as Script;
  const date = script.date;
  const outDir = join("out", date);
  mkdirSync(outDir, { recursive: true });
  const workDir = join(outDir, "work");
  console.log(`\n== Videos for ${date}${mock ? " | MOCK (no API calls)" : mockVoice ? " | test tone instead of voice" : ""}`);

  const credit = mock ? "" : `\n\nStock footage: ${footageSource() === "Pexels" ? "Pexels (pexels.com)" : "Pixabay (pixabay.com)"}`;
  const ytDescription = `${script.description}${credit}`;
  const manifest: PublishManifest = {
    date, title: script.title, description: ytDescription, tags: script.tags, language: script.language, shorts: {},
  };

  // 1. YouTube long video + thumbnail
  if (shortsOnly) console.log("1/3 YouTube video: skipped (--shorts-only)");
  else {
    console.log("1/3 YouTube video...");
    const wide = new Footage("landscape", join(workDir, "clips-wide"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
    const longClips = await renderVideo({ name: "long", scenes: script.long.scenes, language: script.language,
      layout: LONG, footage: wide, settings, workDir, out: join(outDir, "youtube-long.mp4") });

    const thumbAss = join(workDir, "thumb.ass");
    writeFileSync(thumbAss, titleCaption(script.title, 5, { width: 1280, height: 720, font: settings.video.fonts[script.language] ?? "Noto Sans",
      fontSize: 78, alignment: 5, marginV: 0, wordsPerLine: 99 }));
    await thumbnail({ clip: longClips.find(Boolean) ?? null, ass: thumbAss, width: 1280, height: 720, out: join(outDir, "youtube-thumbnail.jpg") });
    writeFileSync(join(outDir, "youtube.txt"), `TITLE:\n${script.title}\n\nDESCRIPTION:\n${ytDescription}\n\nTAGS:\n${script.tags.join(", ")}\n`);
    manifest.long = "youtube-long.mp4";
    manifest.thumbnail = "youtube-thumbnail.jpg";
  }

  // 2. Shorts: the original language first, then each translation using the same clips
  console.log("2/3 Shorts...");
  const tall = new Footage("portrait", join(workDir, "clips-tall"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
  const shorts: [string, ShortScript][] = [[script.language, script.short], ...Object.entries(script.shortTranslations ?? {})];
  let shortClips: (string | null)[] | undefined;
  for (const [lang, short] of shorts) {
    const clips = await renderVideo({ name: `short-${lang}`, scenes: short.scenes, language: lang, layout: SHORT,
      footage: tall, settings, workDir, out: join(outDir, `short-${lang}.mp4`), reuseClips: shortClips });
    shortClips ??= clips;
    const caption =
      `${short.caption}\n\n${short.hashtags.map((h) => `#${h.replace(/^#/, "").replace(/\s+/g, "")}`).join(" ")}\n\n` +
      `Sources:\n${script.sources.map((s) => `- ${s}`).join("\n")}\n\nMade with the help of AI (script, voice and visuals).`;
    writeFileSync(join(outDir, `short-${lang}.txt`), caption + "\n");
    manifest.shorts[lang] = { file: `short-${lang}.mp4`, hook: short.hook, caption };
  }
  // Read by the publisher (npm run publish).
  writeFileSync(join(outDir, "publish.json"), JSON.stringify(manifest, null, 2));

  console.log("3/3 Done. Files are in " + outDir);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e: Error) => {
    console.error("\nFAILED:", e.message);
    process.exit(1);
  });
