import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettings, type Settings } from "../config";
import type { PublishManifest, Scene, ShortScript } from "../types";
import { sceneText, titleCaption, type CaptionStyle } from "./captions";
import { duration, run } from "./exec";
import { Footage, footageSource } from "./footage";
import { creditLines, Photos } from "./photos";
import { concat, renderScene, thumbnail, type Visual } from "./render";
import { speak, type Voice } from "./tts";

// Phase 2: turns out/DATE/script.json into a YouTube video, a thumbnail and one short per language.
// --mock: no API calls (tone instead of voice, plain background instead of footage) to test rendering.
const args = process.argv.slice(2);
const mock = args.includes("--mock");
// --mock-voice: real footage, but a tone instead of the voice (tests footage without a TTS key).
const mockVoice = mock || args.includes("--mock-voice");
// --shorts-only: skip the long YouTube video and thumbnail (quicker test of the Shorts).
const shortsOnly = args.includes("--shorts-only");
// --long-only: skip the Shorts (e.g. a one-off YouTube video).
const longOnly = args.includes("--long-only");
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

/**
 * The most relevant visual we can get for a scene:
 * 1. a real photo of the place the scene names,
 * 2. another photo of one of the story's places (temple, court, city...) so the video stays on topic,
 * 3. a matching stock clip, 4. a plain background.
 */
async function pickVisual(scene: Scene, photos: Photos, footage: Footage, places: string[], index: number): Promise<Visual | null> {
  if (scene.photo) {
    const img = await photos.imageFor(scene.photo);
    if (img) return { kind: "image", file: img };
  }
  for (let k = 0; k < places.length; k++) {
    const img = await photos.imageFor(places[(index + k) % places.length]);
    if (img) return { kind: "image", file: img };
  }
  const clip = await footage.clipFor(scene.visual_keywords);
  return clip ? { kind: "video", file: clip } : null;
}

/** The named places/institutions of a story, from all its scenes. */
const storyPlaces = (scenes: Scene[]) => [...new Set(scenes.map((s) => s.photo?.trim()).filter(Boolean) as string[])];

