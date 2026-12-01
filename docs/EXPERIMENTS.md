# Experiments

## 1. Little Minds: ABC-style songs + watch hours (Dec 2–8, 2026; decide on Dec 9)

**Why:** 99.9% of the channel's views (4.21M) come from one Short, "ABC Song for Kids" (Sept 2025). It is 25 s long, vertical, and sings the whole A–Z. Big colourful letters pop in exactly when they're sung, on a plain blue sky, with no characters and no story. Bot videos so far get about 50 views (songs) and about 10 views (Telugu stories). Monetization needs 4,000 watch hours on long videos.

**What changes:**

| Slot | During the test |
|---|---|
| 8:13 AM English song | Topics follow `songs.plan` in `config/channels/kids.json`: ABC A–Z, phonics A–M, phonics N–Z, numbers 1–10, farm animal sounds, ABC animals, shapes. The lyric rules in `src/kids/song.ts` say: sing the learning items so they appear big on screen, and in alphabet songs the chorus sings all of A–Z, so the Short has the whole alphabet. |
| 12:13 PM Telugu rhyme | New from Dec 2 (Short only). This is its first data. |
| 5:13 PM story | Unchanged. It's the comparison format. |
| Compilations | Story compilation Wed Dec 2, song compilation Sun Dec 6. Plan: an ABC compilation from the week's ABC and phonics songs, linked from the 4.2M Short ("Related video" in Studio). |

**Baseline (before Dec 2):** songs ~50 views at 1 day, stories ~9–13 views. Watch hours unknown (YouTube Analytics API not turned on yet).

**Measure:** views of each video at 48 hours and at 7 days, compared by format (song vs rhyme vs story vs compilation). Also watch hours once the Analytics API is on.

**Decision on Dec 9:**
- A format gets 2–3× the baseline → keep it and make more.
- No clear change → remove the plan entries and try the next idea (fixed character cast, new thumbnails).

**To undo:** delete `songs.plan` from `config/channels/kids.json`. The daily topic rotation takes over again. The lyric rules can stay; they apply to every song.
