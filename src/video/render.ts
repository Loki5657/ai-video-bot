import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { run } from "./exec";

const BG = "0x0f172a"; // dark navy background when no clip was found

const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-color_range", "tv",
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
  /** Movement on a still picture: 0 zoom in, 1 zoom out, 2 pan right, 3 pan left (varied scene to scene). */
  motion?: number;
  /** Show a video clip whole (letterboxed over a blur) instead of cropping it to fill the frame. */
  fit?: boolean;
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
      zoom(o.motion ?? 0, frames, w, h);
  } else if (o.visual && o.fit) {
    // Whole clip visible (e.g. an animated group scene in a tall Short) over a blurred copy of itself.
    input = ["-stream_loop", "-1", "-i", o.visual.file];
    fill =
      `setsar=1,split[bgsrc][fgsrc];` +
      `[bgsrc]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=30:2,eq=brightness=-0.25[bg];` +
      `[fgsrc]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,`;
  } else if (o.visual) {
    input = ["-stream_loop", "-1", "-i", o.visual.file];
    fill = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},`;
  } else {
    input = ["-f", "lavfi", "-i", `color=c=${BG}:s=${w}x${h}:r=30`];
    fill = "";
  }
  const graph =
    `[0:v]${fill}setsar=1,fps=30,eq=brightness=-0.06,scale=out_range=tv,format=yuv420p,${assFilter(o.ass, o.fontsDir)}[v];` +
    `[1:a]aresample=44100,apad[a]`;

  await run("ffmpeg", ["-y", "-v", "error", ...input, "-i", o.audio, "-filter_complex", graph,
    "-map", "[v]", "-map", "[a]", "-t", o.seconds.toFixed(3), ...encode, o.out]);
}

/** Slow camera movement over a still picture, so it feels alive. */
function zoom(motion: number, frames: number, w: number, h: number): string {
  const p = `on/${frames}`; // 0 -> 1 over the scene
  const [z, x] = [
    [`1+0.12*${p}`, `iw/2-(iw/zoom/2)`], // zoom in
    [`1.12-0.12*${p}`, `iw/2-(iw/zoom/2)`], // zoom out
    [`1.12`, `(iw-iw/zoom)*${p}`], // pan right
    [`1.12`, `(iw-iw/zoom)*(1-${p})`], // pan left
  ][((motion % 4) + 4) % 4];
  return `zoompan=z='${z}':x='${x}':y='ih/2-(ih/zoom/2)':d=1:s=${w}x${h}:fps=30,`;
}

/** Mixes quiet background music (looped, faded out at the end) under the voice; silent during `quiet` (the intro). */
export async function addMusic(video: string, music: string, seconds: number, out: string, quiet?: [number, number]): Promise<void> {
  const fadeAt = Math.max(0, seconds - 3).toFixed(2);
  const vol = quiet ? `volume='0.10*(1-between(t,${quiet[0].toFixed(3)},${quiet[1].toFixed(3)}))':eval=frame` : "volume=0.10";
  await run("ffmpeg", ["-y", "-v", "error", "-i", video, "-stream_loop", "-1", "-i", music, "-filter_complex",
    `[1:a]${vol},afade=t=in:d=2,afade=t=out:st=${fadeAt}:d=3[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[a]`,
    "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-t", seconds.toFixed(3), "-movflags", "+faststart", out]);
}

/** Joins scene files (all encoded the same way) without re-encoding. */
export async function concat(parts: string[], listFile: string, out: string): Promise<void> {
  writeFileSync(listFile, parts.map((p) => `file '${resolve(p).replace(/'/g, "'\\''")}'`).join("\n"));
  await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy",
    "-movflags", "+faststart", out]);
}

/**
 * The channel's intro clip (assets/intro/<channel>.mp4) turned into exactly the same format as the scene files
 * (size, 30 fps, 44.1 kHz stereo; silent sound when the clip has none, black bars when its shape differs), so it
 * can be joined between scenes without re-encoding anything else.
 */
export async function prepareIntro(o: { intro: string; width: number; height: number; out: string }): Promise<string> {
  const { width: w, height: h } = o;
  const hasSound = (await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", o.intro])).trim() !== "";
  await run("ffmpeg", ["-y", "-v", "error", "-i", o.intro, ...(hasSound ? [] : ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]),
    "-filter_complex", `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,scale=out_range=tv,format=yuv420p[v];` +
      `[${hasSound ? "0:a" : "1:a"}]aresample=44100,aformat=channel_layouts=stereo[a]`,
    "-map", "[v]", "-map", "[a]", "-shortest", ...encode, "-movflags", "+faststart", o.out]);
  return o.out;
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
