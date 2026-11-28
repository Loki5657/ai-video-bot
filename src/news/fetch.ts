import Parser from "rss-parser";
import { createHash } from "node:crypto";
import type { Feeds } from "../config";
import type { NewsItem } from "../types";

const parser = new Parser({
  timeout: 15_000,
  headers: { "User-Agent": "Mozilla/5.0 (compatible; ai-video-bot/0.1)" },
});

const normalize = (s: string) =>
  s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();

export async function fetchTopicNews(topic: string, feeds: Feeds, maxAgeHours: number): Promise<NewsItem[]> {
  const cfg = feeds[topic];
  if (!cfg) throw new Error(`Topic "${topic}" is not in config/feeds.json`);

  const results = await Promise.allSettled(cfg.feeds.map((f) => parser.parseURL(f.url)));
  const cutoff = Date.now() - maxAgeHours * 3_600_000;
  const seenLinks = new Set<string>();
  const seenTitles = new Set<string>();
  const items: NewsItem[] = [];

  results.forEach((r, i) => {
    const feedName = cfg.feeds[i].name;
    if (r.status === "rejected") {
      console.warn(`  ! feed failed, skipping: ${feedName} (${(r.reason as Error).message})`);
      return;
    }
    for (const it of r.value.items) {
      if (!it.title || !it.link) continue;
      const published = new Date(it.isoDate ?? it.pubDate ?? 0);
      if (Number.isNaN(published.getTime()) || published.getTime() < cutoff) continue;

      const summary = (it.contentSnippet ?? it.content ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
      const haystack = `${it.title} ${summary}`.toLowerCase();
      if (cfg.keywords.length && !cfg.keywords.some((k) => haystack.includes(k.toLowerCase()))) continue;

      const titleKey = normalize(it.title);
      if (seenLinks.has(it.link) || seenTitles.has(titleKey)) continue;
      seenLinks.add(it.link);
      seenTitles.add(titleKey);

      items.push({
        id: createHash("sha1").update(it.link).digest("hex").slice(0, 16),
        title: it.title.trim(),
        link: it.link,
        source: feedName,
        published,
        summary,
      });
    }
  });

  return items.sort((a, b) => b.published.getTime() - a.published.getTime());
}

/**
 * News about a specific subject you ask for (e.g. "Karthigai Deepam Tamil Nadu"), from Bing News search.
 * Used for one-off videos (--query=...); the daily run uses the feeds in config/feeds.json.
 */
export async function searchNews(query: string, maxAgeHours: number): Promise<NewsItem[]> {
  const search = new Parser<Record<string, unknown>, { source?: string }>({
    timeout: 15_000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ai-video-bot/0.1)" },
    customFields: { item: [["News:Source", "source"]] },
  });
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&setlang=en-IN&cc=IN&count=50`;
  const feed = await search.parseURL(url);
  const cutoff = Date.now() - maxAgeHours * 3_600_000;
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const it of feed.items) {
    if (!it.title || !it.link) continue;
    // Bing wraps the article address: .../apiclick.aspx?...&url=<real address>
    const link = new URL(it.link).searchParams.get("url") ?? it.link;
    // MSN copies cannot be read without a browser (only a short summary comes back), so skip them.
    if (/(^|\.)msn\.com$/i.test(new URL(link).hostname)) continue;
    const published = new Date(it.isoDate ?? it.pubDate ?? 0);
    if (Number.isNaN(published.getTime()) || published.getTime() < cutoff) continue;
    const key = normalize(it.title);
    if (seen.has(link) || seen.has(key)) continue;
    seen.add(link);
    seen.add(key);
    items.push({
      id: createHash("sha1").update(link).digest("hex").slice(0, 16),
      title: it.title.trim(),
      link,
      source: (it.source ?? new URL(link).hostname).replace(/\s+on MSN$/i, "").trim(),
      published,
      summary: (it.contentSnippet ?? it.content ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
    });
  }
  return items.sort((a, b) => b.published.getTime() - a.published.getTime());
}
