import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * AI pictures for storybook (kids) videos. Free sources, best first:
 *  1. Cloudflare Workers AI, FLUX.1 schnell (free daily allowance): needs CF_ACCOUNT_ID + CF_API_TOKEN.
 *  2. Pollinations.ai with POLLINATIONS_TOKEN (free account, no logo).
 *  (Pollinations without an account stopped working in Nov 2026: it answers "payment required".)
 */
export const aiImageSource = () =>
  process.env.CF_ACCOUNT_ID && process.env.CF_API_TOKEN ? "Cloudflare Workers AI (FLUX.1 schnell)" : "Pollinations.ai";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AiImages {
  private lastCall = 0;
  count = 0;

  constructor(private cacheDir: string, private mock = false) {
    mkdirSync(cacheDir, { recursive: true });
  }

  /** Draws `prompt` and returns the image file, or null if every try failed. Same prompt+seed = same file (cached). */
  async draw(prompt: string, seed: number, width: number, height: number): Promise<string | null> {
    if (this.mock) return null;
    const name = createHash("sha1").update(`${prompt}|${seed}|${width}x${height}`).digest("hex").slice(0, 16);
    const file = join(this.cacheDir, `${name}.jpg`);
    if (existsSync(file) && statSync(file).size > 5000) return file;

    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const bytes = process.env.CF_ACCOUNT_ID && process.env.CF_API_TOKEN
          ? await this.cloudflare(prompt, seed) : await this.pollinations(prompt, seed, width, height);
        if (bytes && bytes.length > 5000) {
          writeFileSync(file, bytes);
          this.count++;
          return file;
        }
      } catch (e) {
        console.warn(`    picture try ${attempt} failed: ${(e as Error).message.slice(0, 120)}`);
        if ((e as { fatal?: boolean }).fatal) return null; // this request cannot work; no use retrying
      }
      await sleep(attempt * 8000);
    }
    return null;
  }

  private async cloudflare(prompt: string, seed: number): Promise<Buffer> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      // This model takes only prompt and steps (no seed); the fixed art style and character looks keep pictures consistent.
      body: JSON.stringify({ prompt: prompt.slice(0, 2000), steps: 6 }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => ({}))) as { result?: { image?: string }; errors?: { message?: string }[] };
    if (!res.ok || !body.result?.image) {
      const err = new Error(`Cloudflare HTTP ${res.status} ${body.errors?.[0]?.message ?? ""}`) as Error & { fatal?: boolean };
      err.fatal = res.status === 400 || res.status === 401 || res.status === 403; // wrong request or key: retrying will not help
      throw err;
    }
    return Buffer.from(body.result.image, "base64");
  }

  private async pollinations(prompt: string, seed: number, width: number, height: number): Promise<Buffer> {
    const token = process.env.POLLINATIONS_TOKEN;
    // Without an account Pollinations allows about one picture every 15 seconds.
    const wait = this.lastCall + (token ? 1000 : 16_000) - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastCall = Date.now();
    const params = new URLSearchParams({ width: String(width), height: String(height), seed: String(seed), model: "flux",
      nologo: "true", private: "true", enhance: "false" });
    const res = await fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 1500))}?${params}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) throw new Error(`Pollinations HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

/** The full picture prompt for a scene: art style + the scene + the fixed look of each character in it. */
export function picturePrompt(picture: string, artStyle: string, characters: { name: string; name_en?: string | null; look: string }[]): string {
  const en = (c: { name: string; name_en?: string | null }) => c.name_en || c.name;
  const named = characters.filter((c) => picture.toLowerCase().includes(en(c).toLowerCase().split(" ")[0]));
  // "the four friends" names nobody: then everyone is in the picture (otherwise the model invents strangers).
  const inScene = named.length ? named : characters;
  const looks = inScene.map((c) => `${en(c)}: ${c.look}`).join(". ");
  const only = inScene.length ? ` Only these ${inScene.length} characters, each drawn exactly once, no humans or extra animals.` : "";
  return `${artStyle}. ${picture}${looks ? `. Characters: ${looks}.${only}` : ""} Children's picture book illustration, gentle and friendly, `
    + `full scene, no text, no letters, no words, no watermark.`;
}

/** A stable number from text (same video -> same seed -> consistent drawing style). */
export const seedFrom = (text: string) => parseInt(createHash("sha1").update(text).digest("hex").slice(0, 8), 16) % 1_000_000;
