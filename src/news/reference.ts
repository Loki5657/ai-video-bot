import { createHash } from "node:crypto";
import type { NewsItem } from "../types";

/**
 * Reference pages for "how-to" subjects that are rarely in the news (egg incubators, drip irrigation, mushroom
 * growing...): the best-matching English Wikipedia articles. Each article counts as its own source; the fact
 * extractor still keeps only facts that are written in them, and lists only the pages the facts came from.
 */
export async function referencePages(query: string, max = 3): Promise<NewsItem[]> {
  const api = "https://en.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query", list: "search", srsearch: query, srlimit: String(max), format: "json", srnamespace: "0",
  });
  const res = await fetch(api, { headers: { "User-Agent": "ai-video-bot/0.1" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return [];
  const body = (await res.json()) as { query?: { search?: { title: string; snippet: string; timestamp: string }[] } };
  return (body.query?.search ?? []).map((r) => {
    const link = `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`;
    return {
      id: createHash("sha1").update(link).digest("hex").slice(0, 16),
      title: r.title,
      link,
      source: `Wikipedia: ${r.title}`,
      published: new Date(r.timestamp),
      summary: r.snippet.replace(/<[^>]+>/g, ""),
    };
  });
}
