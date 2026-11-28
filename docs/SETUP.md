# Setup: keys and accounts

The bot runs on GitHub Actions. Every key below is saved as a **GitHub secret**: in this
folder run `gh secret set NAME` and paste the value when asked. Keep the values private;
never paste them into chats, issues or commits.

Each part works on its own. Until a key is set, that step is skipped with a notice and
the rest still runs. To test the keys you've saved: **Actions > Check keys > Run workflow**
(read-only, prints no secret values).

| Secret | Needed for | Cost |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | Writing scripts (done) | Your Claude plan |
| `GOOGLE_TTS_API_KEY` | Only if you switch the voice to Google (optional) | Free tier, needs billing |
| `PIXABAY_API_KEY` | Stock footage | Free |
| `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN` | Uploading to YouTube | Free |
| `META_ACCESS_TOKEN`, `FB_PAGE_ID`, `IG_USER_ID` | Posting Reels to Facebook and Instagram | Free |

---

## 1. Voiceover (no key needed)

By default the bot uses Microsoft Edge's free read-aloud voices through the `edge-tts`
tool (installed automatically on GitHub). No account or key is needed. Voices are set in
`config/settings.json` under `video.voices` (`edgeVoice`):

| Language | Male | Female |
|---|---|---|
| English (India) | `en-IN-PrabhatNeural` | `en-IN-NeerjaNeural` |
| Telugu | `te-IN-MohanNeural` | `te-IN-ShrutiNeural` |

`speakingRate` 1.1 is 10% faster, 0.9 is 10% slower.

This is not an official API: Microsoft can change or block it. If voices stop working,
switch to Google: set `"tts": "google"` in `config/settings.json` and add a key:

1. https://console.cloud.google.com > a project with an **active** billing account
   (in India the free trial asks for a prepayment, added to your balance).
2. Enable **Cloud Text-to-Speech API**: APIs & Services > Library.
3. APIs & Services > Credentials > **Create credentials > API key** > Restrict key to
   **Cloud Text-to-Speech API** > Save.
4. `gh secret set GOOGLE_TTS_API_KEY` and paste the key.

## 2. Pixabay (stock footage)

1. Create a free account at https://pixabay.com/accounts/register/ (confirm the email).
2. While logged in, open https://pixabay.com/api/docs/ and scroll to **Parameters**:
   next to `key` (required) it shows **your API key** in green.
3. `gh secret set PIXABAY_API_KEY` and paste it.

Pexels stopped giving out new API keys in 2026. If you already have a Pexels key, you
can also add it with `gh secret set PEXELS_API_KEY`; the bot then searches both.

## 3. YouTube

Uses the same Google Cloud project as step 1.

1. Enable **YouTube Data API v3**:
   https://console.cloud.google.com/apis/library/youtube.googleapis.com (no billing needed).
2. **Google Auth Platform** (https://console.cloud.google.com/auth/overview) > **Get started**:
   app name `ai-video-bot`, your email, Audience **External**, contact email, agree, Create.
3. **Audience > Publish app** so the status is **In production**. This matters: while the
   app is in "Testing", Google's login expires after 7 days and uploads stop. You don't need
   Google's verification for your own channel; you'll see an "unverified app" warning once,
   click **Advanced > Go to ai-video-bot (unsafe)**.
4. **Clients > Create client > Desktop app** > Create. Keep the window with the
   client ID and client secret open.
5. In this folder run `npm run youtube:auth`. Paste the client ID and secret, sign in with
   the account that owns your channel in the browser that opens, choose the channel, tick
   the upload permission and allow. It saves `YT_CLIENT_ID`, `YT_CLIENT_SECRET` and
   `YT_REFRESH_TOKEN` as GitHub secrets. Nothing secret is shown.
6. Test: **Actions > Check keys > Run workflow**.
7. Verify your channel at https://www.youtube.com/verify (phone number). This allows
   custom thumbnails and videos over 15 minutes.

**Important:** YouTube locks videos uploaded through the API as **private** until your
Google Cloud project passes YouTube's API audit. Apply with the "YouTube API Services -
Audit and Quota Extension Form" (search for it in the YouTube API docs). Until it's
approved, either make the videos public in YouTube Studio if it lets you, or upload the
downloaded files by hand.

## 4. Facebook Page and Instagram (Reels)  ✅ done

You need a **Facebook Page** and an **Instagram Professional account** (Creator or
Business) **linked to that Page**.

1. **Instagram professional:** Instagram app > ☰ > Account type and tools >
   Switch to professional account.
2. **Link it to the Page:** on facebook.com switch into the Page (profile picture >
   the Page), then Settings > Linked accounts > Instagram > Connect, and click **Add**
   on the "business portfolio" screen.
3. **Meta app:** https://developers.facebook.com/apps/ > Create App (type Business). It can
   stay in Development mode because it only posts to your own Page and account.
   Under **Use cases > Customize**, make sure these are added (click **+ Add**):
   `pages_manage_posts` (in "Manage everything on your Page") and
   `instagram_content_publish` (in "Manage messaging & content on Instagram",
   API setup with Facebook login).
4. **Token:** https://developers.facebook.com/tools/explorer/ > choose the app > add exactly
   `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`,
   `business_management`, `instagram_basic`, `instagram_content_publish` >
   **Generate Access Token** > **Edit settings** > tick your Page and Instagram account >
   copy the token with the copy icon. (Meta hides tokens in query results, so use the
   copy icon, not `me/accounts`.)
5. **Save:** run `npm run meta:setup` and paste the App ID, App Secret (App settings >
   Basic) and the token. It makes a Page token that does not expire, finds the Page and
   Instagram IDs, checks permissions, and saves `META_ACCESS_TOKEN`, `FB_PAGE_ID` and
   `IG_USER_ID`. Nothing you paste is shown.
6. **Test:** Actions > **Check keys** > Run workflow. Tick "upload test" to also upload a
   5-second clip to both without publishing it.

If Meta changes the API version, set a repository variable or secret
`META_GRAPH_VERSION` (default `v27.0`) and pass it in the workflows.

---

## Daily routine

1. Every day at 06:00 IST, **Generate script** runs: picks a story, writes the scripts,
   and renders the videos (about 15-25 minutes in total).
2. Open the run in the **Actions** tab and download **videos** (kept for 3 days). Inside:
   `youtube-long.mp4`, `youtube-thumbnail.jpg`, `short-English.mp4`,
   `short-Telugu.mp4`, and `.txt` files with titles and captions.
3. Watch them. If they're fine, go to **Actions > Publish videos > Run workflow**.
   It posts to every platform whose keys are set and never posts the same video twice.

To skip the review and post automatically, set `"autoPublish": true` in
`config/settings.json` under `publish`. To choose platforms and languages, edit
`publish.youtube`, `publish.facebook` and `publish.instagram` there.
