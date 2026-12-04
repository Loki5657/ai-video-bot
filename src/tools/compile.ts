import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { loadSettings } from "../config";
import { geminiJson } from "../gemini";
import { duration, run } from "../video/exec";
import { ensureFont, resolveTheme } from "../video/themes";
import type { PublishManifest } from "../types";

/**
 * A compilation: several finished long videos from the channel's library joined into one long video (kids
 * channels get most of their watch time this way), with YouTube chapters, a 2x2 thumbnail and a title.
 *   npx tsx src/tools/compile.ts --dir=library --format=song [--minutes=40]
 *   npx tsx src/tools/compile.ts --dir=library --format=song --pick   -> prints which library videos it needs
 * The library folder holds <date>-<run>.mp4 + .json (+ .jpg) files, as kept by scripts/keep-in-library.sh.
 * Only videos that were really posted on YouTube are used (state/<channel>/published.json), never test renders,
 * and songs and stories are never mixed. Nothing is made when fewer than 2 new videos came since the last one.
 */
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const lib = arg("dir", "library");
const format = arg("format", "story");
const minutes = Number(arg("minutes", format === "song" ? "40" : "45")) || 40;
const settings = loadSettings();
// A planned compilation (songs.plan "<date>": "COMPILE: <base>,<base> | <what it is>"): exactly these library videos, in
// this order, e.g. Phonics A-M + N-Z = one A-Z Phonics video (reuses posted videos: no new pictures, clips or songs).
const planDate = arg("plan", "");
const planned = planDate ? (settings.songs.plan[planDate] ?? "").match(/^COMPILE:\s*([^|]+)\|?\s*(.*)$/i) : null;
if (planDate && !planned) { console.log(`No compilation planned for ${planDate}.`); process.exit(0); }
const only = planned ? planned[1].split(",").map((b) => b.trim()).filter(Boolean) : [];
const hint = planned ? planned[2].trim() : "";
const date = new Date().toISOString().slice(0, 10);
const outDir = join("out", date);
const work = join("out", "compile-work");
const stateDir = join("state", settings.channel);

interface Item { base: string; title: string; tags: string[]; language: string; mp4: string; jpg: string | null; seconds: number; outro: number }
const Meta = z.object({ title: z.string(), tags: z.array(z.string()).default([]), language: z.string().default(settings.language),
  format: z.string().nullish(), outroSeconds: z.number().nullish() }).passthrough();
type MetaT = z.infer<typeof Meta>;
// Library entries kept before formats were recorded: English songs say "Song" in the title, the rest are stories.
const formatOf = (m: MetaT) => m.format ?? (m.language === "English" && /song|rhyme/i.test(m.title) ? "song" : "story");

// Runs whose long video is on YouTube.
const posts = existsSync(join(stateDir, "published.json"))
  ? (JSON.parse(readFileSync(join(stateDir, "published.json"), "utf8")).posts as { platform: string; kind: string; run?: string }[]) : [];
const posted = new Set(posts.filter((p) => p.platform === "youtube" && p.kind === "long" && p.run).map((p) => p.run));
// What went into the last compilation of this format.
const compFile = join(stateDir, "compilations.json");
const comps = existsSync(compFile) ? JSON.parse(readFileSync(compFile, "utf8")) as Record<string, { date: string; videos: string[] }> : {};
const before = new Set(comps[format]?.videos ?? []);

// Newest first (names start with the date).
const candidates = readdirSync(lib).filter((f) => f.endsWith(".json")).sort().reverse().map((f) => f.replace(/\.json$/, ""))
  .map((base) => ({ base, meta: Meta.parse(JSON.parse(readFileSync(join(lib, `${base}.json`), "utf8"))) }))
  .filter((c) => only.length ? only.includes(c.base) : posted.has(c.base.split("-").pop()) && formatOf(c.meta) === format)
  .sort((a, b) => only.length ? only.indexOf(a.base) - only.indexOf(b.base) : 0)
  .slice(0, 25);
if (process.argv.includes("--pick")) {
  candidates.forEach((c) => console.log(c.base));
  process.exit(0);
}
const fresh = candidates.filter((c) => !before.has(c.base)).length;
if (candidates.length < 2 || (fresh < 2 && !only.length)) {
  console.log(`No ${format} compilation this time: ${candidates.length} posted ${format} video(s), ${fresh} new since the last compilation (need 2+).`);
  process.exit(0);
}
mkdirSync(outDir, { recursive: true });
mkdirSync(work, { recursive: true });

