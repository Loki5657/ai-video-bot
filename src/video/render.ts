import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "./exec";

const BG = "0x0f172a"; // dark navy background when no clip was found

const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2"];

// Paths inside a filtergraph need ':' and '\' escaped, and are quoted.
const filterPath = (p: string) => `'${p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;

/** One scene: stock clip (looped, cropped to fill) + narration + burned-in captions. */
export async function renderScene(o: {
  clip: string | null;
  audio: string;
  seconds: number;
  width: number;
  height: number;
  ass: string;
  out: string;
}): Promise<void> {
  const { width: w, height: h } = o;
  const video = o.clip
    ? ["-stream_loop", "-1", "-i", o.clip]
    : ["-f", "lavfi", "-i", `color=c=${BG}:s=${w}x${h}:r=30`];
  const fill = o.clip ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},` : "";
  const graph =
    `[0:v]${fill}setsar=1,fps=30,eq=brightness=-0.06,format=yuv420p,ass=filename=${filterPath(o.ass)}:shaping=complex[v];` +
    `[1:a]aresample=44100,apad[a]`;

  await run("ffmpeg", ["-y", "-v", "error", ...video, "-i", o.audio, "-filter_complex", graph,
    "-map", "[v]", "-map", "[a]", "-t", o.seconds.toFixed(3), ...encode, o.out]);
}

/** Joins scene files (all encoded the same way) without re-encoding. */
export async function concat(parts: string[], listFile: string, out: string): Promise<void> {
  writeFileSync(listFile, parts.map((p) => `file '${resolve(p).replace(/'/g, "'\\''")}'`).join("\n"));
  await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy",
    "-movflags", "+faststart", out]);
}

/** A still frame from the first clip, darkened, with the title written over it. */
export async function thumbnail(o: { clip: string | null; ass: string; width: number; height: number; out: string }) {
  const { width: w, height: h } = o;
  const input = o.clip ? ["-ss", "1", "-i", o.clip] : ["-f", "lavfi", "-i", `color=c=${BG}:s=${w}x${h}`];
  const fill = o.clip ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},` : "";
  await run("ffmpeg", ["-y", "-v", "error", ...input, "-frames:v", "1",
    "-vf", `${fill}setsar=1,eq=brightness=-0.18,ass=filename=${filterPath(o.ass)}:shaping=complex`, "-q:v", "3", o.out]);
}
