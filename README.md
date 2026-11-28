# AI Video Bot

A video studio for several channels (news, awareness, kids), each with its own accounts,
running daily on GitHub Actions. Open the **Video Studio** on your Mac with `npm run studio`
to pick a channel and topic, make a video, watch it and post it.
**Channels, Studio and kids pictures: see [docs/CHANNELS.md](docs/CHANNELS.md).**

How a news video is made:

1. **Script** - fetches fresh news for the day's topic, picks a story reported by 2+
   different outlets (skipping anything covered in the last 14 days), extracts verified
   facts, writes a long script (8-10 min) and a short one (under 60 s), runs a safety
   review. Kids channel: writes an original story, rhyme or poem instead (never repeating) and reviews it for child safety.
2. **Video** - free Edge voice (Google TTS optional), real photos of named places (Wikimedia Commons) mixed with
   matching Pixabay stock clips (kids: AI storybook pictures), fact cards in a font and colours chosen for each topic,
   assembled with FFmpeg into:
   - `youtube-long.mp4` (1920x1080) + `youtube-thumbnail.jpg`
   - `short-English.mp4` (1080x1920) for Shorts and Reels (YouTube and Meta can translate/dub it)
3. **Publish** - uploads to YouTube (long + Shorts), Facebook Page Reels and Instagram
   Reels. By default it waits for you to review the videos first.

**Setup of keys and accounts: see [docs/SETUP.md](docs/SETUP.md).**

## Commands

| Command | What it does |
|---|---|
| `npm run studio` | Opens the Video Studio in your browser (Mac) |
| `... -- --channel=kids` | Add to any command to use another channel (default: news) |
| `npm run script` | Phase 1. Writes `out/YYYY-MM-DD/script.json` |
| `npm run script:dry` | Phase 1 without saving anything |
| `npm run script -- --topic=farming` | Force a topic |
| `npm run video` | Phase 2. Renders today's videos from `script.json` |
| `npm run video:mock -- --script=test/sample-script.json` | Render without any API (tone + plain background) |
| `npm run publish` | Phase 3. Posts the newest videos in `out/` |
| `npm run youtube:auth` | One-time YouTube login, prints the refresh token |
| `npm run typecheck` | TypeScript check |

Locally you need Node.js 20+, and for videos an FFmpeg built with libass
(Ubuntu: `sudo apt-get install ffmpeg fonts-noto-core`). Put keys in `.env`
(see `.env.example`).

## Workflows (Actions tab)

- **Generate script** - daily at 06:00 IST and on demand. Script, videos, and publishing
  if `autoPublish` is on. Videos are kept as a download for 3 days.
- **Publish videos** - run it after reviewing a day's videos.
- **Video render test** - renders `test/sample-script.json` in mock mode; free.

## Settings (`config/settings.json`)

- `language`, `channelName`, `topicsByWeekday` (0 = Sunday), `longWords`, `shortWords`
- `video.shortTranslations` - extra languages for the short (default `["Telugu"]`)
- `video.voices`, `video.fonts` - voice and caption font per language
- `publish.autoPublish` - post without review (default `false`)
- `publish.youtube` / `facebook` / `instagram` - which videos and languages go where

Feeds per topic are in `config/feeds.json`. A feed that fails is skipped with a warning.

## Model

Scripts are written by Claude Opus through the Claude Code CLI on your Claude plan
(`CLAUDE_CODE_OAUTH_TOKEN`). Each day uses about 8-10 model calls. To use Gemini instead,
set `LLM_PROVIDER: gemini` in `.github/workflows/script.yml` and the `GEMINI_API_KEY` /
`GEMINI_MODEL` secrets.

## State

`state/seen.json` (used stories and recent videos) and `state/published.json` (what was
posted where) are committed back by the workflows. Run `git pull` before changing
anything locally.
