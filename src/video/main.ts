import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { withLinks } from "../publish/links";
import { withProducts } from "../publish/affiliate";
import { basename, join } from "node:path";
import { loadSettings, type Settings } from "../config";
import type { PublishManifest, Scene, ShortScript } from "../types";
import { sceneText, titleCaption, type CaptionStyle } from "./captions";
import { duration, run } from "./exec";
import { addSubscribe } from "./subscribe";
import { Footage, footageSource } from "./footage";
import { creditLines, Photos } from "./photos";
import { addMusic, concat, prepareIntro, renderScene, thumbnail, type Visual } from "./render";
import { kidsPoster, photoPoster, textPoster } from "./poster";
import { AiImages, aiImageSource, picturePrompt, seedFrom } from "./aiimages";
import { animationProvider, Animator, pricePerClip } from "./animate";
import { assColour, ensureFont, resolveTheme, type RawTheme, type Theme } from "./themes";
import { speak, type Voice } from "./tts";
import { lineTimes, makeSong, type SongMaker, type SongSection } from "./song";
import { findBroken, qcAvailable } from "./qc";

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
  moreShorts?: ShortScript[]; // extra shorts from the same video (kids: teaser, best moment, lesson)
  theme?: RawTheme; // look of the on-screen text, chosen per video by the script writer
  kind?: string; // "kids": storybook video with AI pictures
  artStyle?: string;
  characters?: { name: string; name_en?: string | null; look: string }[];
  thumbnail?: { picture?: string | null; text?: string | null } | null; // kids: what the thumbnail shows + its 2-4 big words
  products?: string[]; // Amazon search terms for affiliate links
  format?: string; // kids: "song" = a sing-along song (see song below)
  song?: { sound: string; sections: SongSection[]; shortSection: number; maker?: SongMaker };
}

/** Kids videos: every scene gets an AI picture drawn from its description, in one art style. */
interface Storybook {
  ai: AiImages;
  animator: Animator;
  /** Character name (lower case, first word) -> its own voice. */
  voices: Map<string, Voice>;
  artStyle: string;
  characters: { name: string; name_en?: string | null; look: string }[];
  seed: number;
  /** Picture description -> its checked visual (made before rendering by prepareKidsVisuals); null = none usable. */
  prepared?: Map<string, Visual | null>;
  /** The same for Shorts: tall (9:16) pictures, animated, that fill the phone screen with nothing cut off. */
  tall?: Map<string, Visual | null>;
}

// Owner's rule (2026-12-03): kids Shorts fill the whole phone screen AND nothing is cut off, so the Short's pictures
// are drawn tall (9:16) from the start, not cropped from the wide ones.
/**
 * When a later Short of a song goes out: its time today; but when the video was made late (e.g. after a failed morning
 * run) and that time has passed, the next morning at 10:00 / 14:00 (not on top of the next day's own Shorts), so a
 * late song never posts all its Shorts at once.
 */
function laterShortAt(date: string, hm: string, key: string): string {
  const at = `${date}T${hm}:00+05:30`;
  if (Date.parse(at) > Date.now() + 20 * 60_000) return at;
  const next = new Date(Date.now() + 330 * 60_000 + 24 * 3600e3).toISOString().slice(0, 10);
  return `${next}T${key.endsWith("-2") ? "10:00" : "14:00"}:00+05:30`;
}

/** No long video: a Short-only rhyme, or songs made as Shorts only (songs.longVideo false). */
function shortOnlyRhymeOf(script: Script, settings: Settings): boolean {
  return (script.format === "rhyme" && (script.song?.shortSection ?? 0) < 0) || (script.format === "song" && !settings.songs.longVideo);
}

const TALL_HINT = ". Tall vertical phone-screen picture (9:16 portrait): the characters big and fully inside the frame, "
  + "whole bodies visible in the middle, nothing important near the edges, sky or ground above and below them";

