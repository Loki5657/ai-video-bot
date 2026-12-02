import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type Orientation = "landscape" | "portrait";

/** One downloadable stock clip, whatever site it came from. */
interface Candidate {
  id: string;
  duration: number;
  /** Words describing the clip (Pixabay tags, or the words in a Pexels page link). */
  tags: string;
  files: { link: string; width: number; height: number }[];
}

/**
 * Picks stock clips for scenes. Uses Pixabay (PIXABAY_API_KEY, free: https://pixabay.com/api/docs/)
 * and, if you already have one, Pexels (PEXELS_API_KEY; Pexels stopped giving out new keys).
 * Avoids reusing a clip within one video. Returns null when nothing fits, and the renderer
 * then uses a plain background for that scene. Clips in the wrong shape are cropped to fit.
 */
export const footageSource = () =>
  process.env.PIXABAY_API_KEY ? "Pixabay" : process.env.PEXELS_API_KEY ? "Pexels" : null;

export class Footage {
  private used = new Set<string>();
  private limited = new Set<string>();

  constructor(
    private orientation: Orientation,
    private cacheDir: string,
    private mock = false,
    private avoid: string[] = [],
    private region = "",
  ) {
    mkdirSync(cacheDir, { recursive: true });
  }

  async clipFor(keywords: string[]): Promise<string | null> {
    if (this.mock) return null;
    if (!footageSource()) throw new Error("No footage key: set PIXABAY_API_KEY (free at https://pixabay.com/api/docs/)");

    const plain = keywords.filter(Boolean);
    // Try "India temple" before "temple" so local footage wins when the library has it.
    const r = this.region.trim().toLowerCase();
    const queries = [...(r ? plain.map((k) => [`${r} ${k}`, k]) : []), ...plain.map((k) => [k, k])];
    for (const [q, keyword] of queries) {
      // Keep clips whose tags match the keyword itself (the region word does not count: a clip tagged only
      // "india" is not about a lamp) and nothing on the avoid list; best match first, then clips already
      // in the right shape (others get cropped).
      const found = [...(await this.pixabay(q)), ...(await this.pexels(q))]
        .map((c) => ({ c, score: relevance(keyword, c.tags) }))
        .filter(({ c }) => strongMatch(keyword, c.tags) && !this.avoided(c.tags))
        .sort((a, b) => b.score - a.score || Number(this.fits(b.c)) - Number(this.fits(a.c)))
        .map(({ c }) => c);
      for (const c of found) {
        if (this.used.has(c.id) || c.duration < 4) continue;
        const link = this.bestFile(c);
        if (!link) continue;
        this.used.add(c.id);
        const file = await this.download(c.id, link);
        if (file && !(await greenScreen(file, c.duration))) return file;
      }
    }
    return null;
  }

  private avoided(tags: string): boolean {
    const t = ` ${words(tags).join(" ")} `;
    return [...ALWAYS_AVOID, ...this.avoid].some((a) => t.includes(` ${words(a).join(" ")} `));
  }

  private fits(c: Candidate): boolean {
    const f = c.files[0];
    return Boolean(f) && (this.orientation === "landscape" ? f.width >= f.height : f.height > f.width);
  }

  private async pixabay(q: string): Promise<Candidate[]> {
    const key = process.env.PIXABAY_API_KEY;
    if (!key || this.limited.has("pixabay")) return [];
    const cached = searchCache.get(`pixabay:${q}`);
    if (cached) return cached;
    const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q.slice(0, 100))}` +
      `&video_type=film&safesearch=true&per_page=20`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res?.ok) {
      if (res?.status === 429) {
        console.warn("    ! Pixabay rate limit reached");
        this.limited.add("pixabay");
      }
      return [];
    }
    type Size = { url: string; width: number; height: number };
    const { hits } = (await res.json()) as { hits?: { id: number; duration: number; tags?: string; videos: Record<string, Size> }[] };
    const found = (hits ?? []).map((h) => ({
      id: `pixabay-${h.id}`,
      duration: h.duration,
      tags: h.tags ?? "",
      files: Object.values(h.videos ?? {}).filter((s) => s?.url && s.width && s.height)
        .map((s) => ({ link: s.url, width: s.width, height: s.height })),
    }));
    searchCache.set(`pixabay:${q}`, found);
    return found;
  }

  private async pexels(q: string): Promise<Candidate[]> {
    const key = process.env.PEXELS_API_KEY;
    if (!key || this.limited.has("pexels")) return [];
    const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&orientation=${this.orientation}&size=medium&per_page=10`;
    const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res?.ok) {
      if (res?.status === 429) {
        console.warn("    ! Pexels rate limit reached");
        this.limited.add("pexels");
      }
      return [];
    }
    type File = { link: string; width: number; height: number; file_type: string };
    const { videos } = (await res.json()) as { videos?: { id: number; duration: number; url?: string; video_files: File[] }[] };
    return (videos ?? []).map((v) => ({
      id: `pexels-${v.id}`,
      duration: v.duration,
      tags: (v.url ?? "").replace(/.*\/video\//, "").replace(/[-/\d]+/g, " "),
      files: v.video_files.filter((f) => f.file_type === "video/mp4" && f.width && f.height),
    }));
  }

  /**
   * The smallest file that fills the frame without much upscaling (the renderer crops to fill),
   * to keep downloads small; otherwise the biggest one there is.
   */
  private bestFile(c: Candidate): string | null {
    const [W, H] = this.orientation === "landscape" ? [1920, 1080] : [1080, 1920];
    const need = (f: { width: number; height: number }) => Math.max(W / f.width, H / f.height) <= 1.5;
    const area = (f: { width: number; height: number }) => f.width * f.height;
    const big = c.files.filter(need).sort((a, b) => area(a) - area(b));
    const any = [...c.files].sort((a, b) => area(b) - area(a));
    return (big[0] ?? any[0])?.link ?? null;
  }

  private async download(id: string, link: string): Promise<string | null> {
    const out = join(this.cacheDir, `${id}.mp4`);
    if (existsSync(out)) return out;
    const res = await fetch(link, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (!res?.ok || !res.body) return null;
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(out));
    return out;
  }
}

