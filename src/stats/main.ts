import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettings } from "../config";
import { accessToken, youtubeConfigured } from "../publish/youtube";

// Collects read-only statistics for one channel's YouTube, Instagram and Facebook accounts
// (last 28 days + all-time totals) into stats/<channel>/latest.json, and adds one line per day to
// stats/<channel>/history.jsonl for the follower charts. Run by the "Stats" workflow.
// Every number is fetched on its own: if one is not available (e.g. revenue on a channel that is
// not monetized), the rest still work and a note explains what is missing.

const DAYS = 28;
const day = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date();
const from = new Date(today.getTime() - DAYS * 86_400_000);
const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));
/** Total of the known numbers; null when none is known (shown as "—", not a misleading 0). */
const sum = (xs: (number | null)[]) => (xs.some((x) => x !== null && x !== undefined) ? xs.reduce<number>((a, b) => a + (b ?? 0), 0) : null);

type Notes = string[];
async function getJson(url: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const err = body.error as { message?: string } | string | undefined;
  if (!res.ok || err) throw new Error(typeof err === "string" ? err : err?.message ?? `HTTP ${res.status}`);
  return body;
}
/** Runs `fn`; on failure writes a short note and returns null. */
async function attempt<T>(notes: Notes, what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    const note = `${what}: ${(e as Error).message.replace(/\s+/g, " ").slice(0, 180)}`;
    if (!notes.includes(note)) notes.push(note);
    return null;
  }
}

