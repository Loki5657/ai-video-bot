import { existsSync } from "node:fs";
import { run } from "../video/exec";

/**
 * The cover (thumbnail) of a Short / Reel, 1080x1920 JPEG: the video's own thumbnail (1280x720, big words) in the
 * middle at full width over a blurred, enlarged copy of itself, so its words and faces are all kept. Without a
 * thumbnail (e.g. a video made outside the bot), a frame of the Short itself (1.5 s in: the hook and its headline).
 * Owner's rule (Dec 2026): every video on YouTube, Facebook and Instagram has a proper thumbnail, Shorts too.
 * Returns null when ffmpeg is missing or fails; the video is then posted without a cover.
 */
export async function shortCover(o: { thumbnail?: string; short: string; out: string }): Promise<string | null> {
  try {
    if (o.thumbnail && existsSync(o.thumbnail)) {
      await run("ffmpeg", ["-y", "-v", "error", "-i", o.thumbnail, "-filter_complex",
        "[0:v]split=2[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=28:2,eq=brightness=-0.06:saturation=1.2[bg];"
        + "[b]scale=1080:-2[fg];[bg][fg]overlay=0:(H-h)/2,format=yuvj420p", "-frames:v", "1", "-q:v", "3", o.out]);
    } else {
      await run("ffmpeg", ["-y", "-v", "error", "-ss", "1.5", "-i", o.short, "-frames:v", "1",
        "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,format=yuvj420p", "-q:v", "3", o.out]);
    }
    return existsSync(o.out) ? o.out : null;
  } catch (e) {
    console.warn(`    (no cover picture for ${o.short}: ${(e as Error).message.slice(0, 120)})`);
    return null;
  }
}
