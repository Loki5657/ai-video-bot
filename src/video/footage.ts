import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const API = "https://api.pexels.com/videos/search";

export type Orientation = "landscape" | "portrait";

interface PexelsVideo {
  id: number;
  duration: number;
  video_files: { link: string; width: number; height: number; file_type: string }[];
}

/**
 * Picks stock clips for scenes from Pexels (free; https://www.pexels.com/api/).
 * Avoids reusing a clip within one video. Returns null when nothing fits, and the
 * renderer then uses a plain background for that scene.
 */
export class Footage {
  private used = new Set<number>();

  constructor(
    private orientation: Orientation,
    private cacheDir: string,
    private mock = false,
  ) {
    mkdirSync(cacheDir, { recursive: true });
  }

  async clipFor(keywords: string[]): Promise<string | null> {
    if (this.mock) return null;
    const key = process.env.PEXELS_API_KEY;
    if (!key) throw new Error("PEXELS_API_KEY is missing. Get a free key at https://www.pexels.com/api/");

    const queries = [...keywords, keywords.slice(0, 2).join(" ")].filter(Boolean);
    for (const q of queries) {
      const url = `${API}?query=${encodeURIComponent(q)}&orientation=${this.orientation}&size=medium&per_page=10`;
      const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (!res?.ok) {
        if (res?.status === 429) console.warn("    ! Pexels rate limit reached; using plain backgrounds");
        if (res?.status === 429) return null;
        continue;
      }
      const { videos } = (await res.json()) as { videos?: PexelsVideo[] };
      for (const v of videos ?? []) {
        if (this.used.has(v.id) || v.duration < 4) continue;
        const file = this.bestFile(v);
        if (!file) continue;
        this.used.add(v.id);
        return this.download(v.id, file);
      }
    }
    return null;
  }

  /** The smallest MP4 that is still at least HD in the needed direction (keeps downloads small). */
  private bestFile(v: PexelsVideo): string | null {
    const side = (f: { width: number; height: number }) => (this.orientation === "landscape" ? f.width : f.height);
    const mp4s = v.video_files.filter((f) => f.file_type === "video/mp4" && f.width && f.height);
    const hd = mp4s.filter((f) => side(f) >= 1080).sort((a, b) => side(a) - side(b));
    const any = mp4s.sort((a, b) => side(b) - side(a));
    return (hd[0] ?? any[0])?.link ?? null;
  }

  private async download(id: number, link: string): Promise<string | null> {
    const out = join(this.cacheDir, `${id}.mp4`);
    if (existsSync(out)) return out;
    const res = await fetch(link, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (!res?.ok || !res.body) return null;
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(out));
    return out;
  }
}
