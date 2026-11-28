import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// One-time helper: "npm run meta:setup"
// Asks for your Meta App ID, App Secret and a user token from the Graph API Explorer,
// turns it into a Page token that does not expire, finds the Page and Instagram IDs,
// checks the permissions, and saves META_ACCESS_TOKEN, FB_PAGE_ID and IG_USER_ID as
// GitHub secrets. Tokens are never printed.

const V = process.env.META_GRAPH_VERSION?.trim() || "v27.0";
const NEEDED = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish"];

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Print the question on its own line (readline clears the line it prompts on),
      // then swallow everything readline echoes back so the pasted value never shows.
      console.log(`${question}(paste it and press Enter; nothing will show)`);
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    }
    rl.question(hidden ? "" : question, (answer) => {
      rl.close();
      if (hidden) console.log("  ✓ received");
      resolve(answer.trim().replace(/^"|"$/g, ""));
    });
  });
}

async function get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`https://graph.facebook.com/${V}/${path}?${new URLSearchParams(params)}`);
  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok || body.error) throw new Error((body.error as { message?: string })?.message ?? `HTTP ${res.status}`);
  return body;
}

function setSecret(name: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const gh = spawn("gh", ["secret", "set", name], { stdio: ["pipe", "inherit", "inherit"] });
    gh.on("error", (e) => reject(new Error(`gh could not start: ${e.message}`)));
    gh.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`gh secret set ${name} failed`))));
    gh.stdin.end(value);
  });
}

async function main() {
  console.log("Meta setup for ai-video-bot. Nothing you paste is shown on screen.\n");
  console.log("App ID and App Secret: developers.facebook.com > your app > App settings > Basic.");
  const appId = await ask("App ID: ");
  const appSecret = await ask("App Secret: ", true);
  console.log("\nUser token: Graph API Explorer > Generate Access Token > copy icon next to the token box.");
  const userToken = await ask("User token: ", true);
  if (!appId || !appSecret || !userToken) throw new Error("All three are needed.");

  // 1. Long-lived user token (about 60 days); Page tokens made from it do not expire.
  const exchanged = await get("oauth/access_token", {
    grant_type: "fb_exchange_token", client_id: appId, client_secret: appSecret, fb_exchange_token: userToken,
  });
  const longUser = String(exchanged.access_token ?? "");
  if (!longUser) throw new Error("Could not extend the token.");
  console.log("\n✓ Token extended");

  // 2. Permissions
  const perms = (await get("me/permissions", { access_token: longUser })).data as { permission: string; status: string }[];
  const granted = new Set(perms.filter((p) => p.status === "granted").map((p) => p.permission));
  // Posting to the Page is essential; the rest is checked by actually using it below.
  const essential = ["pages_manage_posts"];
  const missing = essential.filter((p) => !granted.has(p));
  if (missing.length) {
    throw new Error(`The token is missing: ${missing.join(", ")}. Add it in the Graph API Explorer, generate a new token, and run this again.`);
  }
  const igReady = granted.has("instagram_content_publish") && granted.has("instagram_basic");
  const extra = [...granted].filter((p) => !NEEDED.includes(p) && p !== "public_profile");
  console.log("✓ Permissions OK" + (extra.length ? ` (extra, not needed: ${extra.join(", ")})` : ""));
  if (!igReady) console.log("! instagram_content_publish / instagram_basic not granted: Instagram will be skipped.");

  // 3. Page and its Instagram account
  const pages = (await get("me/accounts", {
    access_token: longUser, fields: "id,name,access_token,instagram_business_account{id,username}",
  })).data as { id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } }[];
  if (!pages?.length) {
    throw new Error("No Facebook Pages found. Add pages_show_list in the Graph API Explorer, allow your Page in the popup, and run this again.");
  }
  let page = pages[0];
  if (pages.length > 1) {
    pages.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}`));
    const n = Number(await ask("Which Page should the bot post to? Number: "));
    page = pages[n - 1] ?? pages[0];
  }
  console.log(`✓ Page: ${page.name} (${page.id})`);
  const ig = igReady ? page.instagram_business_account : undefined;
  if (ig) console.log(`✓ Instagram: @${ig.username ?? "?"} (${ig.id})`);
  else console.log("! No Instagram professional account is linked to this Page. Facebook will work; Instagram will be skipped.");

  // 4. Save secrets
  console.log("\nSaving GitHub secrets...");
  await setSecret("META_ACCESS_TOKEN", page.access_token);
  await setSecret("FB_PAGE_ID", page.id);
  if (ig) await setSecret("IG_USER_ID", ig.id);
  console.log("\nDone. Run the \"Check keys\" workflow (or tell Claude) to test them.");
}

main().catch((e: Error) => {
  console.error("\nFAILED:", e.message);
  process.exit(1);
});