/** Tall, animated versions of the Short's pictures (each checked; one more try for a broken one). */
async function prepareTallVisuals(book: Storybook, scenes: Scene[], pictures: string[], workDir: string): Promise<void> {
  const prompts = [...new Set(pictures.map((p) => p.trim()))];
  const motionOf = new Map(scenes.filter((s) => s.picture).map((s) => [s.picture!.trim(), s.motion || s.picture!]));
  const draw = (p: string, round: number) => book.ai.draw(picturePrompt(p + TALL_HINT, book.artStyle, book.characters), book.seed + 31 + round * 7919, 1080, 1920);
  const files = new Map<string, string | null>();
  for (const p of prompts) files.set(p, await draw(p, 0));
  const drawn = prompts.filter((p) => files.get(p));
  const bad = await findBroken(drawn.map((p) => ({ file: files.get(p)!, expect: p })), workDir);
  for (const i of bad.keys()) files.set(drawn[i], await draw(drawn[i], 1));
  book.animator.max += prompts.length;
  const out = new Map<string, Visual | null>();
  for (const p of prompts) {
    const img = files.get(p);
    if (!img) { out.set(p, null); continue; }
    let clip = await book.animator.animate(img, motionOf.get(p) ?? p);
    if (!clip) { // Replicate sometimes fails a job (e.g. E8765): one more try before falling back
      book.animator.max += 1;
      clip = await book.animator.animate(img, motionOf.get(p) ?? p, 3);
    }
    if (clip && (await findBroken([{ file: clip, expect: p, clip: true }], workDir)).size) {
      book.animator.max += 1;
      clip = await book.animator.animate(img, motionOf.get(p) ?? p, 1);
      if (clip && (await findBroken([{ file: clip, expect: p, clip: true }], workDir)).size) clip = null;
    }
    // Only a truly tall clip is used; otherwise the wide picture is animated instead (a Short never shows a still).
    const [w, h] = clip ? (await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", clip]))
      .trim().split(",").map(Number) : [0, 0];
    if (clip && h > w) { out.set(p, { kind: "video", file: clip }); continue; }
    const wide = book.prepared?.get(p);
    if (wide?.kind === "image") {
      book.animator.max += 1;
      const wclip = await book.animator.animate(wide.file, motionOf.get(p) ?? p, 2);
      out.set(p, wclip ? { kind: "video", file: wclip } : wide);
    } else out.set(p, wide ?? { kind: "image", file: img });
    console.log(`    tall clip for "${p.slice(0, 40)}" not usable (${clip ? `${w}x${h}` : "failed"}): the wide picture is used`);
  }
  book.tall = out;
  console.log(`    tall Short pictures: ${[...out.values()].filter((v) => v?.kind === "video").length}/${prompts.length} animated (fill the phone screen)`);
}

/**
 * Kids: draws every picture first and has each one LOOKED AT (src/video/qc.ts); broken ones are drawn again (up to
 * 2 more tries). Then the chosen scenes are animated (opening scenes first, preferring pictures with one character,
 * which animate cleanly) and each clip is checked too; a broken clip falls back to its picture.
 */
// The Short must be all moving pictures (user rule 2026-12-01: never a Short made of still pictures): every picture the
// Short shows is animated first, on top of the channel's normal clip budget, up to this many.
const MAX_SHORT_CLIPS = 14;
const MAX_ALL_CLIPS = 30; // a fully animated video (video.animateAllFor): about $0.05 a clip

async function prepareKidsVisuals(book: Storybook, scenes: Scene[], workDir: string, shortPictures: string[] = [], all = false): Promise<void> {
  const prompts = [...new Set(scenes.map((s) => s.picture?.trim()).filter(Boolean) as string[])];
  const motionOf = new Map(scenes.filter((s) => s.picture).map((s) => [s.picture!.trim(), s.motion || s.picture!]));
  const files = new Map<string, string | null>();
  const draw = (p: string, round: number) => book.ai.draw(picturePrompt(p, book.artStyle, book.characters), book.seed + round * 7919, 1280, 720);
  for (const p of prompts) files.set(p, await draw(p, 0));
  console.log(`    pictures: ${[...files.values()].filter(Boolean).length}/${prompts.length} drawn${qcAvailable() ? ", checking each one..." : " (picture check off: no Claude token)"}`);
  let toCheck = prompts.filter((p) => files.get(p));
  for (let round = 1; round <= 3 && toCheck.length; round++) {
    const bad = await findBroken(toCheck.map((p) => ({ file: files.get(p)!, expect: p })), workDir);
    if (!bad.size) break;
    const again = [...bad.keys()].map((i) => toCheck[i]);
    console.log(`    check ${round}: ${bad.size} picture(s) redrawn: ${[...bad.values()].map((w) => w.slice(0, 60)).join(" | ")}`);
    if (round === 3) { again.forEach((p) => files.set(p, null)); break; }
    for (const p of again) files.set(p, await draw(p, round));
    toCheck = again.filter((p) => files.get(p));
  }
  // Animation (a few clips): the first scene (the hook), then the pictures shown most often, then the opening scenes;
  // single-character pictures go first among equals (they animate cleanly).
  const names = book.characters.map((c) => (c.name_en || c.name).toLowerCase().split(" ")[0]);
  const count = (p: string) => names.filter((n) => p.toLowerCase().includes(n)).length;
  // Each clip is paid once but shown every time its picture comes back (a song's chorus: 3 times plus the Short),
  // so after the very first scene (the hook) the most-repeated pictures are animated first.
  // Short pictures first (in the order the Short shows them), then for a fully animated video every other picture.
  const must = [...new Set([...shortPictures.map((p) => p.trim()), ...(all ? prompts : [])])].filter((p) => files.get(p))
    .slice(0, all ? MAX_ALL_CLIPS : MAX_SHORT_CLIPS);
  if (must.length) {
    book.animator.max += must.length;
    console.log(all ? `    fully animated video: all ${must.length} pictures are animated (~$${(must.length * 0.05).toFixed(2)})`
      : `    the Short shows ${must.length} picture(s): all of them are animated`);
  }
  const opening = Math.max(4, book.animator.max * 2);
  const uses = new Map<string, number>();
  for (const sc of scenes) if (sc.picture) uses.set(sc.picture.trim(), (uses.get(sc.picture.trim()) ?? 0) + 1);
  const order = prompts.map((p, i) => ({ p, i })).filter(({ p }) => files.get(p))
    .sort((a, b) => Number(!must.includes(a.p)) - Number(!must.includes(b.p))
      || Number(a.i !== 0) - Number(b.i !== 0)
      || (uses.get(b.p) ?? 1) - (uses.get(a.p) ?? 1)
      || Number(a.i >= opening) - Number(b.i >= opening)
      || Number(count(a.p) > 1) - Number(count(b.p) > 1) || a.i - b.i);
  const clips = new Map<string, string>();
  for (const { p } of order) {
    if (!book.animator.enabled) break;
    const clip = await book.animator.animate(files.get(p)!, motionOf.get(p) ?? p);
    if (clip) clips.set(p, clip);
  }
  const animated = [...clips.keys()];
  const badClips = await findBroken(animated.map((p) => ({ file: clips.get(p)!, expect: p, clip: true })), workDir);
  for (const [i, why] of badClips) { clips.delete(animated[i]); console.log(`    clip dropped (picture used instead): ${why.slice(0, 80)}`); }
  // A Short's picture whose clip was broken gets one more try (a still picture in a Short is not allowed).
  const retry = [...badClips.keys()].map((i) => animated[i]).filter((p) => must.includes(p));
  if (retry.length) {
    book.animator.max += retry.length;
    const again = new Map<string, string>();
    for (const p of retry) { const clip = await book.animator.animate(files.get(p)!, motionOf.get(p) ?? p, 1); if (clip) again.set(p, clip); }
    const keys = [...again.keys()];
    const bad2 = await findBroken(keys.map((p) => ({ file: again.get(p)!, expect: p, clip: true })), workDir);
    keys.forEach((p, i) => { if (!bad2.has(i)) clips.set(p, again.get(p)!); });
    console.log(`    Short clips tried again: ${keys.length - bad2.size}/${retry.length} fixed`);
  }
  book.prepared = new Map(prompts.map((p) => {
    const clip = clips.get(p), img = files.get(p);
    return [p, clip ? { kind: "video", file: clip } : img ? { kind: "image", file: img } : null] as [string, Visual | null];
  }));
  console.log(`    visuals ready: ${clips.size} animated, ${[...book.prepared.values()].filter((v) => v?.kind === "image").length} pictures, ${[...book.prepared.values()].filter((v) => !v).length} missing`);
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
 * The most relevant visual we can get for a scene, mixing real photos and moving clips:
 * 1. a real photo of the place the scene names (but not 3 photos in a row if a clip fits),
 * 2. a stock clip that matches the scene's keywords (only clips whose tags match are used),
 * 3. another photo of one of the story's places (temple, court, city...) so the video stays on topic,
 * 4. a plain background.
 */
async function pickVisual(scene: Scene, photos: Photos, footage: Footage, places: string[], index: number,
  before: (Visual | null)[], book?: Storybook, size?: { width: number; height: number }, tall = false): Promise<Visual | null> {
  const t = tall && scene.picture ? book?.tall?.get(scene.picture.trim()) : undefined;
  if (t) return t; // the Short's own tall picture/clip
  if (book?.prepared && scene.picture && book.prepared.has(scene.picture.trim())) {
    const v = book.prepared.get(scene.picture.trim());
    if (v) return v;
    return [...before].reverse().find((x) => x?.kind === "image") ?? null; // its picture failed every check
  }
  if (book && scene.picture) {
    // Always landscape: Shorts reuse the long video's pictures (same prompt = cached file), shown over a blurred copy.
    const img = await book.ai.draw(picturePrompt(scene.picture, book.artStyle, book.characters), book.seed, 1280, 720);
    if (img) {
      const clip = await book.animator.animate(img, scene.motion || scene.picture);
      return clip ? { kind: "video", file: clip } : { kind: "image", file: img };
    }
  }
  // Kids: never a random stock clip (it could be anything); reuse the last picture with a new camera move.
  if (book) return [...before].reverse().find((v) => v?.kind === "image") ?? null;
  const photoRun = before.slice(-2).filter((v) => v?.kind === "image").length === 2;
  const clip = async () => {
    const file = await footage.clipFor(scene.visual_keywords);
    return file ? ({ kind: "video", file } as Visual) : null;
  };
  if (photoRun) {
    const c = await clip();
    if (c) return c;
  }
  if (scene.photo) {
    const img = await photos.imageFor(scene.photo);
    if (img) return { kind: "image", file: img };
  }
  if (!photoRun) {
    const c = await clip();
    if (c) return c;
  }
  for (let k = 0; k < places.length; k++) {
    const img = await photos.imageFor(places[(index + k) % places.length]);
    if (img) return { kind: "image", file: img };
  }
  return null;
}

/** The named places/institutions of a story, from all its scenes. */
const storyPlaces = (scenes: Scene[]) => [...new Set(scenes.map((s) => s.photo?.trim()).filter(Boolean) as string[])];

/**
 * A song video: the song is the soundtrack; each sung line shows its picture with the line in big sing-along words,
 * changing when that line is sung. `window` cuts a part of the song (the Short: the first chorus).
 */
async function renderSong(o: {
  name: string; scenes: (Scene & { section?: number; line?: number })[]; times: number[]; song: string; window: [number, number];
  layout: Layout; settings: Settings; workDir: string; out: string; theme: Theme; book: Storybook; fade?: boolean;
}): Promise<(Visual | null)[]> {
  const dir = join(o.workDir, o.name);
  mkdirSync(dir, { recursive: true });
  const fontsDir = join(o.workDir, "fonts");
  const style: CaptionStyle = { ...o.layout, ...themeStyle(o.theme),
    capText: assColour(o.theme.boxColor), capOutline: assColour(o.theme.textColor), alignment: 2, marginV: Math.round(o.layout.height * 0.06),
    fontSize: Math.round(o.layout.fontSize * 1.35), wordsPerLine: 9 };
  const silence = join(o.workDir, "silence.wav");
  if (!existsSync(silence)) await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "0.2", silence]);
  const [ws, we] = o.window;
  const songEnd = await duration(o.song);
  const clips: (Visual | null)[] = [];
  const parts: string[] = [];
  for (let i = 0; i < o.scenes.length; i++) {
    const s = Math.max(o.times[i], ws), e = Math.min(i + 1 < o.scenes.length ? o.times[i + 1] : songEnd, we);
    // Whole frames from the start of the cut, so many short scenes never drift away from the music.
    const frames = Math.round((e - ws) * 30) - Math.round((s - ws) * 30);
    if (frames < 1) continue;
    const seconds = frames / 30;
    const scene = o.scenes[i];
    const clip = await pickVisual(scene, null as unknown as Photos, null as unknown as Footage, [], i, clips, o.book, undefined, o.layout.height > o.layout.width);
    clips.push(clip);
    const n = String(i).padStart(3, "0");
    const ass = join(dir, `c${n}.ass`);
    writeFileSync(ass, sceneText({ text: scene.text, seconds, style, captions: true }));
    const part = join(dir, `s${n}.mp4`);
    await renderScene({ visual: clip, audio: silence, seconds, width: style.width, height: style.height, ass, out: part, fontsDir, motion: i, fit: true });
    parts.push(part);
    console.log(`    ${o.name}: line ${parts.length} (${clip ? clip.kind === "video" ? "animated clip" : "AI picture" : "plain"}, ${seconds.toFixed(1)}s)`);
  }
  if (!mock && !clips.some(Boolean)) throw new Error("No AI pictures could be made, so the song video was stopped (see the picture errors above).");
  const silent = join(dir, "video.mp4");
  await concat(parts, join(dir, "list.txt"), silent);
  const len = we - ws;
  // The long song video starts with the channel's intro clip (assets/intro/<channel>.mp4), like every long video;
  // before the song, not inside it, so the music is never cut. Shorts get no intro.
  const intro = o.name === "long" ? introFor(o.settings.channel) : null;
  const outro = o.name === "long" ? outroFor(o.settings.channel) : null;
  const sung = intro || outro ? join(dir, "song.mp4") : o.out;
  await run("ffmpeg", ["-y", "-v", "error", "-i", silent, "-ss", ws.toFixed(3), "-t", len.toFixed(3), "-i", o.song,
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
    ...(o.fade ? ["-af", `afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, len - 1.2).toFixed(2)}:d=1.2`] : []),
    "-shortest", "-movflags", "+faststart", sung]);
  let withIntro = sung;
  if (intro) {
    const clip = await prepareIntro({ intro, width: style.width, height: style.height, out: join(dir, "intro.mp4") });
    withIntro = outro ? join(dir, "intro-song.mp4") : o.out;
    await concat([clip, sung], join(dir, "with-intro.txt"), withIntro);
    console.log(`    intro: ${intro} (${(await duration(clip)).toFixed(1)}s) before the song`);
  }
  if (outro) await appendOutro(withIntro, outro, style.width, style.height, dir, o.out);
  const total = await duration(o.out);
  console.log(`    -> ${o.out} (${Math.floor(total / 60)}m ${Math.round(total % 60)}s)`);
  return clips;
}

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
  theme: Theme;
  reuseClips?: (Visual | null)[];
  book?: Storybook;
}): Promise<(Visual | null)[]> {
  const dir = join(o.workDir, o.name);
  mkdirSync(dir, { recursive: true });
  const fontsDir = join(o.workDir, "fonts");
  const style: CaptionStyle = { ...o.layout, ...themeStyle(o.theme),
    // Kids: bright words in the video's colour with a thick white outline, at the bottom (like rhyme channels).
    // Card colours are checked for contrast, so box colour as text with the card's text colour as outline always reads well.
    ...(o.book ? { capText: assColour(o.theme.boxColor), capOutline: assColour(o.theme.textColor), alignment: 2, marginV: Math.round(o.layout.height * 0.06),
      fontSize: Math.round(o.layout.fontSize * 1.3), wordsPerLine: Math.max(3, o.layout.wordsPerLine - 2) } : {}) };
  const voice = voiceFor(o.settings, o.language);
  const clips: (Visual | null)[] = [];
  const parts: string[] = [];

  // News-style Shorts keep the last headline card on screen when a scene has none, so every frame has a headline:
  // YouTube picks a Short's thumbnail from its frames (Dec 2026: frames without text made dull thumbnails).
  let lastCard: string | undefined;
  for (let i = 0; i < o.scenes.length; i++) {
    const scene = o.scenes[i];
    if (scene.card) lastCard = scene.card;
    const card = scene.card ?? (o.name.startsWith("short") && !o.book ? lastCard : undefined);
    const n = String(i).padStart(3, "0");
    const audio = join(dir, `a${n}.wav`);
    // Kids: a character's line is spoken in that character's own voice; everything else by the narrator.
    const who = scene.speaker?.trim().toLowerCase().split(/\s+/)[0];
    const sceneVoice = (o.book && who && o.book.voices.get(who)) || voice;
    await speak(scene.text, sceneVoice, audio, mockVoice);
    const spoken = await duration(audio);

    const clip = o.reuseClips && i < o.reuseClips.length ? o.reuseClips[i] : await pickVisual(scene, o.photos, o.footage, o.places, i, clips, o.book, style);
    clips.push(clip);

    const ass = join(dir, `c${n}.ass`);
    writeFileSync(ass, sceneText({ text: scene.text, seconds: spoken, style, captions: o.settings.video.burnCaptions, card: o.settings.video.cards ? card : undefined,
      cta: i === o.scenes.length - 1 ? (o.name.startsWith("short") ? o.settings.video.shortCta
        : outroFor(o.settings.channel) ? undefined : o.settings.video.cta) : undefined }));
    const part = join(dir, `s${n}.mp4`);
    await renderScene({ visual: clip, audio, seconds: spoken + PAUSE, width: style.width, height: style.height, ass, out: part, fontsDir, motion: i, fit: Boolean(o.book) });
    parts.push(part);
    const what = !clip ? "plain background" : clip.kind === "video" ? (o.book ? "animated clip" : "stock clip")
      : o.book && scene.picture ? "AI picture" : `photo${scene.photo ? `: ${scene.photo}` : " of the story's places"}`;
    console.log(`    ${o.name}: scene ${i + 1}/${o.scenes.length} (${what})`);
  }
  // Kids: stop only when no scene got an AI picture or an animated clip (a fully animated video is fine).
  if (o.book && !clips.some(Boolean)) throw new Error("No AI pictures could be made, so the kids video was stopped (see the picture errors above).");
  const music = o.book ? pickMusic(o.out) : null;
  // Long videos get the channel's intro clip (assets/intro/<channel>.mp4) right after the opening scene (the hook),
  // so viewers first see what the video is about. Joined between the scene files: nothing is cut or re-encoded.
  const intro = o.name === "long" ? introFor(o.settings.channel) : null;
  let quiet: [number, number] | undefined;
  if (intro) {
    const clip = await prepareIntro({ intro, width: style.width, height: style.height, out: join(dir, "intro.mp4") });
    const at = parts.length > 1 ? await duration(parts[0]) : 0;
    quiet = [at, at + await duration(clip)];
    parts.splice(at ? 1 : 0, 0, clip);
    console.log(`    intro: ${intro} (${(quiet[1] - at).toFixed(1)}s) ${at ? `after the opening scene (${at.toFixed(1)}s)` : "at the start"}`);
  }
  // Long videos end with the channel's ending clip (assets/outro/<channel>.mp4: like/share/subscribe), joined
  // after the music is mixed in so the music never plays over it.
  const outro = o.name === "long" ? outroFor(o.settings.channel) : null;
  const main = outro ? join(dir, "main.mp4") : o.out;
  await concat(parts, join(dir, "list.txt"), music ? join(dir, "voice.mp4") : main);
  if (music) {
    await addMusic(join(dir, "voice.mp4"), music, await duration(join(dir, "voice.mp4")), main, quiet);
    console.log(`    music: ${basename(music)}`);
  }
  if (outro) await appendOutro(main, outro, style.width, style.height, dir, o.out);
  const total = await duration(o.out);
  console.log(`    -> ${o.out} (${Math.floor(total / 60)}m ${Math.round(total % 60)}s)`);
  return clips;
}

