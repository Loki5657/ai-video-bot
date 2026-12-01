import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type AiImages, picturePrompt } from "./aiimages";
import { run } from "./exec";
import { findBroken } from "./qc";

/**
 * Kids thumbnail, the way popular kids channels do it: its own AI picture (the characters close up, big happy
 * faces looking at the viewer, bright colours, one side kept clear), with 2-4 huge words in bright yellow and
 * white with a thick dark outline on the clear side. No darkening, no text box.
 */
export async function kidsPoster(o: {
  ai: AiImages;
  artStyle: string;
  characters: { name: string; name_en?: string | null; look: string }[];
  picture?: string | null; // what the thumbnail shows (English); default: the main characters, excited
  text: string; // 2-4 big words
  font: string;
  fontsDir: string;
  workDir: string;
  out: string;
  seed: number;
  fallback?: string | null; // a scene picture to use if drawing fails
}): Promise<boolean> {
  const scene = o.picture?.trim() || "the main characters together, celebrating";
  const prompt = picturePrompt(`${scene}. YouTube thumbnail composition: the characters in a big close-up on the RIGHT half, `
    + `excited, joyful faces with wide-open happy eyes looking straight at the viewer, very bright saturated colours, strong rim light, `
    + `clean simple background; the LEFT half is simple and uncluttered`, o.artStyle, o.characters);
  const picture = (await o.ai.draw(prompt, o.seed + 7, 1280, 720)) ?? o.fallback ?? null;
  if (!picture) return false;
  await textPoster({ input: picture, text: o.text, font: o.font, fontsDir: o.fontsDir, workDir: o.workDir, out: o.out });
  return true;
}

/**
 * The thumbnail look for every channel: a bright picture (an image, or a frame of a video clip at `seek` seconds)
 * with 2-4 huge words in yellow (second line white) with a thick dark outline across the top. No darkening, no box.
 */