// Newest videos until the compilation is about `minutes` long; played newest first.
const items: Item[] = [];
for (const { base, meta } of candidates) {
  const mp4 = join(lib, `${base}.mp4`);
  if (!existsSync(mp4)) continue;
  items.push({ base, title: meta.title, tags: meta.tags, language: meta.language, mp4,
    jpg: existsSync(join(lib, `${base}.jpg`)) ? join(lib, `${base}.jpg`) : null, outro: meta.outroSeconds ?? 0,
    seconds: (await duration(mp4)) - (meta.outroSeconds ?? 0) });
  if (!only.length && items.length >= 2 && items.reduce((n, i) => n + i.seconds, 0) >= minutes * 60) break;
}
if (items.length < 2) { console.log(`No ${format} compilation: fewer than 2 videos could be downloaded.`); process.exit(0); }
const total = items.reduce((n, i) => n + i.seconds, 0);
const length = Math.round(total / 60);
const language = items[0].language;
console.log(`Joining ${items.length} ${format} videos (${length} minutes):`);
items.forEach((i) => console.log(`  - ${i.title} (${(i.seconds / 60).toFixed(1)} min)`));

// 1. Join. Each video is first converted to exactly the same format on its own (older videos differ in colour
// range and sound, even between scenes of one video, which breaks a single-pass join), then the copies are joined.
const out = join(outDir, "youtube-long.mp4");
// Each video's own ending clip is cut off; the channel's ending plays once, at the very end.
const outroClip = join("assets", "outro", `${settings.channel}.mp4`);
const sources = [...items.map((i) => ({ file: i.mp4, seconds: i.outro ? i.seconds : 0 })),
  ...(existsSync(outroClip) ? [{ file: outroClip, seconds: 0 }] : [])];
const parts: string[] = [];
for (const [k, i] of sources.entries()) {
  const part = join(work, `part${k}.mp4`);
  await run("ffmpeg", ["-y", "-v", "error", "-i", i.file, ...(i.seconds ? ["-t", i.seconds.toFixed(3)] : []),
    "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease:out_range=tv,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-color_range", "tv", "-g", "60",
    "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", part]);
  parts.push(part);
  console.log(`  converted ${k + 1}/${sources.length}`);
}
const list = join(work, "list.txt");
writeFileSync(list, parts.map((f) => `file '${resolve(f).replace(/'/g, "'\\''")}'`).join("\n") + "\n");
await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out]);

// 2. Chapters: YouTube turns "0:00 Title" lines in the description into chapters.
const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
let t = 0;
const chapters = items.map((i) => { const line = `${clock(t)} ${i.title}`; t += i.seconds; return line; });

// 3. Title, description and tags.
const kind = format === "song" ? "Songs" : "Stories";
const fallback = { title: `${settings.channelName} | ${items.length} ${kind} in 1 | ${length} Minutes`,
  description: `${items.length} of our ${kind.toLowerCase()} in one, ${length} minutes of learning and fun.`, tags: [...new Set(items.flatMap((i) => i.tags))].slice(0, 15) };
const meta = await geminiJson(`Write YouTube metadata for a COMPILATION video on the kids channel "${settings.channelName}". Every video in it is a ${format === "song" ? "sing-along learning song" : "story"}.
${settings.styleGuide ? `Channel: ${settings.styleGuide.slice(0, 400)}\n` : ""}It joins these ${items.length} videos, ${length} minutes in total:
${items.map((i) => `- ${i.title}`).join("\n")}
Language: ${language} (you may mix in English search words parents use, like ${format === "song" ? '"Kids Songs", "Nursery Rhymes", "Sing Along"' : '"Kids Stories", "Moral Stories", "Kids Learning"'}).
${hint ? `WHAT THIS VIDEO IS: ${hint}. The title starts with what parents search for it.\n` : ""}title: at most 90 characters, says it is a compilation and its length (e.g. "| ${length} Minutes"), honest, no clickbait.
description: 2-4 friendly sentences for parents about what children will learn and enjoy (no chapter list, it is added automatically).
tags: up to 15.
Return JSON: {"title":"...","description":"...","tags":["..."]}`,
  z.object({ title: z.string().min(5), description: z.string().min(10), tags: z.array(z.string()).max(20) }), { temperature: 0.5 })
  .catch((e: Error) => { console.warn(`  (title writer failed, using a plain title: ${e.message.slice(0, 100)})`); return fallback; });
