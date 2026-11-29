import "dotenv/config";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../config";
import { run } from "../video/exec";
import { postFacebookReel, postInstagramReel } from "./meta";

// Read-only test of every key: nothing is posted, and no secret value is printed.
// Run with "npm run check" or the "Check keys" workflow.
// --upload-test=FILE also uploads FILE to Facebook and Instagram WITHOUT publishing it
// (Facebook: uploaded then deleted; Instagram: processed, never published, expires in 24 h).
const uploadTest = process.argv.find((a) => a.startsWith("--upload-test="))?.split("=")[1];

const v = () => process.env.META_GRAPH_VERSION?.trim() || "v27.0";
type Result = [name: string, ok: boolean | null, detail: string];

async function json(url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}
const errMsg = (b: Record<string, unknown>) =>
  ((b.error as { message?: string } | undefined)?.message ?? JSON.stringify(b).slice(0, 200)) as string;

async function checkEdge(): Promise<Result> {
  const voices = Object.values(loadSettings().video.voices).map((v) => v.edgeVoice).filter(Boolean) as string[];
  const dir = mkdtempSync(join(tmpdir(), "edge-"));
  try {
    for (const voice of voices) {
      const out = join(dir, `${voice}.mp3`);
      await run(process.env.EDGE_TTS_BIN || "edge-tts", ["--voice", voice, "--text", "Test.", "--write-media", out]);
      if (statSync(out).size < 1000) return ["Edge voice", false, `${voice} returned no audio`];
    }
    return ["Edge voice", true, `works (${voices.join(", ")})`];
  } catch (e) {
    const msg = (e as Error).message;
    return ["Edge voice", msg.includes("could not start") ? null : false, msg.includes("could not start") ? "edge-tts not installed here" : msg.slice(0, 200)];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function checkTts(): Promise<Result> {
  if (loadSettings().video.tts === "edge") return checkEdge();
  const key = process.env.GOOGLE_TTS_API_KEY;
  if (!key) return ["Google TTS", null, "GOOGLE_TTS_API_KEY not set"];
  const out: string[] = [];
  for (const lang of ["en-IN", "te-IN"]) {
    const r = await json(`https://texttospeech.googleapis.com/v1/voices?languageCode=${lang}`, { headers: { "x-goog-api-key": key } });
    if (r.status !== 200) return ["Google TTS", false, errMsg(r.body)];
    out.push(`${lang}: ${((r.body.voices as unknown[]) ?? []).length} voices`);
  }
  return ["Google TTS", true, out.join(", ")];
}

async function checkFootage(): Promise<Result[]> {
  const out: Result[] = [];
  const pix = process.env.PIXABAY_API_KEY;
  const pex = process.env.PEXELS_API_KEY;
  if (pix) {
    const r = await json(`https://pixabay.com/api/videos/?key=${encodeURIComponent(pix)}&q=city&per_page=3`);
    const hits = (r.body.hits as unknown[] | undefined)?.length ?? 0;
    out.push(r.status === 200 ? ["Pixabay", true, `search works (${hits} clips for "city")`] : ["Pixabay", false, `HTTP ${r.status} (check the key)`]);
  }
  if (pex) {
    const r = await json("https://api.pexels.com/videos/search?query=news&per_page=1", { headers: { Authorization: pex } });
    out.push(r.status === 200 ? ["Pexels", true, "search works"] : ["Pexels", false, `HTTP ${r.status}`]);
  }
  if (!out.length) out.push(["Footage", null, "PIXABAY_API_KEY not set"]);
  return out;
}

async function checkYoutube(): Promise<Result> {
  const { YT_CLIENT_ID: id, YT_CLIENT_SECRET: secret, YT_REFRESH_TOKEN: refresh } = process.env;
  if (!id || !secret || !refresh) return ["YouTube", null, "YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN not all set"];
  const r = await json("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: id, client_secret: secret, refresh_token: refresh }),
  });
  if (!r.body.access_token) return ["YouTube", false, `${r.body.error}: ${r.body.error_description}`];
  const scope = String(r.body.scope ?? "");
  // Which channel? Needs the read-only permission (added in the newer login); older logins only say "upload allowed".
  const me = scope.includes("youtube.readonly")
    ? await json("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: `Bearer ${r.body.access_token}` } })
    : null;
  const title = (me?.body as { items?: { snippet?: { title?: string } }[] } | undefined)?.items?.[0]?.snippet?.title;
  const where = (title ? ` to the channel "${title}"` : " (log in again to see which channel)")
    // The Client ID starts with the Google Cloud project number (public, it is in every login link): shows which project to manage.
    + `; Google Cloud project number ${id.split("-")[0]}`;
  return ["YouTube", scope.includes("youtube.upload"), scope.includes("youtube.upload") ? `login works, upload allowed${where}` : `missing upload scope (${scope})`];
}

async function checkMeta(): Promise<Result[]> {
  const token = process.env.META_ACCESS_TOKEN;
  const page = process.env.FB_PAGE_ID;
  const ig = process.env.IG_USER_ID;
  if (!token) return [["Facebook", null, "META_ACCESS_TOKEN not set"], ["Instagram", null, "META_ACCESS_TOKEN not set"]];
  const q = (path: string) => json(`https://graph.facebook.com/${v()}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`);
  const results: Result[] = [];

  const me = await q("me?fields=id,name");
  if (me.status !== 200) return [["Facebook", false, `token rejected: ${errMsg(me.body)}`], ["Instagram", false, "token rejected"]];
  if (!page) results.push(["Facebook", null, "FB_PAGE_ID not set"]);
  else if (me.body.id !== page) {
    results.push(["Facebook", false, `META_ACCESS_TOKEN is not the Page token (it belongs to "${me.body.name}", id ${me.body.id}). Use the access_token of your Page from me/accounts.`]);
  } else results.push(["Facebook", true, `Page token for "${me.body.name}"`]);

  if (!ig) results.push(["Instagram", null, "IG_USER_ID not set"]);
  else {
    const acct = await q(`${ig}?fields=username`);
    if (acct.status !== 200) results.push(["Instagram", false, errMsg(acct.body)]);
    else {
      const limit = await q(`${ig}/content_publishing_limit`); // needs instagram_content_publish
      results.push(limit.status === 200
        ? ["Instagram", true, `@${acct.body.username}, publishing allowed`]
        : ["Instagram", false, `@${acct.body.username} found, but publishing not allowed: ${errMsg(limit.body)}`]);
    }
  }
  return results;
}

async function uploadChecks(file: string, meta: Result[]): Promise<Result[]> {
  const out: Result[] = [];
  const fbOk = meta.find(([n]) => n === "Facebook")?.[1] === true;
  const igOk = meta.find(([n]) => n === "Instagram")?.[1] === true;
  if (fbOk) {
    try {
      const id = await postFacebookReel(file, "upload test (not published)", false);
      out.push(["FB upload", true, `uploaded and deleted test video ${id}, nothing published`]);
    } catch (e) {
      out.push(["FB upload", false, (e as Error).message]);
    }
  }
  if (igOk) {
    try {
      const id = await postInstagramReel(file, "upload test (not published)", false);
      out.push(["IG upload", true, `processed test container ${id}, nothing published`]);
    } catch (e) {
      out.push(["IG upload", false, (e as Error).message]);
    }
  }
  return out;
}

/** Kids pictures: Cloudflare Workers AI (free daily allowance). */
async function checkCloudflare(): Promise<Result> {
  const { CF_ACCOUNT_ID: acct, CF_API_TOKEN: tok } = process.env;
  if (!acct || !tok) return ["Kids pictures", null, "CF_ACCOUNT_ID / CF_API_TOKEN not set"];
  const r = await json(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/@cf/black-forest-labs/flux-1-schnell`, {
    method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "a cute cartoon sun", steps: 1 }),
  });
  const img = (r.body.result as { image?: string } | undefined)?.image;
  if (!img && r.status === 429 && process.env.REPLICATE_API_TOKEN) {
    return ["Kids pictures", true, "Cloudflare's free pictures are used up for today; Replicate makes them instead (about $0.003 each)"];
  }
  return img ? ["Kids pictures", true, `Cloudflare made a test picture (${Math.round((img.length * 3) / 4 / 1024)} KB)`]
    : ["Kids pictures", false, `Cloudflare HTTP ${r.status}: ${JSON.stringify(r.body.errors ?? r.body).slice(0, 200)}`];
}

/** Kids animation: is the Replicate token valid? (Reads the account only; costs nothing.) */
async function checkReplicate(): Promise<Result> {
  const tok = process.env.REPLICATE_API_TOKEN;
  if (!tok) return ["Animation", null, "REPLICATE_API_TOKEN not set (kids videos use pictures only)"];
  const r = await json("https://api.replicate.com/v1/account", { headers: { Authorization: `Bearer ${tok}` } });
  return r.status === 200 ? ["Animation", true, `Replicate account "${r.body.username}" works`]
    : ["Animation", false, `Replicate HTTP ${r.status}: ${String(r.body.detail ?? "").slice(0, 160)}`];
}

/** Is image generation available on the Gemini key (free tier or not)? */
async function checkImages(): Promise<Result[]> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return [["AI images", null, "GEMINI_API_KEY not set"]];
  const base = "https://generativelanguage.googleapis.com/v1beta";
  const headers = { "x-goog-api-key": key, "Content-Type": "application/json" };
  const list = await json(`${base}/models?pageSize=200`, { headers });
  if (list.status !== 200) return [["AI images", false, `Gemini key rejected: ${errMsg(list.body)}`]];
  const names = ((list.body.models as { name: string; supportedGenerationMethods?: string[] }[]) ?? [])
    .map((m) => m.name.replace("models/", "")).filter((n) => /image|imagen/.test(n));
  const out: Result[] = [["AI images", null, `image models on this key: ${names.join(", ") || "none"}`]];
  for (const model of names.filter((n) => /flash.*image/.test(n)).slice(0, 3)) {
    const r = await json(`${base}/models/${model}:generateContent`, {
      method: "POST", headers,
      body: JSON.stringify({ contents: [{ parts: [{ text: "A cute cartoon sun with a smile, simple children's book style." }] }] }),
    });
    const parts = ((r.body.candidates as { content?: { parts?: { inlineData?: { data?: string } }[] } }[] | undefined)?.[0]?.content?.parts) ?? [];
    const img = parts.find((p) => p.inlineData?.data)?.inlineData?.data;
    out.push([`  ${model}`.slice(0, 40), r.status === 200 && img ? true : null,
      r.status === 200 && img ? `made a test picture (${Math.round((img.length * 3) / 4 / 1024)} KB)` : `not usable: HTTP ${r.status} ${errMsg(r.body).slice(0, 160)}`]);
  }
  return out;
}

const meta = await checkMeta();
const results: Result[] = [await checkTts(), ...(await checkFootage()), await checkYoutube(), ...meta];
if (uploadTest) results.push(...(await uploadChecks(uploadTest, meta)));
// Pictures and animation are only used by kids channels.
if (loadSettings().kind === "kids") results.push(await checkCloudflare(), await checkReplicate());
console.log("\nKey check:");
for (const [name, ok, detail] of results) console.log(`  ${ok === true ? "OK  " : ok === false ? "FAIL" : "--  "} ${name.padEnd(12)} ${detail}`);
process.exit(results.some(([, ok]) => ok === false) ? 1 : 0);
