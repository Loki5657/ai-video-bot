import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Real animation for kids videos: turns a scene's AI picture into a 5-second moving clip with
 * Wan 2.2 (image-to-video) on fal.ai. Paid (about $0.15 per clip), so it only runs when FAL_KEY is set,
 * and never makes more than `max` clips in one run. The same picture is animated only once (cached),
 * so Shorts that reuse a scene cost nothing extra.
 */
const MODEL = "fal-ai/wan/v2.2-5b/image-to-video";
export const PRICE_PER_CLIP = 0.15;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Animator {
  made = 0;
  constructor(private dir: string, private max: number) {
    mkdirSync(dir, { recursive: true });
  }

  get enabled() {
    return Boolean(process.env.FAL_KEY) && this.max > 0;
  }

  /** Returns a short mp4 of `image` coming to life, or null (no key, budget used up, or the service failed). */
  async animate(image: string, motion: string): Promise<string | null> {
    if (!this.enabled) return null;
    const id = createHash("sha1").update(readFileSync(image)).update(motion).digest("hex").slice(0, 16);
    const out = join(this.dir, `${id}.mp4`);
    if (existsSync(out) && statSync(out).size > 10_000) return out;
    if (this.made >= this.max) return null;

    const headers = { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" };
    try {
      const submit = await fetch(`https://queue.fal.run/${MODEL}`, {
        method: "POST", headers, signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          image_url: `data:image/jpeg;base64,${readFileSync(image).toString("base64")}`,
          prompt: `${motion}. Smooth, lively 3D cartoon animation, characters move naturally, gentle camera, no text.`,
        }),
      });
      const job = (await submit.json()) as { status_url?: string; response_url?: string; detail?: unknown };
      if (!submit.ok || !job.status_url || !job.response_url) throw new Error(`submit HTTP ${submit.status} ${JSON.stringify(job.detail ?? job).slice(0, 160)}`);
      this.made++; // counted once accepted: it will be billed

      for (let i = 0; i < 120; i++) { // up to 10 minutes
        await sleep(5000);
        const st = (await (await fetch(job.status_url, { headers })).json()) as { status?: string };
        if (st.status === "COMPLETED") break;
        if (i === 119) throw new Error("timed out");
      }
      const result = (await (await fetch(job.response_url, { headers })).json()) as { video?: { url?: string } };
      if (!result.video?.url) throw new Error(`no video in the result ${JSON.stringify(result).slice(0, 160)}`);
      const video = await fetch(result.video.url, { signal: AbortSignal.timeout(120_000) });
      if (!video.ok) throw new Error(`download HTTP ${video.status}`);
      writeFileSync(out, Buffer.from(await video.arrayBuffer()));
      return out;
    } catch (e) {
      console.warn(`    animation failed (using the picture instead): ${(e as Error).message}`);
      return null;
    }
  }
}