export async function textPoster(o: { input: string; seek?: number; text: string; font: string; fontsDir: string; workDir: string; out: string }) {
  const picture = o.input;

  // One big line across the top (two only when it is long), sized to fill the width; faces are usually lower down.
  const text = o.text.trim();
  const chars = [...text].length;
  const words = text.split(/\s+/);
  const lines = chars > 16 && words.length > 1
    ? [words.slice(0, Math.ceil(words.length / 2)).join(" "), words.slice(Math.ceil(words.length / 2)).join(" ")] : [text];
  const longest = Math.max(...lines.map((l) => [...l].length));
  const size = Math.round(Math.max(100, Math.min(200, 1180 / (0.45 * longest))));
  const esc = (t: string) => t.replace(/[{}\\]/g, "");
  const ass = join(o.workDir, "poster.ass");
  // Letter spacing must stay 0: libass shapes each letter on its own otherwise, which breaks Telugu.
  writeFileSync(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Big,${o.font},${size},&H0000E6FF,&H00FFFFFF,&H00500A2A,&H96000000,1,0,0,0,100,100,0,0,1,${Math.round(size / 7)},7,7,40,40,22,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,Big,,0,0,0,,{\\frz2}${esc(lines[0])}${lines[1] ? `\\N{\\c&H00FFFFFF&}${esc(lines[1])}` : ""}
`);
  const fp = (p: string) => `'${resolve(p).replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;
  await run("ffmpeg", ["-y", "-v", "error", ...(o.seek ? ["-ss", String(o.seek)] : []), "-i", picture, "-frames:v", "1", "-vf",
    "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1,eq=saturation=1.25:contrast=1.05,"
    + `ass=filename=${fp(ass)}:fontsdir=${fp(o.fontsDir)}:shaping=complex`, "-q:v", "2", o.out]);
}

/**
 * Thumbnail for the other channels (e.g. FarmTechi), the way popular explainer channels do it: its own bright,
 * real-looking AI photo (a person with a clear expression and the key thing, big, on the right), a dark fade on
 * the left, 2-3 short lines of huge words there (yellow, then white, thick outline) and a small channel label.
 * Claude checks the photo for broken faces/hands; returns false (old thumbnail) when no good photo came out.
 */
export async function photoPoster(o: {
  ai: AiImages; picture: string; text: string; font: string; fontsDir: string; workDir: string; out: string; seed: number;
  channelName: string; accent: string; // accent: ASS colour (&H00BBGGRR) of the channel label
}): Promise<boolean> {
  const prompt = `Professional editorial photograph, ${o.picture}. YouTube thumbnail composition: the person and the key object large `
    + `on the RIGHT half, sharp focus, expressive face looking at the camera, very bright vivid saturated colours, warm sunlight, `
    + `high contrast; the LEFT third is a simple softly blurred background. Natural realistic hands and faces, Indian setting. `
    + `No text, no letters, no signs, no logos, no watermark.`;
  let photo: string | null = null;
  for (let round = 0; round < 2 && !photo; round++) {
    const file = await o.ai.draw(prompt, o.seed + 11 + round * 7919, 1280, 720);
    if (!file) break;
    const bad = await findBroken([{ file, expect: o.picture }], o.workDir).catch(() => new Map<number, string>());
    if (bad.size) console.warn(`    thumbnail photo redrawn: ${[...bad.values()][0].slice(0, 80)}`);
    else photo = file;
  }
  if (!photo) return false;

  // Words in up to 3 short lines on the left 60% of the picture.
  const words = o.text.trim().split(/\s+/);
  const per = Math.ceil(words.length / Math.min(3, words.length > 2 ? Math.ceil(words.length / 2) : words.length));
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += per) lines.push(words.slice(i, i + per).join(" "));
  // Size from the letters as seen on screen (a Telugu letter with its vowel sign is one), so the words fill
  // about half the width; each line is placed on its own so the lines sit close together.
  const seen = (l: string) => [...new Intl.Segmenter("te", { granularity: "grapheme" }).segment(l)].length;
  const perLetter = /[\u0C00-\u0C7F\u0900-\u097F]/.test(o.text) ? 0.34 : 0.52;
  const longest = Math.max(...lines.map(seen));
  const size = Math.round(Math.max(100, Math.min(280, 640 / (perLetter * longest), 600 / lines.length / 0.8)));
  const step = Math.round(size * 0.8), top = 360 - ((lines.length - 1) * step) / 2;
  const esc = (t: string) => t.replace(/[{}\\]/g, "");
  const ass = join(o.workDir, "photo-poster.ass");
  writeFileSync(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Big,${o.font},${size},&H0000E6FF,&H00FFFFFF,&H00101010,&H96000000,1,0,0,0,100,100,0,0,1,${Math.round(size / 9)},6,4,50,560,0,1
Style: Tag,${o.font},44,&H00FFFFFF,&H00FFFFFF,${o.accent},&H00000000,1,0,0,0,100,100,0,0,3,14,0,1,50,0,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.map((l, i) => `Dialogue: 0,0:00:00.00,0:00:05.00,Big,,0,0,0,,{\\an4\\pos(48,${Math.round(top + i * step)})\\frz3${i ? "\\c&H00FFFFFF&" : ""}}${esc(l)}`).join("\n")}
Dialogue: 0,0:00:00.00,0:00:05.00,Tag,,0,0,0,,${esc(o.channelName)}
`);
  const fp = (p: string) => `'${resolve(p).replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;
  await run("ffmpeg", ["-y", "-v", "error", "-i", photo, "-f", "lavfi", "-i", "color=black:s=1280x720,format=rgba", "-filter_complex",
    "[0]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1,eq=saturation=1.2:contrast=1.06,unsharp=5:5:0.6[p];"
    + "[1]geq=r=0:g=0:b=0:a='clip(215*(1-X/820),0,215)'[fade];[p][fade]overlay,"
    + `ass=filename=${fp(ass)}:fontsdir=${fp(o.fontsDir)}:shaping=complex`, "-frames:v", "1", "-q:v", "2", o.out]);
  return true;
}
