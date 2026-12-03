import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * AI pictures for storybook (kids) videos. Free sources, best first:
 *  1. Cloudflare Workers AI, FLUX.1 schnell (free daily allowance): needs CF_ACCOUNT_ID + CF_API_TOKEN.
 *  2. Pollinations.ai with POLLINATIONS_TOKEN (free account, no logo).
 *  3. Replicate FLUX schnell (REPLICATE_API_TOKEN, paid, about $0.003 a picture): used when Cloudflare's free
 *     daily allowance is used up (HTTP 429) or no free source is set.
 *  (Pollinations without an account stopped working in Nov 2026: it answers "payment required".)
 */
export const aiImageSource = () =>
  process.env.CF_ACCOUNT_ID && process.env.CF_API_TOKEN ? "Cloudflare Workers AI (FLUX.1 schnell)" : "Pollinations.ai";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AiImages {
  private lastCall = 0;
  count = 0;
  paid = 0; // pictures made on Replicate
  private cfUsedUp = false;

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
        // Cloudflare's free model draws squares only: tall (Short) pictures come from the others (Replicate: 9:16).
        const cf = Boolean(process.env.CF_ACCOUNT_ID && process.env.CF_API_TOKEN) && !this.cfUsedUp && width >= height;
        const bytes = cf ? await this.cloudflare(prompt, seed)
          : process.env.POLLINATIONS_TOKEN ? await this.pollinations(prompt, seed, width, height)
          : process.env.REPLICATE_API_TOKEN ? await this.replicate(prompt, width, height)
          : await this.pollinations(prompt, seed, width, height);
        if (bytes && bytes.length > 5000) {
          writeFileSync(file, bytes);
          this.count++;
          return file;
        }
      } catch (e) {
        if ((e as { usedUp?: boolean }).usedUp && process.env.REPLICATE_API_TOKEN) {
          if (!this.cfUsedUp) console.warn("    Cloudflare free pictures used up for today: using Replicate (about $0.003 a picture)");
          this.cfUsedUp = true;
          attempt--; // switching source is not a failed try
          continue;
        }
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
      (err as { usedUp?: boolean }).usedUp = res.status === 429; // free daily allowance used up
      throw err;
    }
    return Buffer.from(body.result.image, "base64");
  }

  private async replicate(prompt: string, width: number, height: number): Promise<Buffer> {
    const auth = `Bearer ${process.env.REPLICATE_API_TOKEN}`;
    const res = await fetch("https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions", {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json", Prefer: "wait=60" },
      body: JSON.stringify({ input: { prompt: prompt.slice(0, 2000), aspect_ratio: width >= height ? "16:9" : "9:16",
        output_format: "jpg", output_quality: 90, num_outputs: 1, go_fast: true, megapixels: "1" } }),
      signal: AbortSignal.timeout(90_000),
    });
    let p = (await res.json().catch(() => ({}))) as { status?: string; output?: string[]; error?: string; detail?: string; urls?: { get?: string } };
    if (!res.ok || !p.urls?.get) {
      const err = new Error(`Replicate pictures HTTP ${res.status} ${p.detail ?? p.error ?? ""}`) as Error & { fatal?: boolean };
      err.fatal = res.status === 401 || res.status === 402 || res.status === 422;
      throw err;
    }
    for (let i = 0; i < 40 && !["succeeded", "failed", "canceled"].includes(p.status ?? ""); i++) {
      await sleep(3000);
      p = (await (await fetch(p.urls!.get!, { headers: { Authorization: auth } })).json()) as typeof p;
    }
    const url = p.output?.[0];
    if (p.status !== "succeeded" || !url) throw new Error(`Replicate pictures ${p.status ?? "timed out"} ${p.error ?? ""}`);
    const img = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!img.ok) throw new Error(`Replicate picture download HTTP ${img.status}`);
    this.paid++;
    return Buffer.from(await img.arrayBuffer());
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
