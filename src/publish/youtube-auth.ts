import "dotenv/config";
import { createServer } from "node:http";

// One-time helper: run "npm run youtube:auth" on your computer with YT_CLIENT_ID and
// YT_CLIENT_SECRET set (in .env). It opens Google's consent page and prints the
// refresh token to save as the YT_REFRESH_TOKEN GitHub secret.

const clientId = process.env.YT_CLIENT_ID;
const clientSecret = process.env.YT_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Set YT_CLIENT_ID and YT_CLIENT_SECRET in .env first (see docs/SETUP.md).");
  process.exit(1);
}

const port = 53682;
const redirect = `http://127.0.0.1:${port}/callback`;
const url =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/youtube.upload",
    access_type: "offline",
    prompt: "consent",
  });

const server = createServer(async (req, res) => {
  const code = new URL(req.url ?? "/", redirect).searchParams.get("code");
  if (!code) {
    res.end("No code in the request.");
    return;
  }
  const tok = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: "authorization_code" }),
  });
  const data = (await tok.json()) as { refresh_token?: string; error_description?: string };
  if (data.refresh_token) {
    res.end("Done. Go back to the terminal.");
    console.log("\nYour refresh token (save it as the YT_REFRESH_TOKEN secret, keep it private):\n");
    console.log(data.refresh_token + "\n");
    console.log("Next: gh secret set YT_REFRESH_TOKEN   (and paste it)");
  } else {
    res.end("Failed, see the terminal.");
    console.error("No refresh token returned:", data.error_description ?? data);
  }
  server.close();
});

server.listen(port, "127.0.0.1", () => {
  console.log("Open this link in your browser and allow access with the Google account that owns the channel:\n");
  console.log(url + "\n");
});
