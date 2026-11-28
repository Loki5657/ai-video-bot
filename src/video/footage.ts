import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export type Orientation = "landscape" | "portrait";

/** One downloadable stock clip, whatever site it came from. */
interface Candidate {
  id: string;
  duration: number;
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
  ) {
    mkdirSync(cacheDir, { recursive: true });
  }

  async clipFor(keywords: string[]): Promise<string | null> {
    if (this.mock) return null;
    if (!footageSource()) throw new Error("No footage key: set PIXABAY_API_KEY (free at https://pixabay.com/api/docs/)");

    const queries = [...keywords, keywords.slice(0, 2).join(" ")].filter(Boolean);
    for (const q of queries) {
      const found = [...(await this.pixabay(q)), ...(await this.pexels(q))];
      // Prefer clips already in the right shape; others get cropped.
      found.sort((a, b) => Number(this.fits(b)) - Number(this.fits(a)));
      for (const c of found) {
        if (this.used.has(c.id) || c.duration < 4) continue;
        const link = this.bestFile(c);
        if (!link) continue;
        this.used.add(c.id);
        const file = await this.download(c.id, link);
        if (file) return file;
      }
    }
    return null;
  }

  private fits(c: Candidate): boolean {
    const f = c.files[0];
    return Boolean(f) && (this.orientation === "landscape" ? f.width >= f.height : f.height > f.width);
  }

  private async pixabay(q: string): Promise<Candidate[]> {
    const key = process.env.PIXABAY_API_KEY;
    if (!key || this.limited.has("pixabay")) return [];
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
    const { hits } = (await res.json()) as { hits?: { id: number; duration: number; videos: Record<string, Size> }[] };
    return (hits ?? []).map((h) => ({
      id: `pixabay-${h.id}`,
      duration: h.duration,
      files: Object.values(h.videos ?? {}).filter((s) => s?.url && s.width && s.height)
        .map((s) => ({ link: s.url, width: s.width, height: s.height })),
    }));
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
    const { videos } = (await res.json()) as { videos?: { id: number; duration: number; video_files: File[] }[] };
    return (videos ?? []).map((v) => ({
      id: `pexels-${v.id}`,
      duration: v.duration,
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
