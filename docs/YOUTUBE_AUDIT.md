# Making YouTube uploads public: the YouTube API audit

Videos the bot uploads stay **private (locked)** until Google approves the app in the "YouTube API Services
audit". Follow the 4 parts below once. Approval usually takes 1–4 weeks.

---

## Part A — Put the app "In production" (2 minutes, do this first)

In "Testing" mode Google ends the bot's YouTube login after 7 days.

1. Open https://console.cloud.google.com/auth/audience and pick your project at the top.
2. **Publishing status**: if it says **Testing**, click **Publish app** → **Confirm**.
   (For your own channels you do not need Google's verification for this step; you may see an
   "unverified app" warning when you log in. That is fine: click Advanced → Go to the app.)
3. After publishing, log in once more for each channel so the new login does not expire:
   `npm run youtube:auth -- --channel=farm` and `npm run youtube:auth -- --channel=kids`.

Also note the **Project number**: https://console.cloud.google.com/home/dashboard → "Project info".

---

## Part B — A privacy policy page (5 minutes)

Google needs a public web page. Free and easy: **Google Sites**.

1. Open https://sites.google.com → **+ Blank site**.
2. Title: `Video Studio – Privacy Policy`.
3. Paste the text below (replace the two [ ] parts).
4. **Publish** (top right) → web address e.g. `videostudio-privacy` → Publish. Copy the link.

```
Video Studio – Privacy Policy
Last updated: [today's date]

Video Studio is a private tool used only by its owner to create videos and publish them to the owner's own
YouTube channels (FarmTechi and Little Minds Telugu English), Facebook Pages and Instagram accounts.
It is not offered to the public and has no other users.

What it uses from Google / YouTube
- Upload videos, titles, descriptions, thumbnails and settings to the owner's own YouTube channels
  (YouTube Data API).
- Read the owner's own channel and video statistics (views, likes, subscribers, watch time, revenue) to show
  them in the owner's private dashboard (YouTube Data API and YouTube Analytics API).

How data is stored
- The sign-in permission (OAuth refresh token) is stored encrypted as a secret in the owner's private
  GitHub repository. It is never shared or shown to anyone.
- Statistics are stored only in that private repository for the owner's own reports.
- No data is sold, shared with third parties, or used for advertising.

Your choices
- The owner can remove the tool's access at any time at https://myaccount.google.com/permissions
  (Security settings: https://security.google.com/settings/security/permissions).

This tool uses YouTube API Services. By using it you agree to the YouTube Terms of Service
(https://www.youtube.com/t/terms). See also the Google Privacy Policy (https://policies.google.com/privacy).

Contact: [your email]
```

---

## Part C — A short screen recording (5 minutes)

Google wants to see the app working. On the Mac press **Cmd + Shift + 5** → **Record Entire Screen**.
Show, slowly (2–4 minutes in total):

1. The Video Studio in the browser: pick a channel, a draft, press ▶ Play on a finished video.
2. The YouTube login: run `npm run youtube:auth -- --channel=kids` and show Google's permission screen
   (you may stop before pasting anything secret; never show the Client secret).
3. A finished upload in YouTube Studio (the private video the bot uploaded) and the Stats screen in the Studio.

Upload the recording to YouTube as **Unlisted** and copy its link.

---

## Part D — The audit form

Open https://support.google.com/youtube/contact/yt_api_form (YouTube API Services – Audit and Quota Extension
Form). The questions may be worded a little differently; these are the answers to use.

- **Request type**: audit / compliance review for uploading public videos (no extra quota needed).
- **Organization / developer**: individual developer, [your name], India.
- **Contact email**: [your email].
- **Google Cloud project number**: [from Part A].
- **API client name**: Video Studio.
- **Who uses it**: only me (internal use). It manages my own channels; there are no other users.
- **YouTube channels**: https://www.youtube.com/@Farm_techi and https://www.youtube.com/@LittleMindsTeluguEnglish
- **APIs used**: YouTube Data API v3 (videos.insert, thumbnails.set, channels.list, videos.list),
  YouTube Analytics API (reports.query).
- **Describe your API client**:
  > Video Studio is a private tool I use to publish my own videos. It prepares educational videos (farming
  > technology explainers for my FarmTechi channel and Telugu/English learning videos for children for my
  > Little Minds channel). I review every video in a local dashboard, then the tool uploads it to my own
  > YouTube channel with its title, description, tags and thumbnail. Kids videos are marked "made for kids".
  > It also reads my own channels' statistics (views, likes, subscribers, watch time) to show them in my
  > private dashboard. No data from other users is accessed, stored or shared.
- **How is YouTube data stored / shown**: only my own statistics, stored in my private repository, shown only to me.
- **Privacy policy URL**: [link from Part B].
- **Screencast / demo**: [unlisted YouTube link from Part C].
- **Daily uploads**: about 4 videos a day (2 channels × 1 long video + 1 Short).

When Google approves, tell Claude: the bot's uploads will be public and YouTube posting becomes automatic.
