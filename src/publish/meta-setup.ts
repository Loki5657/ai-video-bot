import { channelId, listChannels, loadSettings, secretName } from "../config";
import { ask, setSecret } from "./cli";

// One-time helper: "npm run meta:setup"
// Asks for your Meta App ID, App Secret and a user token from the Graph API Explorer,
// turns it into a Page token that does not expire, finds the Page and Instagram IDs,
// checks the permissions, and saves META_ACCESS_TOKEN, FB_PAGE_ID and IG_USER_ID as
// GitHub secrets. Tokens are never printed.
// "npm run meta:setup -- --all" sets up every channel from one token (recommended).

const V = process.env.META_GRAPH_VERSION?.trim() || "v27.0";
const NEEDED = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish",
  "read_insights", "instagram_manage_insights"]; // the last two: read-only stats for the Studio's Stats screen

async function get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`https://graph.facebook.com/${V}/${path}?${new URLSearchParams(params)}`);
  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok || body.error) throw new Error((body.error as { message?: string })?.message ?? `HTTP ${res.status}`);
  return body;
}

async function main() {
  // --all: one token for every channel. Facebook keeps ONE list of allowed Pages per app, so a new token
  // that leaves a Page unticked takes the bot's access away from that Page. Setting up all channels
  // from the same token keeps them all working.
  const all = process.argv.includes("--all");
  const channels = all ? listChannels() : [channelId()];
  console.log(all ? `Meta setup for all channels: ${channels.join(", ")}.` : `Meta setup for the "${channels[0]}" channel (${loadSettings(channels[0]).channelName}).`);
  console.log("Nothing you paste is shown on screen.\n");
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
  const noStats = ["read_insights", "instagram_manage_insights"].filter((p) => !granted.has(p));
  if (noStats.length) console.log(`! Not granted: ${noStats.join(", ")}. Posting works, but the Stats screen will miss followers/shares. Add them in the Graph API Explorer to see them.`);

  // 3. Pages the token can use
  type Page = { id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } };
  const pages = (await get("me/accounts", {
    access_token: longUser, fields: "id,name,access_token,instagram_business_account{id,username}",
  })).data as Page[];
  if (!pages?.length) {
    throw new Error("No Facebook Pages found. Add pages_show_list in the Graph API Explorer, allow your Page in the popup, and run this again.");
  }
  console.log(`✓ The token can use ${pages.length} Page${pages.length === 1 ? "" : "s"}: ${pages.map((p) => p.name).join(", ")}`);
  if (all && pages.length === 1) {
    console.log("! Only one Page was ticked. Every Page you leave unticked loses the bot's access, so tick ALL of them next time.");
  }

  // 4. Each channel gets the Page whose ID is in its Facebook link (config/channels/<id>.json > publish.links.facebook).
  const pageIdIn = (link = "") => pages.find((p) => link.includes(p.id));
  for (const ch of channels) {
    const cs = loadSettings(ch);
    const link = cs.publish.links.facebook;
    console.log(`\n— "${ch}" channel (${cs.channelName})`);
    let page = pageIdIn(link);
    if (page) console.log(`✓ Page: ${page.name} (matches this channel's Facebook link)`);
    else {
      if (link && !all) console.log(`! None of these Pages matches this channel's Facebook link (${link}).`);
      if (all && !link) { console.log("  skipped (no Facebook link in its settings)"); continue; }
      pages.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}`));
      const n = Number(await ask(`Which Page should the "${ch}" channel post to? Number${all ? " (Enter = skip)" : ""}: `));
      if (!n && all) { console.log("  skipped"); continue; }
      page = pages[n - 1] ?? pages[0];
      console.log(`✓ Page: ${page.name} (${page.id})`);
    }
    const ig = igReady ? page.instagram_business_account : undefined;
    if (ig) console.log(`✓ Instagram: @${ig.username ?? "?"} (${ig.id})`);
    else console.log("! No Instagram professional account is linked to this Page. Facebook will work; Instagram will be skipped.");

    await setSecret(secretName("META_ACCESS_TOKEN", cs), page.access_token);
    await setSecret(secretName("FB_PAGE_ID", cs), page.id);
    if (ig) await setSecret(secretName("IG_USER_ID", cs), ig.id);
  }
  if (!all && listChannels().length > 1) {
    console.log("\nTip: if you made a NEW token, run  npm run meta:setup -- --all  so your other channels get it too.");
  }
  console.log("\nDone. Run the \"Check keys\" workflow (or tell Claude) to test them.");
}

main().catch((e: Error) => {
  console.error("\nFAILED:", e.message);
  process.exit(1);
});
