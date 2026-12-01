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

### Change on Dec 1 evening: only fully animated kids videos

The user deleted the Dec 1 story (7m42s of still pictures with camera moves, 1 animated clip) and set a strict rule: **no kids video or Short made of still pictures.**
- Songs and rhymes are now fully animated: every picture becomes an AI clip (`video.animateAllFor` in `config/channels/kids.json`). That's about 23 clips ($1.15) per 3-minute song and about 12 clips ($0.60) per rhyme.
- **Stories are paused:** a fully animated 7-minute story needs about 35 clips. The 5:13 PM slot has `from: 2099-01-01`, the GitHub timer is commented out in `script.yml`, and the Wednesday story compilation is off. To bring stories back, they'd need to be short and fully animated.
- The test now compares the ABC songs against the other songs and the rhyme.
- Cost is about $1.9 a day, so the ~$30 Replicate balance lasts about 2 weeks. Decide on Dec 9 together with the views.