// ------------------------------------------------------------------ YouTube
async function youtube() {
  if (!youtubeConfigured()) return { ok: false, reason: "YouTube account not connected" };
  const notes: Notes = [];
  const auth = { Authorization: `Bearer ${await accessToken()}` };
  const api = (path: string) => getJson(`https://www.googleapis.com/youtube/v3/${path}`, auth);
  const analytics = (q: Record<string, string>) => getJson(`https://youtubeanalytics.googleapis.com/v2/reports?${new URLSearchParams({
    ids: "channel==MINE", startDate: day(from), endDate: day(today), ...q })}`, auth);
  const rows = (r: Record<string, unknown> | null) => {
    if (!r) return [];
    const heads = (r.columnHeaders as { name: string }[]).map((h) => h.name);
    return ((r.rows as unknown[][]) ?? []).map((row) => Object.fromEntries(heads.map((h, i) => [h, row[i]])));
  };

  const ch = await attempt(notes, "channel", () => api("channels?part=snippet,statistics,contentDetails&mine=true"));
  if (!ch) return { ok: false, reason: `Reconnect YouTube to allow statistics (npm run youtube:auth). ${notes[0] ?? ""}` };
  const item = (ch.items as Record<string, any>[])?.[0];
  if (!item) return { ok: false, reason: "No YouTube channel on this account" };

  // Recent uploads with views / likes / comments
  const uploads = item.contentDetails?.relatedPlaylists?.uploads as string | undefined;
  const list = uploads ? await attempt(notes, "videos", () => api(`playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}`)) : null;
  const ids = ((list?.items as Record<string, any>[]) ?? []).map((i) => i.contentDetails.videoId as string);
  const vids = ids.length ? await attempt(notes, "video stats", () => api(`videos?part=snippet,statistics,status&id=${ids.join(",")}`)) : null;

  // Analytics (needs the statistics permission): 28-day totals, per-video shares, daily series, revenue
  const total = rows(await attempt(notes, "analytics", () => analytics({
    metrics: "views,likes,comments,shares,subscribersGained,subscribersLost,estimatedMinutesWatched" })))[0] ?? {};
  const perVideo = new Map(rows(await attempt(notes, "per-video shares", () => analytics({
    dimensions: "video", metrics: "views,likes,shares", sort: "-views", maxResults: "200" }))).map((r) => [r.video, r]));
  // Each video's whole life (not only 28 days): subscribers it brought in and hours watched.
  const lifetime = new Map(rows(await attempt(notes, "per-video subscribers", () => getJson(`https://youtubeanalytics.googleapis.com/v2/reports?${new URLSearchParams({
    ids: "channel==MINE", startDate: "2006-01-01", endDate: day(today), dimensions: "video",
    metrics: "subscribersGained,estimatedMinutesWatched", sort: "-estimatedMinutesWatched", maxResults: "200" })}`, auth))).map((r) => [r.video, r]));
  const daily = rows(await attempt(notes, "daily", () => analytics({ dimensions: "day", metrics: "views,subscribersGained,subscribersLost", sort: "day" })));
  const money = rows(await attempt(notes, "revenue (only for monetized channels)", () => analytics({ metrics: "estimatedRevenue" })))[0];

  const videos = ((vids?.items as Record<string, any>[]) ?? []).map((v) => ({
    id: v.id, title: v.snippet.title, url: `https://youtu.be/${v.id}`, published: v.snippet.publishedAt, privacy: v.status?.privacyStatus,
    views: num(v.statistics.viewCount), likes: num(v.statistics.likeCount), comments: num(v.statistics.commentCount),
    shares: num(perVideo.get(v.id)?.shares),
    subscribers: num(lifetime.get(v.id)?.subscribersGained),
    watchHours: lifetime.get(v.id) ? Math.round((Number(lifetime.get(v.id)!.estimatedMinutesWatched) || 0) / 6) / 10 : null,
  }));
  const recent = videos.filter((v) => new Date(v.published) >= from);
  return {
    ok: true, notes, name: item.snippet.title, url: `https://www.youtube.com/channel/${item.id}`,
    allTime: { subscribers: num(item.statistics.subscriberCount), views: num(item.statistics.viewCount), videos: num(item.statistics.videoCount) },
    totals: {
      videos: recent.length,
      views: num(total.views) ?? sum(recent.map((v) => v.views)),
      likes: num(total.likes) ?? sum(recent.map((v) => v.likes)),
      comments: num(total.comments) ?? sum(recent.map((v) => v.comments)),
      shares: num(total.shares),
      watchMinutes: num(total.estimatedMinutesWatched),
      newFollowers: num(total.subscribersGained),
      unfollows: num(total.subscribersLost),
      revenue: money ? num(money.estimatedRevenue) : null,
    },
    daily: daily.map((d) => ({ date: d.day, views: num(d.views), gained: num(d.subscribersGained), lost: num(d.subscribersLost) })),
    videos,
  };
}

// ------------------------------------------------------------------ Meta (Instagram + Facebook)
const graph = (path: string, params: Record<string, string> = {}) => {
  const v = process.env.META_GRAPH_VERSION?.trim() || "v27.0";
  return getJson(`https://graph.facebook.com/${v}/${path}?${new URLSearchParams({ ...params, access_token: process.env.META_ACCESS_TOKEN ?? "" })}`);
};
const since = String(Math.floor(from.getTime() / 1000));
const until = String(Math.floor(today.getTime() / 1000));
/** Insights come back as [{name, values:[{value}]} | {name, total_value:{value}}]. */
const insightMap = (r: Record<string, unknown> | null) =>
  new Map(((r?.data as Record<string, any>[]) ?? []).map((m) => [m.name as string, m.total_value?.value ?? m.values?.[0]?.value]));

