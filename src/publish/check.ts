import "dotenv/config";

// Read-only test of every key: nothing is posted, and no secret value is printed.
// Run with "npm run check" or the "Check keys" workflow.

const v = () => process.env.META_GRAPH_VERSION?.trim() || "v27.0";
type Result = [name: string, ok: boolean | null, detail: string];

async function json(url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}
const errMsg = (b: Record<string, unknown>) =>
  ((b.error as { message?: string } | undefined)?.message ?? JSON.stringify(b).slice(0, 200)) as string;

async function checkTts(): Promise<Result> {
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

async function checkPexels(): Promise<Result> {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return ["Pexels", null, "PEXELS_API_KEY not set"];
  const r = await json("https://api.pexels.com/videos/search?query=news&per_page=1", { headers: { Authorization: key } });
  return r.status === 200 ? ["Pexels", true, "search works"] : ["Pexels", false, `HTTP ${r.status}`];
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
  return ["YouTube", scope.includes("youtube.upload"), scope.includes("youtube.upload") ? "login works, upload allowed" : `missing upload scope (${scope})`];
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

const results: Result[] = [await checkTts(), await checkPexels(), await checkYoutube(), ...(await checkMeta())];
console.log("\nKey check:");
for (const [name, ok, detail] of results) console.log(`  ${ok === true ? "OK  " : ok === false ? "FAIL" : "--  "} ${name.padEnd(11)} ${detail}`);
process.exit(results.some(([, ok]) => ok === false) ? 1 : 0);