const description = `${meta.description}\n\n${chapters.join("\n")}\n\nMade with the help of AI (script, voice, pictures and animation).`;

// 4. Thumbnail: the first four videos' thumbnails in a 2x2 grid, with "N in 1 · M minutes" on top.
const thumbs = items.map((i) => i.jpg).filter(Boolean) as string[];
let thumbnail: string | undefined;
if (thumbs.length) {
  // A 2x2 grid of the videos' thumbnails; with fewer than 4 videos the free places show a picture from inside
  // the videos (never the same thumbnail twice, nothing cropped).
  const pics = thumbs.slice(0, 4);
  for (let k = 0; pics.length < 4; k++) {
    const it = items[k % items.length], shot = join(work, `inside${k}.jpg`);
    await run("ffmpeg", ["-y", "-v", "error", "-ss", (it.seconds * (0.35 + 0.25 * Math.floor(k / items.length))).toFixed(1), "-i", it.mp4,
      "-frames:v", "1", "-q:v", "3", "-update", "1", shot]);
    pics.push(shot);
  }
  const tiles = [[0, 0], [640, 0], [0, 360], [640, 360]];
  const font = await ensureFont(resolveTheme({ font: "Ramabhadra", text_color: "#FFFFFF", box_color: "#E8590C", size: "large" }, "Telugu", "Noto Sans Telugu"),
    join(work, "fonts"), "Noto Sans Telugu");
  const ass = join(work, "thumb.ass");
  const sub = language === "Telugu" ? `${length} నిమిషాలు` : `${length} Minutes`;
  // Letter spacing stays 0: libass breaks Telugu letters apart otherwise.
  writeFileSync(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Big,${font.font},110,&H00FFFFFF,&H00FFFFFF,&H000C59E8,&H64000000,1,0,0,0,100,100,0,0,3,22,5,5,0,0,0,1
Style: Sub,${font.font},64,&H00FFFFFF,&H00FFFFFF,&H00702A12,&H64000000,1,0,0,0,100,100,0,0,3,14,4,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,Big,,0,0,0,,{\\pos(640,320)}${/A to Z/i.test(hint) ? "A to Z" : `${items.length} IN 1`}
Dialogue: 0,0:00:00.00,0:00:05.00,Sub,,0,0,0,,{\\pos(640,440)}${sub}
`);
  const fp = (p: string) => `'${resolve(p).replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;
  thumbnail = "youtube-thumbnail.jpg";
  await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=black:s=1280x720", ...pics.flatMap((f) => ["-i", f]), "-filter_complex",
    tiles.map((_, k) => `[${k + 1}]scale=640:360:force_original_aspect_ratio=increase,crop=640:360,setsar=1[t${k}]`).join(";") + ";"
    + tiles.map(([x, y], k) => `${k ? `[b${k - 1}]` : "[0]"}[t${k}]overlay=${x}:${y}${k < tiles.length - 1 ? `[b${k}]` : ""}`).join(";")
    + `,ass=filename=${fp(ass)}:fontsdir=${fp(join(work, "fonts"))}:shaping=complex`,
    "-frames:v", "1", "-q:v", "3", join(outDir, thumbnail)]);
}

// 5. Files for the Studio and the publisher (same format as a normal video).
const manifest: PublishManifest = { channel: settings.channel, date, title: meta.title, description, tags: meta.tags,
  language, long: "youtube-long.mp4", thumbnail, shorts: {} };
writeFileSync(join(outDir, "publish.json"), JSON.stringify(manifest, null, 2));
writeFileSync(join(outDir, "youtube.txt"), `TITLE:\n${meta.title}\n\nDESCRIPTION:\n${description}\n\nTAGS:\n${meta.tags.join(", ")}\n`);
// Remembered once the workflow has posted it (the state folder is saved only after a successful upload).
writeFileSync(compFile, JSON.stringify({ ...comps, [format]: { date, videos: items.map((i) => i.base) } }, null, 2) + "\n");
console.log(`-> ${out} (${clock(total)})\n   Title: ${meta.title}`);
