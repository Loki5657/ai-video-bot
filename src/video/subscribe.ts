import { existsSync, renameSync } from "node:fs";
import { duration, run } from "./exec";

const BUTTON = "assets/subscribe/button.png";

/**
 * Every Short ends with a SUBSCRIBE (bell) & FOLLOW button for its last few seconds (owner's rule, Dec 2026: viewers
 * should subscribe and get notified). It fades in and bounces a little, centred low over the ground or legs, never faces (clear of the
 * platform buttons at the bottom). The file is replaced; nothing happens when the button picture is missing.
 */
export async function addSubscribe(file: string, seconds = 3): Promise<void> {
  if (!existsSync(BUTTON) || !existsSync(file)) return;
  const total = await duration(file);
  const t0 = Math.max(0, total - seconds).toFixed(2);
  const tmp = file.replace(/\.mp4$/, ".sub.mp4");
  const width = Number((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", file])).trim()) || 1080;
  await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-loop", "1", "-i", BUTTON, "-filter_complex",
    `[1:v]format=rgba,scale=${Math.round(width * 0.6)}:-1,fade=in:st=${t0}:d=0.35:alpha=1[b];`
    + `[0:v][b]overlay=x=(W-w)/2:y=H*0.72-h/2-28*abs(sin(5*(t-${t0}))):enable='gte(t,${t0})':shortest=1,format=yuv420p`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709",
    "-color_trc", "bt709", "-c:a", "copy", "-movflags", "+faststart", tmp]);
  renameSync(tmp, file);
}
