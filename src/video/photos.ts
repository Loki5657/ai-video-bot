import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { relevance } from "./footage";

/**
 * Real photos of named places, buildings and institutions from Wikimedia Commons
 * (free licences such as CC BY-SA; each one is credited in the description).
 * No key needed. Photos of people are skipped on purpose.
 */

const API = "https://commons.wikimedia.org/w/api.php";
const UA = "ai-video-bot/1.0 (personal news video tool)";

export interface PhotoCredit {
  title: string;
  author: string;
  license: string;
  page: string;
}

// Free licences that allow reuse with credit. ("NC"/"ND" licences are not allowed on Commons anyway.)
const FREE = /^(cc0|cc by(-sa)?\b|public domain|pd\b|attribution)/i;
// Titles that usually mean a portrait of a person; we never show people found by search.
const PERSON = /\b(ips|ias|minister|mla|mp|cm|portrait|shri|smt|dr\.?|mr\.?|mrs\.?|ms\.?|sir|justice|selfie|headshot)\b/i;

const strip = (html = "") => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

export class Photos {
  private used = new Set<string>();
  readonly credits: PhotoCredit[] = [];

  constructor(
    private cacheDir: string,
    private mock = false,
  ) {
    mkdirSync(cacheDir, { recursive: true });
  }

  /** Downloads the best matching free photo for `query`, or returns null. */
  async imageFor(query: string): Promise<string | null> {
    if (this.mock || !query.trim()) return null;
    const params = new URLSearchParams({
      action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrlimit: "12",
      gsrsearch: `${query} filetype:bitmap`, prop: "imageinfo", iiprop: "url|size|mime|extmetadata",
      iiextmetadatafilter: "LicenseShortName|Artist|ImageDescription", iiurlwidth: "1920",
    });
    const res = await fetch(`${API}?${params}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res?.ok) return null;
    type Info = { url: string; thumburl?: string; width: number; height: number; mime: string; descriptionurl: string;
      extmetadata?: Record<string, { value?: string }> };
    const data = (await res.json()) as { query?: { pages?: Record<string, { title: string; index: number; imageinfo?: Info[] }> } };
    const pages = Object.values(data.query?.pages ?? {}).sort((a, b) => a.index - b.index);

    for (const p of pages) {
      const ii = p.imageinfo?.[0];
      if (!ii || this.used.has(p.title)) continue;
      const meta = ii.extmetadata ?? {};
      const license = strip(meta.LicenseShortName?.value);
      const name = p.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
      if (!/jpeg|png/.test(ii.mime) || Math.min(ii.width, ii.height) < 700) continue;
      if (!FREE.test(license) || PERSON.test(name)) continue;
      if (relevance(query, `${name} ${strip(meta.ImageDescription?.value).slice(0, 300)}`) < 0.5) continue;

      const file = join(this.cacheDir, `${name.replace(/[^\w-]+/g, "_").slice(0, 80)}.jpg`);
      if (!existsSync(file)) {
        const img = await fetch(ii.thumburl ?? ii.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
        if (!img?.ok || !img.body) continue;
        await pipeline(Readable.fromWeb(img.body as never), createWriteStream(file));
      }
      this.used.add(p.title);
      this.credits.push({ title: name, author: strip(meta.Artist?.value) || "unknown", license, page: ii.descriptionurl });
      return file;
    }
    return null;
  }
}

/** One line per photo, for descriptions and captions. */
export const creditLines = (credits: PhotoCredit[]) =>
  [...new Map(credits.map((c) => [c.page, c])).values()].map((c) => `- "${c.title}" by ${c.author}, ${c.license}, ${c.page}`);
