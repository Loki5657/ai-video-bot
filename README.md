# AI Video Bot - Phase 1: news to script

This phase fetches fresh news for the day's topic, picks a story reported by 2+ sources,
extracts verified facts, and writes a long (8-10 min) and a short (under 60 s) script,
then runs a safety review. Output: `out/YYYY-MM-DD/script.json`.


## Easiest way: run it on GitHub (nothing to install on your PC)
1. Create a new repository on github.com (private is fine).
2. Click "Add file" > "Upload files" and drag in everything from this folder
   (keep the `.github` folder; if your file explorer hides it, turn on "show hidden files").
3. In the repo go to Settings > Secrets and variables > Actions > New repository secret.
   Add two secrets: `GEMINI_API_KEY` and `GEMINI_MODEL` (exact model ID from Google AI Studio).
4. Open the Actions tab > "Generate script" > "Run workflow".
5. When the run finishes, open it and download the `script-output` file at the bottom.
   Inside is `YYYY-MM-DD/script.json` (or `script.rejected.json` if the safety review failed).
6. To run it every day, uncomment the `schedule` lines in `.github/workflows/script.yml`.

Edit `config/settings.json` (language, channel name) on GitHub itself with the pencil icon.

## Run on your own PC instead (optional)
### Setup
1. Install Node.js 20 or newer.
2. In this folder run: `npm install`
3. Copy `.env.example` to `.env` and fill in:
   - `GEMINI_API_KEY` from https://aistudio.google.com
   - `GEMINI_MODEL`: copy the exact model ID of a Flash or Flash-Lite model from AI Studio
4. Edit `config/settings.json`: set `language`, `channelName`, and `topicsByWeekday`.
5. Check `config/feeds.json`. Feeds that fail are skipped with a warning; replace dead URLs.

## Run
- Test without saving: `npm run script:dry`
- Real run: `npm run script`
- Force a topic: `npm run script -- --topic=farming`
- Type check: `npm run typecheck`

Exit codes: 0 = OK, 2 = safety review failed (see `script.rejected.json`), 1 = error.

## Notes
- Each run uses about 7 Gemini calls (pick, facts, outline, 2 script chunks, short, review).
  `maxGeminiCallsPerRun` in settings stops a run from using more.
- `state/seen.json` remembers used stories so nothing repeats.
- Keep `.env` private. Never commit it.

## Push to GitHub
```
git init
git add .
git commit -m "Phase 1: news and script generation"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/ai-video-bot.git
git push -u origin main
```
