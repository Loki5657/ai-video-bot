import "dotenv/config";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { loadSettings, secretName } from "../config";
import { ask, setSecret } from "./cli";

// One-time helper: "npm run youtube:auth"
// Asks for the OAuth client ID and secret (Google Cloud > Google Auth Platform > Clients,
// type "Desktop app"), opens Google's sign-in page, and saves YT_CLIENT_ID,
// YT_CLIENT_SECRET and YT_REFRESH_TOKEN as GitHub secrets. Secrets are never printed.

const port = 53682;
const redirect = `http://127.0.0.1:${port}/callback`;

async function main() {
  const s = loadSettings();
  console.log(`YouTube setup for the "${s.channel}" channel (${s.channelName}). Nothing secret is shown on screen.`);
  console.log("Other channel: npm run youtube:auth -- --channel=kids\n");
  console.log("Client ID and Client secret: Google Cloud > Google Auth Platform > Clients > your Desktop client.");
  const clientId = process.env.YT_CLIENT_ID || (await ask("Client ID: "));
  const clientSecret = process.env.YT_CLIENT_SECRET || (await ask("Client secret: ", true));
  if (!clientId || !clientSecret) throw new Error("Both are needed.");

  const state = randomBytes(16).toString("hex");
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    // Upload videos, plus read-only access for the Stats screen (views, likes, shares, subscribers, revenue).
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
      "https://www.googleapis.com/auth/yt-analytics-monetary.readonly",
    ].join(" "),
    include_granted_scopes: "true",
    access_type: "offline",
    prompt: "consent",
    state,
  });

  let access = "";
  const refresh = await new Promise<string>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const q = new URL(req.url ?? "/", redirect).searchParams;
      if (!q.get("code") && !q.get("error")) return res.end(); // e.g. favicon
      server.close();
      if (q.get("state") !== state) {
        res.end("Something went wrong (state mismatch). Run it again.");
        return reject(new Error("state mismatch"));
      }
      if (q.get("error")) {
        res.end("Access was not allowed. Go back to the terminal.");
        return reject(new Error(`Google said: ${q.get("error")}`));
      }
      const tok = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code: q.get("code") ?? "", client_id: clientId, client_secret: clientSecret,
          redirect_uri: redirect, grant_type: "authorization_code" }),
      });
      const data = (await tok.json()) as { refresh_token?: string; access_token?: string; scope?: string; error?: string; error_description?: string };
      access = data.access_token ?? "";
      if (!data.refresh_token) {
        res.end("Failed. Go back to the terminal.");
        return reject(new Error(`No refresh token: ${data.error_description ?? data.error ?? "unknown"}`));
      }
      if (!data.scope?.includes("yt-analytics.readonly")) {
        console.log("! Statistics access was not allowed (a checkbox was left empty). Uploads work; the Stats screen will be limited.");
      }
      if (!data.scope?.includes("youtube.upload")) {
        res.end("Upload permission was not ticked. Go back to the terminal.");
        return reject(new Error("The YouTube upload permission was not allowed. Run again and tick it."));
      }
      res.end("Done! You can close this tab and go back to the terminal.");
      resolve(data.refresh_token);
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(`\nOpening Google in your browser. Sign in with the account that owns the YouTube channel for "${s.channel}",`);
      console.log("pick the channel if asked, and allow access. If the browser does not open, use this link:\n");
      console.log(url + "\n");
      spawn("open", [url], { stdio: "ignore" }).on("error", () => {});
    });
  });

  console.log("✓ YouTube access allowed");
  // Show which channel was picked, so a wrong account is caught now (needs the read-only permission).
  const me = (await (await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
    { headers: { Authorization: `Bearer ${access}` } })).json().catch(() => ({}))) as { items?: { snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }[] };
  const ch = me.items?.[0];
  console.log(ch ? `  Connected to YouTube channel: ${ch.snippet?.title} (${ch.snippet?.customUrl ?? "no handle"}, ${ch.statistics?.subscriberCount ?? "?"} subscribers)`
    : "  (Could not read the channel name; uploads still work.)");
  console.log("\nSaving GitHub secrets...");
  await setSecret(secretName("YT_CLIENT_ID"), clientId);
  await setSecret(secretName("YT_CLIENT_SECRET"), clientSecret);
  await setSecret(secretName("YT_REFRESH_TOKEN"), refresh);
  console.log("\nDone. Tell Claude, or run the \"Check keys\" workflow to test.");
}

main().catch((e: Error) => {
  console.error("\nFAILED:", e.message);
  process.exit(1);
});
