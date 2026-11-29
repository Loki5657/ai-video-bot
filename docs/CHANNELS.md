# Channels and the Video Studio

The bot runs several channels. Each one has its own settings file, its own memory
(so it never repeats itself) and its own YouTube, Facebook and Instagram accounts.

| Channel | File | What it makes | Its account keys start with |
|---|---|---|---|
| News | `config/channels/news.json` | Daily news explainer from 2+ news sources | (nothing: `YT_REFRESH_TOKEN`, `FB_PAGE_ID` ...) |
| Awareness | `config/channels/awareness.json` | Safety and public-interest explainers, one subject a day from its `topics` list | `AWARE_` |
| FarmTechi | `config/channels/farm.json` | Telugu explainers on farming technology, poultry, equipment and schemes, one subject a day from its `topics` list | `FARM_` |
| Kids (Little Minds Telugu English) | `config/channels/kids.json` | Original stories, rhymes and poems for ages 3-7, AI storybook pictures | `KIDS_` |

Anything not set in a channel file comes from `config/settings.json`.

## The Video Studio (on your Mac)

```
cd ~/Desktop/ai-video-bot
npm run studio
```

Your browser opens the Studio. There you can:
1. pick a channel,
2. type a topic, click a suggestion, or use **Trending now** / **Search** to find one,
3. click **Make video** (it takes about 10 minutes on GitHub),
4. in **Recent videos**, click **Download & watch**, then **Post** when you like it,
5. in **Channel settings**, change the name, the daily time and auto-posting. Saving uploads the change to GitHub.

Keep the Terminal window open while you use the Studio, and press Ctrl+C to stop it.
The daily videos run on GitHub even when your Mac is off.

## Connect a channel's own accounts (one time per channel)

1. Create the accounts:
   - **YouTube:** a new channel, either under a new Google account or as a "Brand account" channel under your current one.
   - **Facebook:** a new Page.
   - **Instagram:** a new professional (Business or Creator) account, linked to that Page
     (Instagram app > Settings > Accounts Center, or Page settings > Linked accounts).
2. In Terminal, in the ai-video-bot folder:
   ```
   npm run youtube:auth -- --channel=kids
   npm run meta:setup -- --channel=kids
   ```
   - **YouTube step:** pick the kids channel's account or channel on Google's page. You can reuse the
     same OAuth client ID and secret as the news channel, or create a new Desktop client.
   - **Meta step:** in the Graph API Explorer, tick **all** your Pages and Instagram accounts when asked
     (Facebook keeps one list per app: a new token that leaves a Page unticked takes the bot's access
     away from that Page). Then run `npm run meta:setup -- --all` once instead: every channel gets the
     same token and the Page whose ID is in its `publish.links.facebook` link.
3. In GitHub, open Actions > **Check keys** > Run workflow, and choose the channel.

The Studio shows ✓ or ✗ for each account.

## Kids pictures (free)

The kids channel draws one picture per scene with AI, so it needs one of these free accounts
(the free no-account service stopped working in November 2026):

- **Recommended: a Cloudflare account.**
  1. Sign up at https://dash.cloudflare.com/sign-up.
  2. Copy the **Account ID** from the right side of the dashboard home (or from Workers & Pages).
  3. Go to My Profile > API Tokens > Create Token, and use the **"Workers AI"** template.
  4. Save both in Terminal:
     ```
     gh secret set CF_ACCOUNT_ID
     gh secret set CF_API_TOKEN
     ```
- **Or:** a free Pollinations account (https://enter.pollinations.ai). Save its key with `gh secret set POLLINATIONS_TOKEN`.

**Style:** `styleGuide` in `config/channels/kids.json` describes the look and format every kids video follows
(set from the reference videos you liked: bright 3D-cartoon pictures, rhymes with a chorus or short adventures with a
lesson, colourful words on screen). `cast` can hold recurring characters of our own, for example
`[{"name": "Ellie", "look": "a baby elephant with big floppy ears and a red bow"}]`. If `cast` is empty, every video gets new characters.

**Background music (optional):** put free music files (.mp3) in `assets/music/kids/`, for example from the
YouTube Audio Library or Pixabay Music. Kids videos play one quietly under the voice.

**Made for kids:** kids videos are uploaded to YouTube marked as made for kids, as YouTube requires.

## Stats screen

In the Studio, click **Stats**. You see one tab per channel and, inside each, YouTube / Instagram / Facebook:
videos, views, likes, comments, shares, revenue, new followers and unfollows for the last 28 days,
a follower chart (one point per day) and a table of the videos.
The numbers are collected on GitHub every night (22:45 India time) and when you click **Refresh stats**.

**One-time permissions (per channel):**

- **YouTube:**
  1. Google Cloud > APIs & Services > Library > search **YouTube Analytics API** > **Enable**.
  2. In Terminal, run `npm run youtube:auth` (add `-- --channel=kids` for another channel).
  3. On Google's page, tick **every** box.

  Revenue appears only after the channel joins the YouTube Partner Program.
- **Instagram and Facebook:**
  1. In the Graph API Explorer, add the permissions **read_insights** and **instagram_manage_insights**
     (next to the ones you added before), then click **Generate Access Token**.
  2. Run `npm run meta:setup -- --all` (sets up every channel from that one token).

  Instagram does not share earnings through its API. Instagram may only report new followers and unfollows
  for accounts with 100+ followers. Facebook revenue appears only for monetized Pages.

## Compilations (kids)

Every long kids video is also kept in the channel's **library** (a GitHub release called `library-kids`, which
never expires). Every Sunday (and whenever you run **Actions → Make a compilation**) the newest 6 are joined into
one long video with YouTube chapters, a 2x2 thumbnail and a title. Download it in the Studio or publish it like
any other video. Long compilations are what parents play on TV, so they bring kids channels most of their watch time.
