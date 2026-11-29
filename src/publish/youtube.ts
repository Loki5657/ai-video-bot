import { readFileSync, statSync } from "node:fs";

// YouTube Data API v3 uploads with an OAuth refresh token (see docs/SETUP.md, "YouTube").
// Each upload costs 1,600 of the default 10,000 daily quota units, so a few uploads a day is fine.

export const youtubeConfigured = () =>
  Boolean(process.env.YT_CLIENT_ID && process.env.YT_CLIENT_SECRET && process.env.YT_REFRESH_TOKEN);

export async function accessToken(): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: process.env.YT_CLIENT_ID ?? "",
      client_secret: process.env.YT_CLIENT_SECRET ?? "",
      refresh_token: process.env.YT_REFRESH_TOKEN ?? "",
    }),
  });
  const data = (await res.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!data.access_token) {
    throw new Error(`YouTube login failed (${data.error}: ${data.error_description}). Run "npm run youtube:auth" again.`);
  }
  return data.access_token;
}

export interface YoutubeUpload {
  file: string;
  title: string;
  description: string;
  tags: string[];
  language: string; // e.g. "en", "te"
  privacy: "public" | "unlisted" | "private";
  thumbnail?: string;
  madeForKids?: boolean; // kids channel: YouTube requires this to be declared
}

/** Uploads a video and returns its YouTube ID. */
export async function uploadToYoutube(v: YoutubeUpload): Promise<string> {
  const token = await accessToken();
  const size = statSync(v.file).size;

  // Tags may total at most 500 characters.
  const tags: string[] = [];
  let used = 0;
  for (const t of v.tags) {
    if (used + t.length + 1 > 480) break;
    tags.push(t);
    used += t.length + 1;
  }

  const meta = {
    snippet: {
      title: v.title.slice(0, 100),
      description: v.description.slice(0, 4900),
      tags,
      categoryId: "25", // News & Politics
      defaultLanguage: v.language,
      defaultAudioLanguage: v.language,
    },
    status: { privacyStatus: v.privacy, selfDeclaredMadeForKids: Boolean(v.madeForKids), containsSyntheticMedia: true },
  };

  const start = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(size),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify(meta),
  });
  const uploadUrl = start.headers.get("location");
  if (!start.ok || !uploadUrl) throw new Error(`YouTube upload could not start: ${start.status} ${(await start.text()).slice(0, 300)}`);

  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "video/mp4", "Content-Length": String(size) },
    body: readFileSync(v.file),
    signal: AbortSignal.timeout(30 * 60_000),
  });
  const video = (await put.json()) as { id?: string; status?: { privacyStatus?: string; uploadStatus?: string }; error?: { message?: string } };
  if (!put.ok || !video.id) throw new Error(`YouTube upload failed: ${put.status} ${video.error?.message ?? ""}`);
  // What YouTube actually did: an app YouTube has not approved gets its uploads forced to private.
  const got = video.status?.privacyStatus;
  if (got && got !== v.privacy) console.warn(`    ! YouTube set this video to "${got}" (asked for "${v.privacy}"): https://studio.youtube.com/video/${video.id}/edit`);
  else console.log(`    YouTube: ${got ?? "?"} - https://youtu.be/${video.id}`);

  if (v.thumbnail) {
    const thumb = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${video.id}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
      body: readFileSync(v.thumbnail),
    });
    // Custom thumbnails need a phone-verified channel; the video is still fine without one.
    if (!thumb.ok) console.warn(`    ! thumbnail not set (${thumb.status}): verify your channel at youtube.com/verify`);
  }
  return video.id;
}
