import type { ArticleText, NewsItem } from "../types";

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

/** Very simple extraction: join the text of all <p> tags. Falls back to the RSS summary. */
export async function fetchArticle(item: NewsItem): Promise<ArticleText> {
  let text = "";
  try {
    const res = await fetch(item.link, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ai-video-bot/0.1)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const html = (await res.text()).replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, "");
      const paragraphs = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
        .map((m) => decode(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
        .filter((p) => p.length > 40);
      text = paragraphs.join("\n").slice(0, 6000);
    }
  } catch {
    // ignore: we fall back to the summary below
  }
  if (text.length < 200) text = item.summary;
  return { url: item.link, source: item.source, title: item.title, text };
}
