# Posting schedule (fixed every week)

Each video is made about 40 minutes before its posting time. Times are India time (IST).

| Channel / video | Mon–Fri | Sat | Sun | Why |
|---|---|---|---|---|
| **FarmTechi**: 1 long video + 1 Short | ~6:30 AM | ~6:30 AM | ~7:30 AM | Farmers watch early morning, before the fields. Sunday starts slower. |
| **Little Minds song** (English, ABC and learning): 1 long video + 1 Short | ~8:00 AM | ~9:30 AM | ~9:30 AM | Parents play videos at weekday breakfast. Weekend mornings start later. |
| **Little Minds rhyme** (Telugu): 1 long video + 1 Short | ~7:00 PM | ~6:00 PM | ~6:00 PM | Family evening time. Evening is the India peak for Shorts and Reels. |
| Song compilation | — | — | 11:00 AM | Long watch-time video, once a week |
| Story | paused | paused | paused | Still-picture stories are not allowed (see EXPERIMENTS.md) |

Every Short is also posted as a Facebook Reel and an Instagram Reel.

**Rules behind the times:**
- **YouTube's upload limit:** both channels share one Google project, about 6 uploads a day. The limit resets at **1:30 PM IST**. A slot stays on the same side of 1:30 PM every day: morning slots always before it, evening slots always after. That way each quota day gets each video only once. The only 7-upload quota day runs from Saturday evening to Sunday (because of the compilation), so Saturday's rhyme Short goes to Facebook and Instagram only (`shortsSkipDays`).
- **Where the times live:** the times are cron lines in `config/channels/*.json` (`schedules`) and in `.github/workflows/script.yml` (between BEGIN and END), and both must match. The Mac's backup timer reads the same config.
- **Sources** (Dec 2026): kids content does best at breakfast and in the early evening, and on weekend mornings (AIR Media-Tech, FluxNote). India Shorts and Reels peak at 7–9 AM and 7–9 PM (FluxNote). Farmers use YouTube in the early morning and the evening (ICAR study).
- **Check again with real data** once the YouTube Analytics API is on ("when your viewers are on YouTube" in Studio). Fine-tune the times then.