/** The channel's intro clip for long videos, if one was added (assets/intro/<channel>.mp4). */
function introFor(channel: string): string | null {
  const file = join("assets", "intro", `${channel}.mp4`);
  return existsSync(file) ? file : null;
}

/** The channel's ending clip for long videos (assets/outro/<channel>.mp4: like / share / subscribe), if one was added. */
function outroFor(channel: string): string | null {
  const file = join("assets", "outro", `${channel}.mp4`);
  return existsSync(file) ? file : null;
}

/** `video` + the ending clip (made the same format as the scenes) -> out. */
async function appendOutro(video: string, outro: string, width: number, height: number, dir: string, out: string): Promise<void> {
  const clip = await prepareIntro({ intro: outro, width, height, out: join(dir, "outro.mp4") });
  await concat([video, clip], join(dir, "with-outro.txt"), out);
  console.log(`    ending: ${outro} (${(await duration(clip)).toFixed(1)}s)`);
}

/** Kids videos: a background tune from assets/music/kids/ (free music you add; none = voice only). */
function pickMusic(seedText: string): string | null {
  const dir = join("assets", "music", "kids");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(mp3|m4a|wav)$/i.test(f)).sort() : [];
  return files.length ? join(dir, files[seedFrom(seedText + new Date().toDateString()) % files.length]) : null;
}

