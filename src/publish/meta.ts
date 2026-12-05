import { readFileSync, statSync } from "node:fs";
import { run } from "../video/exec";

// Facebook Page Reels and Instagram Reels through Meta's Graph API (see docs/SETUP.md, "Facebook and Instagram").
// One long-lived Page access token works for both, as long as the Instagram professional
// account is linked to that Facebook Page.

const version = () => process.env.META_GRAPH_VERSION?.trim() || "v27.0";
const graph = (path: string) => `https://graph.facebook.com/${version()}/${path}`;
const token = () => process.env.META_ACCESS_TOKEN ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const facebookConfigured = () => Boolean(process.env.META_ACCESS_TOKEN && process.env.FB_PAGE_ID);
export const instagramConfigured = () => Boolean(process.env.META_ACCESS_TOKEN && process.env.IG_USER_ID);

async function post<T>(url: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, access_token: token() }),
  });
  const data = (await res.json()) as T & { error?: { message?: string; code?: number } };
  if (!res.ok || data.error) throw new Error(`Meta API ${res.status}: ${data.error?.message ?? JSON.stringify(data).slice(0, 300)}`);
  return data;
}

/** Sends the file bytes to Meta's upload host (used by both Facebook and Instagram). */
async function uploadBytes(uploadUrl: string, file: string): Promise<void> {
  const size = statSync(file).size;
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: { Authorization: `OAuth ${token()}`, offset: "0", file_size: String(size), "Content-Type": "application/octet-stream" },
    body: readFileSync(file),
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) throw new Error(`Meta upload failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

/**
 * Publishes a Reel on the Facebook Page. Returns the video ID.
 * publish=false (used by the key check) uploads the file but never publishes it, then deletes it.
 */
export async function postFacebookReel(file: string, description: string, publish = true, cover?: string | null): Promise<string> {
  const page = process.env.FB_PAGE_ID ?? "";
  const start = await post<{ video_id: string; upload_url: string }>(graph(`${page}/video_reels`), { upload_phase: "start" });
  await uploadBytes(start.upload_url, file);
  if (!publish) {
    await fetch(`${graph(start.video_id)}?access_token=${encodeURIComponent(token())}`, { method: "DELETE" }).catch(() => null);
    return start.video_id;
  }
  await post(graph(`${page}/video_reels`), {
    upload_phase: "finish",
    video_id: start.video_id,
    video_state: "PUBLISHED",
    description: description.slice(0, 2200),
  });
  if (cover) await facebookThumbnail(start.video_id, cover);
  return start.video_id;
}

/** Multipart POST with one picture file (Graph API). */
async function postPicture<T>(url: string, file: string, params: Record<string, string>): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...params, access_token: token() })) form.append(k, v);
  form.append("source", new Blob([readFileSync(file)], { type: "image/jpeg" }), "cover.jpg");
  const res = await fetch(url, { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || data.error) throw new Error(`Meta API ${res.status}: ${data.error?.message ?? JSON.stringify(data).slice(0, 200)}`);
  return data;
}

/** The Reel's cover on Facebook (owner's rule: every video has a proper thumbnail). The Reel is fine without one. */
async function facebookThumbnail(videoId: string, cover: string): Promise<void> {
  // Right after publishing, Facebook may still be processing the Reel: try 3 times, 30 s apart.
  for (let attempt = 1; ; attempt++) {
    try {
      await postPicture(graph(`${videoId}/thumbnails`), cover, { is_preferred: "true" });
      return console.log("    Facebook cover set");
    } catch (e) {
      if (attempt >= 3) return console.warn(`    ! Facebook cover not set: ${(e as Error).message.slice(0, 160)}`);
      await sleep(30_000);
    }
  }
}

/**
 * A public web address of a picture, for Instagram's cover_url (Instagram fetches covers from the web): the picture
 * is uploaded to the Facebook Page as an unpublished photo (never shown on the Page) and its picture address is used.
 */
export async function publicPictureUrl(file: string): Promise<string | null> {
  try {
    const page = process.env.FB_PAGE_ID ?? "";
    const photo = await postPicture<{ id: string }>(graph(`${page}/photos`), file, { published: "false" });
    const res = await fetch(`${graph(photo.id)}?fields=images&access_token=${encodeURIComponent(token())}`);
    const body = (await res.json().catch(() => ({}))) as { images?: { source: string; width: number }[] };
    return [...(body.images ?? [])].sort((a, b) => b.width - a.width)[0]?.source ?? null;
  } catch (e) {
    console.warn(`    ! Instagram cover not prepared: ${(e as Error).message.slice(0, 160)}`);
    return null;
  }
}

/** A public download address of a video already posted on the Page (Instagram can fetch the video from it). */
export async function facebookVideoSource(videoId: string): Promise<string | null> {
  const res = await fetch(`${graph(videoId)}?fields=source&access_token=${encodeURIComponent(token())}`);
  const body = (await res.json().catch(() => ({}))) as { source?: string };
  return body.source ?? null;
}

/**
 * Publishes a Reel on the Instagram professional account. Returns the media ID.
 * publish=false (used by the key check) uploads and waits for processing but never publishes;
 * Instagram discards unpublished uploads after 24 hours.
 */
/**
 * A copy in exactly the format Instagram's servers expect: constant 30 fps (joined scenes drift slightly, e.g.
 * 29.997 fps, and Instagram rejects that with "ProcessingFailedError" / error 2207076), 48 kHz AAC, H.264 High
 * 4.0, TV colour range (pictures give full-range "yuvj420p" video, which Instagram also rejects with 2207076),
 * a steady 3.5 Mbps (flat stickman drawings came out at 0.4 Mbps and Instagram kept failing them with 2207076, even
 * from the Facebook copy), index at the start. Falls back to the original when ffmpeg is not installed.
 */
export async function instagramSafe(file: string): Promise<string> {
  const out = file.replace(/\.mp4$/, "") + ".instagram.mp4";
  try {
    await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-vf", "scale=out_range=tv:out_color_matrix=bt709,format=yuv420p", "-r", "30", "-fps_mode", "cfr", "-c:v", "libx264", "-profile:v", "high",
      "-level", "4.0", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-preset", "veryfast", "-b:v", "3500k", "-minrate", "3500k", "-maxrate", "3500k", "-bufsize", "7000k", "-x264-params", "nal-hrd=cbr",
      "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", out]);
    return out;
  } catch (e) {
    console.warn(`    (could not make an Instagram-format copy, sending the original: ${(e as Error).message.slice(0, 100)})`);
    return file;
  }
}

export async function postInstagramReel(file: string, caption: string, publish = true, backupUrl?: () => Promise<string | null>,
  cover?: string | null): Promise<string> {
  file = await instagramSafe(file);
  const coverUrl = cover && publish ? await publicPictureUrl(cover) : null;
  // Instagram's upload server sometimes answers "ProcessingFailedError", e.g. right after the same video was
  // posted as a Facebook Reel (a few minutes later it is accepted). So wait and try again twice (2, then 4 minutes);
  // then let Instagram fetch the video from its Facebook copy instead (backupUrl), else start over a few times.
  for (let attempt = 1; ; attempt++) {
    try {
      return await instagramOnce(file, caption, publish, undefined, coverUrl);
    } catch (e) {
      const msg = (e as Error).message;
      // "Media upload has failed with error code 2207076" (Dec 4-5 2026, FarmTechi Reels) is the same refusal in other words.
      const refused = /ProcessingFailed|2207076|could not process/.test(msg);
      if (refused && publish && attempt <= 2) {
        console.warn(`    Instagram is not ready for this video yet (try ${attempt}); waiting ${attempt * 2} minutes...`);
        await sleep(attempt * 120_000);
        continue;
      }
      if (refused && backupUrl) {
        const url = await backupUrl().catch(() => null);
        if (url) {
          console.warn("    Instagram upload server refused the file: letting Instagram fetch it from the Facebook copy instead");
          return await instagramOnce(file, caption, publish, url, coverUrl);
        }
      }
      if (attempt >= 3 || !(refused || /retriable|timed out|ECONNRESET|5\d\d /.test(msg))) throw e;
      console.warn(`    Instagram try ${attempt} failed (${msg.slice(0, 120)}), trying again in ${attempt * 30}s...`);
      await sleep(attempt * 30_000);
    }
  }
}

export async function instagramOnce(file: string, caption: string, publish: boolean, videoUrl?: string, coverUrl?: string | null): Promise<string> {
  const ig = process.env.IG_USER_ID ?? "";
  const container = await post<{ id: string; uri: string }>(graph(`${ig}/media`), {
    media_type: "REELS",
    ...(videoUrl ? { video_url: videoUrl } : { upload_type: "resumable" }),
    caption: caption.slice(0, 2200),
    share_to_feed: "true",
    ...(coverUrl ? { cover_url: coverUrl } : {}),
  });
  if (!videoUrl) await uploadBytes(container.uri, file);

  // Instagram processes the video before it can be published (usually under a minute).
  for (let i = 0; i < 60; i++) {
    await sleep(10_000);
    const res = await fetch(`${graph(container.id)}?fields=status_code,status&access_token=${encodeURIComponent(token())}`);
    const s = (await res.json()) as { status_code?: string; status?: string };
    if (s.status_code === "FINISHED") {
      if (!publish) return container.id;
      const done = await post<{ id: string }>(graph(`${ig}/media_publish`), { creation_id: container.id });
      return done.id;
    }
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error(`Instagram could not process the video: ${s.status}`);
  }
  throw new Error("Instagram took more than 10 minutes to process the video");
}