/**
 * Editing material, not footage: green-screen "LIKE VIDEO" / subscribe buttons, overlays, templates. Two FarmTechi
 * Shorts (Soil Health Card, Dairy Farming, Dec 2026) showed a green "LIKE VIDEO" clip and YouTube made it the thumbnail.
 */
const ALWAYS_AVOID = ["green screen", "greenscreen", "chroma", "chromakey", "chroma key", "subscribe", "subscriber",
  "like button", "youtube", "overlay", "template", "notification", "alpha channel", "lower third", "transition", "intro", "outro"];

/** True when a clip is mostly flat chroma green (a green-screen effect whose tags did not say so). */
async function greenScreen(file: string, seconds: number): Promise<boolean> {
  for (const at of [Math.min(1, seconds / 4), seconds / 2]) {
    const px = await promisify(execFile)("ffmpeg", ["-v", "error", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1",
      "-vf", "scale=32:32", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer" })
      .then((r: { stdout: Buffer }) => r.stdout).catch(() => Buffer.alloc(0));
    // Chroma green is bright, saturated and flat; a paddy field is green too, but uneven (light, shade, texture).
    const gs: number[] = [];
    for (let i = 0; i + 2 < px.length; i += 3) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (g > 140 && g - Math.max(r, b) > 70) gs.push(g);
    }
    const mean = gs.reduce((a, b) => a + b, 0) / (gs.length || 1);
    const sd = Math.sqrt(gs.reduce((a, b) => a + (b - mean) ** 2, 0) / (gs.length || 1));
    if (px.length >= 3 && gs.length / (px.length / 3) > 0.25 && sd < 14) return true;
  }
  return false;
}

/** Search results for this run (Pixabay asks apps to cache; also saves calls when Shorts reuse keywords). */
const searchCache = new Map<string, Candidate[]>();

/** Vague words that should not, on their own, make a clip count as a match ("court building" needs "court"). */
const VAGUE = new Set(["building", "buildings", "exterior", "interior", "outside", "inside", "night", "morning", "evening",
  "day", "wide", "aerial", "scene", "background", "landscape", "people", "person", "man", "woman", "area", "place", "site",
  "early", "old", "new", "modern", "large", "small", "top", "front"]);
const STOP = new Set(["the", "and", "with", "for", "from", "into", "over", "close", "closeup", "view", "shot", "footage", "video", "of", "on", "in", "at", "a", "an"]);
const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter(Boolean);
/** Loose word match: "protesters" matches "protest", "courtroom" matches "court". */
const same = (a: string, b: string) => a.slice(0, 5) === b.slice(0, 5) || a.startsWith(b) || b.startsWith(a);

const searchWords = (query: string) => {
  const all = words(query).filter((w) => w.length > 2 && !STOP.has(w));
  const specific = all.filter((w) => !VAGUE.has(w));
  return specific.length ? specific : all;
};
const matched = (q: string[], tags: string) => {
  const t = words(tags);
  return q.filter((w) => t.some((x) => x.length > 2 && same(w, x))).length;
};

/** Share of the search words (ignoring filler words) that appear in the clip's tags, 0 to 1. */
export function relevance(query: string, tags: string): number {
  const q = searchWords(query);
  return q.length ? matched(q, tags) / q.length : 1;
}

/**
 * A clip is used only when its tags match the keyword well: every word of a 1-2 word keyword
 * ("judge gavel"), or at least 2 of 3 ("oil lamp flame"). One loose word ("pot", "flame") is not enough.
 */
export function strongMatch(query: string, tags: string): boolean {
  const q = searchWords(query);
  const need = q.length <= 2 ? q.length : Math.ceil(q.length * 0.6);
  return matched(q, tags) >= need;
}