const themeStyle = (t: Theme) => ({ font: t.font, cardText: assColour(t.textColor), cardBox: assColour(t.boxColor), cardScale: t.scale });

/** The video's text look for one language (a Telugu short needs a Telugu font even if the English video has a Latin one). */
async function themeFor(script: Script, language: string, settings: Settings, workDir: string): Promise<Theme> {
  const fallback = settings.video.fonts[language] ?? "Noto Sans";
  const theme = resolveTheme(script.theme, language, fallback);
  return ensureFont(theme, join(workDir, "fonts"), fallback);
}

async function main(): Promise<number> {
  const settings = loadSettings();
  if (!mock) {
    const missing = [
      ...(settings.video.tts !== "google" || process.env.GOOGLE_TTS_API_KEY || mockVoice ? [] : ["GOOGLE_TTS_API_KEY"]),
      ...(settings.video.tts !== "sarvam" || process.env.SARVAM_API_KEY || mockVoice ? [] : ["SARVAM_API_KEY"]),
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
  // FarmTechi stickman Shorts: drawn by code (scripts/stickman/stickman.py), a Short only.
  if ((script as { kind?: string }).kind === "stickman") {
    return (await import("../stickman/render")).makeStickmanVideo(script as never, settings, outDir, workDir);
  }

  const manifest: PublishManifest = {
    channel: settings.channel,
    date, title: script.title, description: script.description, tags: script.tags, language: script.language, shorts: {},
    products: script.products ?? [],
    format: script.format ?? (script.kind === "kids" ? "story" : undefined),
  };
  const photoDir = join(workDir, "photos");
  const places = storyPlaces([...script.long.scenes, ...script.short.scenes]);
  const widePhotos = new Photos(photoDir, mock);
  const tallPhotos = new Photos(photoDir, mock);
  let longClips: (Visual | null)[] = [];
  const book: Storybook | undefined = script.kind === "kids" ? {
    ai: new AiImages(join(workDir, "pictures"), mock), artStyle: script.artStyle ?? "soft watercolor children's book illustration",
    characters: script.characters ?? [], seed: seedFrom(script.title),
    animator: new Animator(join(workDir, "animations"), mock ? 0 : settings.video.maxAnimatedClips, settings.video.animationResolution),
    voices: new Map((script.characters ?? []).map((c, i) => {
      const pool = settings.video.characterVoices[script.language] ?? [];
      const cv = pool[i % Math.max(1, pool.length)];
      const base = voiceFor(settings, script.language);
      return [c.name.trim().toLowerCase().split(/\s+/)[0], cv ? { ...base, edgeVoice: cv.edgeVoice, pitch: cv.pitch, speakingRate: cv.speakingRate } : base];
    })),
  } : undefined;
  if (book) {
    if (!mock && !(process.env.CF_ACCOUNT_ID && process.env.CF_API_TOKEN) && !process.env.POLLINATIONS_TOKEN && !process.env.REPLICATE_API_TOKEN) {
      throw new Error("Kids videos need AI pictures: add the free Cloudflare keys CF_ACCOUNT_ID and CF_API_TOKEN (see docs/CHANNELS.md, \"Kids pictures\").");
    }
    console.log(`    Pictures: ${aiImageSource()} | Animation: ${book.animator.enabled ? `${animationProvider()} ${settings.video.animationResolution}, up to ${settings.video.maxAnimatedClips} clips (max ~$${(settings.video.maxAnimatedClips * pricePerClip(settings.video.animationResolution)).toFixed(2)})` : "off (add REPLICATE_API_TOKEN to animate)"}`);
    console.log(`    Voices: ${[...book.voices].map(([n, v]) => `${n}=${v.edgeVoice}${v.pitch ? ` ${v.pitch}` : ""}`).join(", ")}`);
  }
  const mainTheme = await themeFor(script, script.language, settings, workDir);
  console.log(`    Text style: ${mainTheme.font}, ${mainTheme.textColor} on ${mainTheme.boxColor}`);

  // Songs with songs.moreShortsAt: one more Short per later verse (verse 2 + its chorus, verse 3 + its chorus...).
  const moreVerses = script.song && script.format === "song" && !shortsOnly
    ? script.song.sections.map((x, i) => (x.kind === "verse" ? i : -1)).filter((i) => i >= 0).slice(1, 1 + settings.songs.moreShortsAt.length) : [];
  if (book && !mock) {
    console.log("    Preparing and checking the pictures...");
    // The Short's pictures: a song's Short is cut from one part of the song (-1 = all of it); others have their own scenes.
    const longScenes = script.long.scenes as (Scene & { section?: number })[];
    const shortPictures = (script.song
      ? longScenes.filter((sc) => script.song!.shortSection < 0 || sc.section === script.song!.shortSection || moreVerses.includes(sc.section ?? -9))
      : script.short.scenes).map((sc) => sc.picture).filter(Boolean) as string[];
    // Tall Shorts: the wide pictures animate only what the long video repeats (its chorus); the Shorts get tall ones.
    const tall = Boolean(settings.video.tallShorts && script.song && !shortsOnly);
    const longHasChorus = !shortOnlyRhymeOf(script, settings) && script.song!.shortSection >= 0;
    const wideMust = tall ? (longHasChorus ? longScenes.filter((sc) => sc.section === script.song!.shortSection).map((sc) => sc.picture).filter(Boolean) as string[] : [])
      : shortPictures;
    await prepareKidsVisuals(book, [...script.long.scenes, ...script.short.scenes, ...(script.moreShorts ?? []).flatMap((x) => x.scenes)], workDir, wideMust,
      settings.video.animateAllFor.includes(script.format ?? (script.kind === "kids" ? "story" : "")));
    if (tall) await prepareTallVisuals(book, longScenes, shortPictures, workDir);
  }

  // Songs: the music first (ACE-Step or ElevenLabs), then when each line is sung; scene i starts at times[i].
  let song: { file: string; times: number[]; short: [number, number]; more: { verse: number; window: [number, number] }[] } | undefined;
  if (script.song && book) {
    console.log("    Making the song...");
    const maker = script.song.maker ?? "ace-step";
    const file = await makeSong({ sections: script.song.sections, sound: script.song.sound, out: join(workDir, "song.mp3"), mock, maker });
    const lang = ({ English: "en", Telugu: "te", Hindi: "hi", Tamil: "ta" } as Record<string, string>)[script.language] ?? "en";
    const lines = await lineTimes({ song: file, sections: script.song.sections, mock, fixed: maker === "elevenlabs", language: lang });
    const scenes = script.long.scenes as (Scene & { section?: number; line?: number })[];
    const times = scenes.map((sc) => sc.line === undefined || sc.line < 0 ? 0
      : lines.find((l) => l.section === sc.section && l.line === sc.line)?.start ?? 0);
    for (let i = 1; i < times.length; i++) times[i] = Math.max(times[i], times[i - 1] + 0.5);
    // The Short: exactly the first chorus, from where it is sung to where the part after it starts. Only the chorus's
    // pictures are animated for the Short, so it never runs on into the next verse (that added still pictures to the
    // Dec 2 ABC Short; owner's rule: no still pictures in kids videos). A 20-25 s Short is fine: Shorts loop.
    const end = await duration(file);
    const firstLine = (si: number) => lines.find((l) => l.section === si)?.start;
    const nextStart = (si: number) => { for (let j = si + 1; j < script.song!.sections.length; j++) { const t = firstLine(j); if (t !== undefined) return t; } return end; };
    const c = Math.max(0, script.song.shortSection);
    const ws = Math.max(0, (firstLine(c) ?? 0) - 0.4);
    const we = nextStart(c);
    // A rhyme is a Short from start to end.
    song = { file, times, short: script.song.shortSection < 0 ? [0, end] : [ws, Math.min(we, ws + 58, end)], more: [] };
    // More Shorts: each later verse and the chorus after it (all animated), ending where the next part starts.
    for (const v of moreVerses) {
      if (firstLine(v) === undefined) continue;
      const s2 = Math.max(0, firstLine(v)! - 0.4);
      const chorusAfter = script.song.sections.findIndex((x, j) => j > v && x.kind === "chorus");
      song.more.push({ verse: v, window: [s2, Math.min(nextStart(chorusAfter >= 0 ? chorusAfter : v), s2 + 58, end)] });
    }
  }

  // 1. YouTube long video + thumbnail
  const shortOnlyRhyme = shortOnlyRhymeOf(script, settings); // Shorts only (no long video)
  if (shortsOnly || shortOnlyRhyme) console.log(`1/3 YouTube video: skipped (${shortOnlyRhyme ? "Shorts only" : "--shorts-only"})`);
  else {
    console.log("1/3 YouTube video...");
    const wide = new Footage("landscape", join(workDir, "clips-wide"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
    longClips = song && book
      ? await renderSong({ name: "long", scenes: script.long.scenes, times: song.times, song: song.file, window: [0, await duration(song.file)],
        layout: LONG, settings, workDir, out: join(outDir, "youtube-long.mp4"), theme: mainTheme, book })
      : await renderVideo({ name: "long", scenes: script.long.scenes, language: script.language,
        layout: LONG, footage: wide, photos: widePhotos, places, settings, workDir, out: join(outDir, "youtube-long.mp4"), theme: mainTheme, book });
    manifest.long = "youtube-long.mp4";
    if (existsSync(join(workDir, "long", "outro.mp4"))) manifest.outroSeconds = Number((await duration(join(workDir, "long", "outro.mp4"))).toFixed(3));
  }

  // 2. Shorts: the original language first, then any translations using the same visuals
  console.log(longOnly ? "2/3 Shorts: skipped (--long-only)" : "2/3 Shorts...");
  const tall = new Footage("portrait", join(workDir, "clips-tall"), mock, settings.video.avoidFootageTags, settings.video.footageRegion);
  // key = file name part and manifest key: "English", a translation ("Telugu"), or extra shorts ("English-2", "English-3").
  const shorts: { key: string; lang: string; short: ShortScript; reuse: boolean }[] = longOnly ? [] : [
    { key: script.language, lang: script.language, short: script.short, reuse: false },
    ...Object.entries(script.shortTranslations ?? {}).map(([lang, short]) => ({ key: lang, lang, short, reuse: true })),
    ...(script.moreShorts ?? []).map((short, i) => ({ key: `${script.language}-${i + 2}`, lang: script.language, short, reuse: false })),
    ...(longOnly ? [] : (song?.more ?? []).map((x, i) => ({ key: `${script.language}-${i + 2}`, lang: script.language, reuse: false,
      short: { ...script.short, title: `${script.title.split(" | ")[0]} | ${script.song!.sections[x.verse].lines[0] ?? `Part ${i + 2}`}`.slice(0, 88) } }))),
  ];
  let shortClips: (Visual | null)[] | undefined;
  const allShortClips: (Visual | null)[] = [];
  for (const { key, lang, short, reuse } of shorts) {
    const more = song?.more[Number(key.slice(script.language.length + 1)) - 2];
    const second = key.startsWith(`${script.language}-`) && more ? more.window : undefined;
    const clips = song && book && (key === script.language || second)
      ? await renderSong({ name: `short-${key}`, scenes: script.long.scenes, times: song.times, song: song.file, window: second || song.short,
        layout: SHORT, settings, workDir, out: join(outDir, `short-${key}.mp4`), theme: mainTheme, book, fade: true })
      : await renderVideo({ name: `short-${key}`, scenes: short.scenes, language: lang, layout: SHORT,
      footage: tall, photos: tallPhotos, places, settings, workDir, out: join(outDir, `short-${key}.mp4`),
      reuseClips: reuse ? shortClips : undefined,
      theme: lang === script.language ? mainTheme : await themeFor(script, lang, settings, workDir), book });
    shortClips ??= clips;
    allShortClips.push(...clips);
    await addSubscribe(join(outDir, `short-${key}.mp4`)); // every Short ends with SUBSCRIBE (bell) & FOLLOW
  }

  // 3. Texts: description and captions, with credits for the photos and footage actually used
  const allClips = [...longClips, ...allShortClips];
  const credits: string[] = [];
  if (book?.animator.made) {
    credits.push("Animation: made with AI (Wan 2.2)");
    console.log(`    Animated clips made: ${book.animator.made} (about $${(book.animator.made * pricePerClip(settings.video.animationResolution)).toFixed(2)})`);
    if (book.ai.paid) console.log(`    Pictures made on Replicate: ${book.ai.paid} (about $${(book.ai.paid * 0.003).toFixed(2)})`);
  }
  if (book?.ai.count) credits.push(`Pictures: made with AI (${aiImageSource().replace(/ \(no account\)/, "")})`);
  if (allClips.some((c) => c?.kind === "video")) {
    credits.push(`Stock footage: ${footageSource() === "Pexels" ? "Pexels (pexels.com)" : "Pixabay (pixabay.com)"}`);
  }
  const photoCredits = creditLines([...widePhotos.credits, ...tallPhotos.credits]);
  if (photoCredits.length) credits.push(`Photos from Wikimedia Commons:\n${photoCredits.join("\n")}`);
  const creditText = credits.length ? `\n\n${credits.join("\n\n")}` : "";
  const ask = settings.kind === "kids" ? "" : `\n\n👍 Like · 🔁 Share · 🔔 Subscribe to ${settings.channelName} for more!`;
  manifest.description = `${script.description}${ask}${creditText}`;

  if (manifest.long || (book && shortOnlyRhyme)) {
    const thumbAss = join(workDir, "thumb.ass");
    writeFileSync(thumbAss, titleCaption(script.title, 5, { width: 1280, height: 720, ...themeStyle(mainTheme),
      fontSize: 64, alignment: 5, marginV: 0, wordsPerLine: 99 }, true));
    const firstPhoto = longClips.find((c) => c?.kind === "image") ?? longClips.find(Boolean) ?? null;
    const thumbOut = join(outDir, "youtube-thumbnail.jpg");
    // Kids: an eye-catching poster (own picture, big faces, 2-4 huge words); others: the title on the first photo.
    const poster = book && !mock && await kidsPoster({ ai: book.ai, artStyle: book.artStyle, characters: book.characters,
      picture: script.thumbnail?.picture, text: script.thumbnail?.text || script.title.split(/\s+/).slice(0, 4).join(" "),
      font: mainTheme.font, fontsDir: join(workDir, "fonts"), workDir, out: thumbOut, seed: book.seed,
      fallback: firstPhoto?.kind === "image" ? firstPhoto.file : null }).catch((e: Error) => (console.warn(`    poster failed: ${e.message}`), false));
    // Other channels: their own bright AI photo for the topic (when the script describes one and a picture source is
    // set), else the same look on the first real clip or photo of the video, with the script's 2-4 thumbnail words.
    const words = script.thumbnail?.text || script.title.split(/\s+/).slice(0, 4).join(" ");
    const photo = !book && !mock && script.thumbnail?.picture && process.env.CF_ACCOUNT_ID && await photoPoster({
      ai: new AiImages(join(workDir, "thumb-pictures")), picture: script.thumbnail.picture, text: words, font: mainTheme.font,
      fontsDir: join(workDir, "fonts"), workDir, out: thumbOut, seed: seedFrom(script.title), channelName: settings.channelName,
      accent: assColour(mainTheme.boxColor) }).catch((e: Error) => (console.warn(`    photo thumbnail failed: ${e.message}`), false));
    if (photo) console.log("    thumbnail: own AI photo");
    const frame = !book && !mock && !photo ? longClips.find((c) => c?.kind === "video") ?? firstPhoto : null;
    const posted = poster || photo || (frame && await textPoster({ input: frame.file, seek: frame.kind === "video" ? 1 : undefined,
      text: script.thumbnail?.text || script.title.split(/\s+/).slice(0, 4).join(" "), font: mainTheme.font,
      fontsDir: join(workDir, "fonts"), workDir, out: thumbOut }).then(() => true).catch((e: Error) => (console.warn(`    poster failed: ${e.message}`), false)));
    if (!posted) await thumbnail({ visual: firstPhoto, ass: thumbAss, width: 1280, height: 720, out: thumbOut, fontsDir: join(workDir, "fonts") });
    manifest.thumbnail = "youtube-thumbnail.jpg";
    writeFileSync(join(outDir, "youtube.txt"),
      `TITLE:\n${script.title}\n\nDESCRIPTION:\n${withProducts(withLinks(manifest.description, "youtube", settings.publish.links), "youtube", manifest.products, settings.publish.affiliate.amazonTag)}\n\nTAGS:\n${script.tags.join(", ")}\n`);
  }
  for (const { key, short } of shorts) {
    const caption =
      `${short.caption}${ask}\n\n${short.hashtags.map((h) => `#${h.replace(/^#/, "").replace(/\s+/g, "")}`).join(" ")}\n\n` +
      `Made with the help of AI (script, voice and visuals).` +
      `${script.sources.length ? `\n\nSources:\n${script.sources.map((s) => `- ${s}`).join("\n")}` : ""}${creditText}`;
    manifest.shorts[key] = { file: `short-${key}.mp4`, hook: short.hook, title: short.title ?? undefined, caption,
      // The second song Short goes out later the same day (more Shorts spread over the day = more views).
      ...(song?.more.length && key.startsWith(`${script.language}-`) && settings.songs.moreShortsAt[Number(key.slice(script.language.length + 1)) - 2]
        ? { postAt: laterShortAt(script.date, settings.songs.moreShortsAt[Number(key.slice(script.language.length + 1)) - 2], key) } : {}) };
    // Ready to copy when uploading by hand: the YouTube Short, and the Instagram/Facebook Reel (links differ).
    writeFileSync(join(outDir, `short-${key}.txt`), `===== YOUTUBE SHORT =====\nTITLE:\n${short.title ?? short.hook} #Shorts\n\nDESCRIPTION:\n`
      + `${withLinks(caption, "youtube", settings.publish.links)}\n\n===== INSTAGRAM REEL CAPTION =====\n`
      + `${withLinks(caption, "instagram", settings.publish.links)}\n\n===== FACEBOOK REEL CAPTION =====\n`
      + `${withProducts(withLinks(caption, "facebook", settings.publish.links), "facebook", manifest.products, settings.publish.affiliate.amazonTag)}\n`);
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