async function instagram() {
  const ig = process.env.IG_USER_ID;
  if (!ig || !process.env.META_ACCESS_TOKEN) return { ok: false, reason: "Instagram account not connected" };
  const notes: Notes = [];
  const acct = await attempt(notes, "account", () => graph(ig, { fields: "username,followers_count,follows_count,media_count" }));
  if (!acct) return { ok: false, reason: notes[0] };
  const media = await attempt(notes, "posts", () => graph(`${ig}/media`, {
    fields: "id,caption,media_product_type,media_type,permalink,timestamp,like_count,comments_count", limit: "30" }));
  const posts = ((media?.data as Record<string, any>[]) ?? []).filter((m) => m.media_type === "VIDEO" || m.media_product_type === "REELS");
  const videos = [];
  for (const m of posts) {
    const ins = insightMap(await attempt(notes, "post insights (needs instagram_manage_insights)",
      () => graph(`${m.id}/insights`, { metric: "views,reach,likes,comments,shares,saved" })));
    videos.push({
      id: m.id, title: String(m.caption ?? "").split("\n")[0].slice(0, 90), url: m.permalink, published: m.timestamp,
      views: num(ins.get("views")), likes: num(ins.get("likes") ?? m.like_count), comments: num(ins.get("comments") ?? m.comments_count),
      shares: num(ins.get("shares")), saves: num(ins.get("saved")), reach: num(ins.get("reach")),
    });
  }
  // Follows and unfollows in the period (Instagram may only report these for accounts with 100+ followers)
  const fu = await attempt(notes, "follows/unfollows (Instagram reports these only for accounts with 100+ followers)", () =>
    graph(`${ig}/insights`, { metric: "follows_and_unfollows", period: "day", metric_type: "total_value", breakdown: "follow_type", since, until }));
  const results = (((fu?.data as Record<string, any>[])?.[0]?.total_value?.breakdowns?.[0]?.results) ?? []) as { dimension_values: string[]; value: number }[];
  const pick = (k: string) => results.find((r) => r.dimension_values?.[0] === k)?.value ?? null;
  const acctViews = insightMap(await attempt(notes, "account views", () =>
    graph(`${ig}/insights`, { metric: "views,reach", period: "day", metric_type: "total_value", since, until })));
  const recent = videos.filter((v) => new Date(v.published) >= from);
  return {
    ok: true, notes, name: `@${acct.username}`, url: `https://www.instagram.com/${acct.username}/`,
    allTime: { followers: num(acct.followers_count), following: num(acct.follows_count), posts: num(acct.media_count) },
    totals: {
      videos: recent.length,
      views: num(acctViews.get("views")) ?? sum(recent.map((v) => v.views)),
      likes: sum(recent.map((v) => v.likes)),
      comments: sum(recent.map((v) => v.comments)),
      shares: sum(recent.map((v) => v.shares)),
      newFollowers: pick("FOLLOWER"),
      unfollows: pick("NON_FOLLOWER"),
      revenue: null,
    },
    revenueNote: "Instagram does not share earnings through its API.",
    videos,
  };
}