async function renderVideo(o: {
  name: string;
  scenes: Scene[];
  language: string;
  layout: Layout;
  footage: Footage;
  photos: Photos;
  places: string[];
  settings: Settings;
  workDir: string;
  out: string;
  reuseClips?: (Visual | null)[];
}): Promise<(Visual | null)[]> {
  const dir = join(o.workDir, o.name);
  mkdirSync(dir, { recursive: true });
  const style: CaptionStyle = { ...o.layout, font: o.settings.video.fonts[o.language] ?? "Noto Sans" };
  const voice = voiceFor(o.settings, o.language);
  const clips: (Visual | null)[] = [];
  const parts: string[] = [];

  for (let i = 0; i < o.scenes.length; i++) {
    const scene = o.scenes[i];
    const n = String(i).padStart(3, "0");
    const audio = join(dir, `a${n}.wav`);
    await speak(scene.text, voice, audio, mockVoice);
    const spoken = await duration(audio);

    const clip = o.reuseClips && i < o.reuseClips.length ? o.reuseClips[i] : await pickVisual(scene, o.photos, o.footage, o.places, i);
    clips.push(clip);

    const ass = join(dir, `c${n}.ass`);
    writeFileSync(ass, sceneText({ text: scene.text, seconds: spoken, style, captions: o.settings.video.burnCaptions, card: scene.card ?? undefined }));
    const part = join(dir, `s${n}.mp4`);
    await renderScene({ visual: clip, audio, seconds: spoken + PAUSE, width: style.width, height: style.height, ass, out: part });
    parts.push(part);
    const what = !clip ? "plain background" : clip.kind === "video" ? "stock clip" : `photo${scene.photo ? `: ${scene.photo}` : " of the story's places"}`;
    console.log(`    ${o.name}: scene ${i + 1}/${o.scenes.length} (${what})`);
  }
  await concat(parts, join(dir, "list.txt"), o.out);
  const total = await duration(o.out);
  console.log(`    -> ${o.out} (${Math.floor(total / 60)}m ${Math.round(total % 60)}s)`);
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

  const manifest: PublishManifest = {
    date, title: script.title, description: script.description, tags: script.tags, language: script.language, shorts: {},
  };
  const photoDir = join(workDir, "photos");
  const places = storyPlaces([...script.long.scenes, ...script.short.scenes]);
  const widePhotos = new Photos(photoDir, mock);
  const tallPhotos = new Photos(photoDir, mock);
  let longClips: (Visual | null)[] = [];

  // 1. YouTube long video + thumbnail
  if (shortsOnly) console.log("1/3 YouTube video: skipped (--shorts-only)");
  else {
    console.log("1/3 YouTube video...");
    const wide = new Footage("landscape", join(workDir, "clips-wide"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
    longClips = await renderVideo({ name: "long", scenes: script.long.scenes, language: script.language,
      layout: LONG, footage: wide, photos: widePhotos, places, settings, workDir, out: join(outDir, "youtube-long.mp4") });
    manifest.long = "youtube-long.mp4";
  }

  // 2. Shorts: the original language first, then any translations using the same visuals
  console.log(longOnly ? "2/3 Shorts: skipped (--long-only)" : "2/3 Shorts...");
  const tall = new Footage("portrait", join(workDir, "clips-tall"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
  const shorts: [string, ShortScript][] = longOnly ? []
    : [[script.language, script.short], ...Object.entries(script.shortTranslations ?? {})];
  let shortClips: (Visual | null)[] | undefined;
  for (const [lang, short] of shorts) {
    const clips = await renderVideo({ name: `short-${lang}`, scenes: short.scenes, language: lang, layout: SHORT,
      footage: tall, photos: tallPhotos, places, settings, workDir, out: join(outDir, `short-${lang}.mp4`), reuseClips: shortClips });
    shortClips ??= clips;
  }

  // 3. Texts: description and captions, with credits for the photos and footage actually used
  const allClips = [...longClips, ...(shortClips ?? [])];
  const credits: string[] = [];
  if (allClips.some((c) => c?.kind === "video")) {
    credits.push(`Stock footage: ${footageSource() === "Pexels" ? "Pexels (pexels.com)" : "Pixabay (pixabay.com)"}`);
  }
  const photoCredits = creditLines([...widePhotos.credits, ...tallPhotos.credits]);
  if (photoCredits.length) credits.push(`Photos from Wikimedia Commons:\n${photoCredits.join("\n")}`);
  const creditText = credits.length ? `\n\n${credits.join("\n\n")}` : "";
  manifest.description = `${script.description}${creditText}`;

  if (manifest.long) {
    const thumbAss = join(workDir, "thumb.ass");
    writeFileSync(thumbAss, titleCaption(script.title, 5, { width: 1280, height: 720, font: settings.video.fonts[script.language] ?? "Noto Sans",
      fontSize: 78, alignment: 5, marginV: 0, wordsPerLine: 99 }));
    const firstPhoto = longClips.find((c) => c?.kind === "image") ?? longClips.find(Boolean) ?? null;
    await thumbnail({ visual: firstPhoto, ass: thumbAss, width: 1280, height: 720, out: join(outDir, "youtube-thumbnail.jpg") });
    manifest.thumbnail = "youtube-thumbnail.jpg";
    writeFileSync(join(outDir, "youtube.txt"), `TITLE:\n${script.title}\n\nDESCRIPTION:\n${manifest.description}\n\nTAGS:\n${script.tags.join(", ")}\n`);
  }
  for (const [lang, short] of shorts) {
    const caption =
      `${short.caption}\n\n${short.hashtags.map((h) => `#${h.replace(/^#/, "").replace(/\s+/g, "")}`).join(" ")}\n\n` +
      `Made with the help of AI (script, voice and visuals).\n\n` +
      `Sources:\n${script.sources.map((s) => `- ${s}`).join("\n")}${creditText}`;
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
