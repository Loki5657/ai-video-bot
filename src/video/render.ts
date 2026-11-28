import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "./exec";

const BG = "0x0f172a"; // dark navy background when no clip was found

const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2"];

// Paths inside a filtergraph need ':' and '\' escaped, and are quoted.
const filterPath = (p: string) => `'${p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;
// The ass filter, with an extra folder of downloaded fonts when given.
const assFilter = (ass: string, fontsDir?: string) =>
  `ass=filename=${filterPath(ass)}${fontsDir ? `:fontsdir=${filterPath(fontsDir)}` : ""}:shaping=complex`;

/** What fills the screen in a scene: a stock video clip or a still photo. */
export interface Visual {
  kind: "video" | "image";
  file: string;
}

/**
 * One scene: visual + narration + text overlay (fact card and/or captions).
 * Video clips are looped and cropped to fill. Photos are shown whole over a blurred copy
 * of themselves (so nothing important is cut off) with a slow zoom.
 */
export async function renderScene(o: {
  visual: Visual | null;
  audio: string;
  seconds: number;
  width: number;
  height: number;
  ass: string;
  out: string;
  fontsDir?: string;
}): Promise<void> {
  const { width: w, height: h } = o;
  const frames = Math.ceil(o.seconds * 30) + 1;
  let input: string[];
  let fill: string;
  if (o.visual?.kind === "image") {
    input = ["-loop", "1", "-framerate", "30", "-i", o.visual.file];
    fill =
      `setsar=1,split[bgsrc][fgsrc];` +
      `[bgsrc]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=30:2,eq=brightness=-0.25[bg];` +
      `[fgsrc]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,` +
      `zoompan=z='min(1+0.10*on/${frames},1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${w}x${h}:fps=30,`;
  } else if (o.visual) {
    input = ["-stream_loop", "-1", "-i", o.visual.file];
    fill = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},`;
  } else {
    input = ["-f", "lavfi", "-i", `color=c=${BG}:s=${w}x${h}:r=30`];
    fill = "";
  }
  const graph =
    `[0:v]${fill}setsar=1,fps=30,eq=brightness=-0.06,format=yuv420p,${assFilter(o.ass, o.fontsDir)}[v];` +
    `[1:a]aresample=44100,apad[a]`;

  await run("ffmpeg", ["-y", "-v", "error", ...input, "-i", o.audio, "-filter_complex", graph,
    "-map", "[v]", "-map", "[a]", "-t", o.seconds.toFixed(3), ...encode, o.out]);
}

/** Joins scene files (all encoded the same way) without re-encoding. */
export async function concat(parts: string[], listFile: string, out: string): Promise<void> {
  writeFileSync(listFile, parts.map((p) => `file '${resolve(p).replace(/'/g, "'\\''")}'`).join("\n"));
  await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy",
    "-movflags", "+faststart", out]);
}

/** A still frame from the first visual, darkened, with the title written over it. */
export async function thumbnail(o: { visual: Visual | null; ass: string; width: number; height: number; out: string; fontsDir?: string }) {
  const { width: w, height: h } = o;
  const input = !o.visual ? ["-f", "lavfi", "-i", `color=c=${BG}:s=${w}x${h}`]
    : o.visual.kind === "image" ? ["-i", o.visual.file] : ["-ss", "1", "-i", o.visual.file];
  const fill = o.visual ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},` : "";
  await run("ffmpeg", ["-y", "-v", "error", ...input, "-frames:v", "1",
    "-vf", `${fill}setsar=1,eq=brightness=-0.18,${assFilter(o.ass, o.fontsDir)}`, "-q:v", "3", o.out]);
}