async function facebook() {
  const page = process.env.FB_PAGE_ID;
  if (!page || !process.env.META_ACCESS_TOKEN) return { ok: false, reason: "Facebook Page not connected" };
  const notes: Notes = [];
  const info = await attempt(notes, "page", () => graph(page, { fields: "name,link,followers_count,fan_count" }));
  if (!info) return { ok: false, reason: notes[0] };
  const reels = await attempt(notes, "reels", () => graph(`${page}/video_reels`, { fields: "id,description,created_time,permalink_url", limit: "30" }));
  const videos = [];
  for (const r of (reels?.data as Record<string, any>[]) ?? []) {
    const ins = insightMap(await attempt(notes, "reel insights (needs read_insights)", () => graph(`${r.id}/video_insights`)));
    const social = (ins.get("post_video_social_actions") ?? {}) as Record<string, number>;
    const reactions = (ins.get("post_video_likes_by_reaction_type") ?? {}) as Record<string, number>;
    videos.push({
      id: r.id, title: String(r.description ?? "").split("\n")[0].slice(0, 90),
      url: r.permalink_url?.startsWith("http") ? r.permalink_url : `https://www.facebook.com${r.permalink_url ?? ""}`, published: r.created_time,
      views: num(ins.get("blue_reels_play_count") ?? ins.get("fb_reels_total_plays") ?? ins.get("total_video_views")),
      likes: Object.keys(reactions).length ? sum(Object.values(reactions)) : null,
      comments: num(social.COMMENT), shares: num(social.SHARE),
    });
  }
  // Follows / unfollows per day over the period (metric names differ between API versions: try both)
  const series = async (metric: string) => {
    const r = await graph(`${page}/insights`, { metric, period: "day", since, until });
    const values = ((r.data as Record<string, any>[])?.[0]?.values ?? []) as { value: number }[];
    if (!values.length) throw new Error("no data");
    return sum(values.map((v) => (typeof v.value === "number" ? v.value : null)));
  };
  const follows = await attempt(notes, "new followers (needs read_insights)", () => series("page_daily_follows_unique").catch(() => series("page_daily_follows")));
  const unfollows = await attempt(notes, "unfollows (needs read_insights)", () => series("page_daily_unfollows_unique"));
  const earnings = await attempt(notes, "revenue (only for monetized Pages)", async () => {
    const r = await graph(`${page}/insights`, { metric: "content_monetization_earnings", period: "day", since, until });
    const values = ((r.data as Record<string, any>[])?.[0]?.values ?? []) as { value: unknown }[];
    // value is a number or {microAmount, currency}
    return sum(values.map((v) => typeof v.value === "number" ? v.value
      : (v.value as { microAmount?: number })?.microAmount !== undefined ? (v.value as { microAmount: number }).microAmount / 1e6 : null));
  });
  const recent = videos.filter((v) => new Date(v.published) >= from);
  return {
    ok: true, notes, name: info.name, url: info.link,
    allTime: { followers: num(info.followers_count), likes: num(info.fan_count) },
    totals: {
      videos: recent.length, views: sum(recent.map((v) => v.views)), likes: sum(recent.map((v) => v.likes)),
      comments: sum(recent.map((v) => v.comments)), shares: sum(recent.map((v) => v.shares)),
      newFollowers: follows, unfollows, revenue: earnings,
    },
    videos,
  };
}

async function main() {
  const s = loadSettings();
  console.log(`== Stats for "${s.channel}" (${s.channelName}), ${day(from)} to ${day(today)}`);
  const [yt, ig, fb] = await Promise.all([
    youtube().catch((e: Error) => ({ ok: false, reason: e.message })),
    instagram().catch((e: Error) => ({ ok: false, reason: e.message })),
    facebook().catch((e: Error) => ({ ok: false, reason: e.message })),
  ]);
  for (const [n, r] of [["YouTube", yt], ["Instagram", ig], ["Facebook", fb]] as const) {
    const x = r as { ok: boolean; reason?: string; notes?: string[]; totals?: Record<string, unknown> };
    console.log(`  ${n}: ${x.ok ? JSON.stringify(x.totals) : `skipped (${x.reason})`}`);
    x.notes?.forEach((note) => console.log(`    note: ${note}`));
  }
  const dir = join("stats", s.channel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "latest.json"), JSON.stringify({
    channel: s.channel, name: s.channelName, updatedAt: today.toISOString(), period: { from: day(from), to: day(today), days: DAYS },
    youtube: yt, instagram: ig, facebook: fb,
  }, null, 2));

  // One line per day (today's line is replaced if the stats are refreshed again today).
  const hist = join(dir, "history.jsonl");
  const lines = existsSync(hist) ? readFileSync(hist, "utf8").trim().split("\n").filter(Boolean).filter((l) => !l.includes(`"date":"${day(today)}"`)) : [];
  const a = (r: unknown) => (r as { ok: boolean; allTime?: Record<string, number | null> }).ok ? (r as { allTime: Record<string, number | null> }).allTime : null;
  lines.push(JSON.stringify({ date: day(today), youtube: a(yt), instagram: a(ig), facebook: a(fb) }));
  writeFileSync(hist, lines.slice(-400).join("\n") + "\n");
  console.log(`Saved ${dir}/latest.json`);
}

main().catch((e: Error) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
