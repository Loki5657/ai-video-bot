/** Where a text is posted. */
export type Platform = "youtube" | "facebook" | "instagram";
export type Links = Partial<Record<Platform, string>>;

/**
 * Adds the channel's links to a description or caption, right under the "Like · Share · Subscribe" line (or the
 * first paragraph): every platform links to the others, and a Facebook/Instagram Reel first points to the full
 * video on YouTube.
 */
export function withLinks(text: string, platform: Platform, links: Links): string {
  const lines: string[] = [];
  if (platform !== "youtube" && links.youtube) lines.push(`▶️ Watch the full video on YouTube: ${links.youtube}`);
  if (platform !== "facebook" && links.facebook) lines.push(`📘 Facebook: ${links.facebook}`);
  if (platform !== "instagram" && links.instagram) lines.push(`📸 Instagram: ${links.instagram}`);
  if (!lines.length) return text;
  const parts = text.split("\n\n");
  const at = parts.findIndex((p) => p.includes("Subscribe"));
  parts.splice((at >= 0 ? at : 0) + 1, 0, lines.join("\n"));
  return parts.join("\n\n");
}
