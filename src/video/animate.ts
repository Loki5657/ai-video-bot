import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Real animation for kids videos: turns a scene's AI picture into a ~5-second moving clip with
 * Wan 2.2 image-to-video. Paid, so it only runs when a key is set, and never makes more than `max`
 * clips in one run. The same picture is animated only once (cached), so Shorts that reuse a scene
 * cost nothing extra. Providers, first one with a key wins:
 *  - Replicate (REPLICATE_API_TOKEN): wan-video/wan-2.2-i2v-fast, about $0.05 a clip at 480p, $0.11 at 720p
 *  - fal.ai (FAL_KEY): fal-ai/wan/v2.2-5b/image-to-video, about $0.15 a clip at 720p
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const animationProvider = () =>
  process.env.REPLICATE_API_TOKEN ? "Replicate" : process.env.FAL_KEY ? "fal.ai" : null;

export const pricePerClip = (resolution: string) =>
  animationProvider() === "Replicate" ? (resolution === "720p" ? 0.11 : 0.05) : 0.15;

export class Animator {
  made = 0;
  constructor(private dir: string, public max: number, private resolution = "480p") {
    mkdirSync(dir, { recursive: true });
  }

  get enabled() {
    return Boolean(animationProvider()) && this.max > 0;
  }

  /** Returns a short mp4 of `image` coming to life, or null (no key, budget used up, or the service failed). */
  async animate(image: string, motion: string, attempt = 0): Promise<string | null> {
    if (!this.enabled) return null;
    const id = createHash("sha1").update(readFileSync(image)).update(motion).update(String(attempt)).digest("hex").slice(0, 16);
    const out = join(this.dir, `${id}.mp4`);
    if (existsSync(out) && statSync(out).size > 10_000) return out;
    if (this.made >= this.max) return null;

    const prompt = `${motion}. Smooth, gentle cartoon animation. Every character keeps exactly the same face, body and colours as in the picture; characters stay separate and never merge, morph or turn into anything else; no new creatures; simple small movements; gentle camera; no text.`;
    const dataUri = `data:image/jpeg;base64,${readFileSync(image).toString("base64")}`;
    try {
      const url = animationProvider() === "Replicate" ? await this.replicate(dataUri, prompt) : await this.fal(dataUri, prompt);
      const video = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!video.ok) throw new Error(`download HTTP ${video.status}`);
      writeFileSync(out, Buffer.from(await video.arrayBuffer()));
      return out;
    } catch (e) {
      console.warn(`    animation failed (using the picture instead): ${(e as Error).message}`);
      return null;
    }
  }

  private async replicate(image: string, prompt: string): Promise<string> {
    const headers = { Authorization: `Bearer ${process.env.REPLICATE_API_TOKEN}`, "Content-Type": "application/json", Prefer: "wait=60" };
    const res = await fetch("https://api.replicate.com/v1/models/wan-video/wan-2.2-i2v-fast/predictions", {
      method: "POST", headers, signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ input: { image, prompt, resolution: this.resolution, num_frames: 81, frames_per_second: 16,
        go_fast: true, interpolate_output: true } }),
    });
    let p = (await res.json()) as { status?: string; output?: string | string[]; error?: string; detail?: string; urls?: { get?: string } };
    if (!res.ok || !p.urls?.get) throw new Error(`Replicate HTTP ${res.status} ${p.detail ?? p.error ?? ""}`.trim());
    this.made++; // accepted: it will be billed
    for (let i = 0; i < 120 && !["succeeded", "failed", "canceled"].includes(p.status ?? ""); i++) {
      await sleep(5000);
      p = (await (await fetch(p.urls!.get!, { headers: { Authorization: headers.Authorization } })).json()) as typeof p;
    }
    if (p.status !== "succeeded") throw new Error(`Replicate ${p.status ?? "timed out"} ${p.error ?? ""}`.trim());
    const url = Array.isArray(p.output) ? p.output[p.output.length - 1] : p.output;
    if (!url) throw new Error("Replicate returned no video");
    return url;
  }

  private async fal(image: string, prompt: string): Promise<string> {
    const headers = { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" };
    const submit = await fetch("https://queue.fal.run/fal-ai/wan/v2.2-5b/image-to-video", {
      method: "POST", headers, signal: AbortSignal.timeout(60_000), body: JSON.stringify({ image_url: image, prompt }),
    });
    const job = (await submit.json()) as { status_url?: string; response_url?: string; detail?: unknown };
    if (!submit.ok || !job.status_url || !job.response_url) throw new Error(`fal.ai HTTP ${submit.status} ${JSON.stringify(job.detail ?? job).slice(0, 160)}`);
    this.made++;
    for (let i = 0; ; i++) {
      await sleep(5000);
      const st = (await (await fetch(job.status_url, { headers })).json()) as { status?: string };
      if (st.status === "COMPLETED") break;
      if (i >= 120) throw new Error("fal.ai timed out");
    }
    const result = (await (await fetch(job.response_url, { headers })).json()) as { video?: { url?: string } };
    if (!result.video?.url) throw new Error("fal.ai returned no video");
    return result.video.url;
  }
}
