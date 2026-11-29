import type { Platform } from "./links";

/**
 * Amazon India affiliate links for the products a video talks about (the script writer lists 2-3 search terms).
 * Search-result links carry the channel's Associates tag, so any purchase made after the click earns a commission.
 * Only where links can be clicked: the long YouTube video and Facebook (not YouTube Shorts or Instagram captions).
 * Nothing is added until publish.affiliate.amazonTag is set in config/channels/<id>.json.
 */
export function shopBlock(products: string[] = [], tag = ""): string {
  const list = [...new Set(products.map((p) => p.trim()).filter(Boolean))].slice(0, 3);
  if (!tag.trim() || !list.length) return "";
  const url = (q: string) => `https://www.amazon.in/s?${new URLSearchParams({ k: q, tag: tag.trim() })}`;
  return `🛒 Products from this video (Amazon India):\n${list.map((p) => `• ${p}: ${url(p)}`).join("\n")}\n`
    + "(As an Amazon Associate I earn from qualifying purchases, at no extra cost to you.)";
}

/** Puts the product links right under the "Like · Share · Subscribe" line (or the first paragraph). */
export function withProducts(text: string, platform: Platform | "youtube-short", products: string[] | undefined, tag: string | undefined): string {
  if (platform === "instagram" || platform === "youtube-short") return text;
  const block = shopBlock(products, tag);
  if (!block) return text;
  const parts = text.split("\n\n");
  const at = parts.findIndex((p) => p.includes("Subscribe"));
  parts.splice((at >= 0 ? at : 0) + 1, 0, block);
  return parts.join("\n\n");
}
