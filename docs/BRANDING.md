# Intro and ending clips (required for every channel)

**Rule: every long video starts with the channel's intro and ends with the channel's ending clip.**
This applies to every kind of long video: stories, songs, explainers and compilations.

| File | What it is | Where it goes |
|---|---|---|
| `assets/intro/<channel>.mp4` | Channel intro (logo animation, about 8 s) | Stories and explainers: right after the opening scene, so the hook comes first. Songs: before the song, so the music is never cut. |
| `assets/outro/<channel>.mp4` | Ending clip (like · share · subscribe, about 6–7 s) | At the very end, after the background music has faded out. |

These channels have both clips today:

| Channel | Intro | Ending |
|---|---|---|
| kids (Little Minds) | User's logo clip, cut to 4 s: the logo zooms in, then the brain pops with a confetti burst. White centre with sky-blue and pink edges and floating bubbles. A child's voice (Edge `en-US-AnaNeural`) says "Little Minds!" | User's clip (6.2 s): logo plus waving blue mascot. LIKE, SHARE and SUBSCRIBE pills pop in on the left, and the "Veo" mark is hidden. Ana says "Like, share, and subscribe!", then "Bye bye!" |
| farm (FarmTechi) | Built from the logo: badge, name, tagline (4.3 s). Mohan says "ఫార్మ్ టెక్కీ!" as the name appears | Built in the same style: badge, then LIKE / SHARE / SUBSCRIBE buttons, a pointer clicks SUBSCRIBE, then "Thanks for watching!". Mohan says "లైక్ చేయండి, షేర్ చేయండి, ఫార్మ్ టెక్కీ ని సబ్‌స్క్రైబ్ చేయండి! చూసినందుకు ధన్యవాదాలు!" (7 s) |

**Say the name right.** FarmTechi is said "Farm Tekki" (ఫార్మ్ టెక్కీ). `SAY` in `src/video/tts.ts` changes how names sound in every voice-over; captions keep the spelling.

Notes:

- **Shorts and Reels get neither clip.** Viewers swipe away within the first 2 seconds of a Short, and a Short that loops cleanly gets shown more. Shorts end with the "FULL VIDEO ON YOUTUBE" sign instead.
- **A new channel needs both clips before its first video.** If a clip is missing, the video is made without it.
- **Compilations** cut each video's own ending (its length is saved as `outroSeconds` in the video's library entry) and play the ending once, at the very end.
- **Long videos with an ending clip don't show the small corner "LIKE · SHARE · SUBSCRIBE" sign**, because the ending already asks for that.
- **Clips can be any size or frame rate.** They are converted at render time (`prepareIntro` in `src/video/render.ts`). The code is in `src/video/main.ts` (`introFor`, `outroFor`, `appendOutro`).
