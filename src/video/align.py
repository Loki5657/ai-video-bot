"""Finds when words are sung in a song (free, open-source Whisper via faster-whisper, runs on the CPU).
Usage: python align.py SONG.mp3 LYRICS.txt LANGUAGE(en|te|...) > words.json
Prints [{"text": "...", "start": 1.23, "end": 1.6}, ...]. The lyrics are given as a hint so sung words are heard right."""
import json
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

song, lyrics_file, lang = sys.argv[1], sys.argv[2], sys.argv[3]
# "pieces": hear the song in 30 s pieces (used for non-English songs, where Whisper sometimes skipped minutes);
# English songs are heard whole, which placed 42/42 lines of the Dec 2 ABC song.
pieces = len(sys.argv) > 4 and sys.argv[4] == "pieces"
lyrics = open(lyrics_file, encoding="utf-8").read()
# Decode with ffmpeg ourselves (16 kHz mono floats): newer PyAV versions break faster-whisper's own decoder.
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", song, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                     check=True, capture_output=True).stdout
audio = np.frombuffer(raw, dtype=np.float32)
model = WhisperModel("small.en" if lang == "en" else "small", device="cpu", compute_type="int8")
# Heard in 30-second pieces (2 s overlap), each on its own: over a whole song Whisper sometimes skips minutes of
# singing (Dec 2 2026: nothing heard from 0:02 to 2:00 of a rhyme), and one bad piece no longer spoils the rest.
SR, OVERLAP = 16000, 2.0
PIECE = 30.0 if pieces else len(audio) / SR + 1
# The hint in the language being heard: an English pass over bilingual lyrics gets only their English words
# (Telugu letters in the hint make the English model write garbage).
import re
hint = " ".join(re.findall(r"[A-Za-z']+", lyrics)) if lang == "en" else lyrics
prompt = " ".join(hint.split())[:600] or None
words, t0 = [], 0.0
while t0 < len(audio) / SR:
    piece = audio[int(t0 * SR):int((t0 + PIECE) * SR)]
    segments, _ = model.transcribe(
        piece,
        language=lang,
        word_timestamps=True,
        vad_filter=False,               # music everywhere: never skip parts
        condition_on_previous_text=not pieces,
        initial_prompt=prompt,
        beam_size=5,
    )
    keep_from = 0.0 if t0 == 0 else OVERLAP / 2  # the overlap belongs to the earlier piece
    for s in segments:
        for w in (s.words or []):
            if w.word.strip() and w.start >= keep_from and (t0 + PIECE >= len(audio) / SR or w.start < PIECE - OVERLAP / 2):
                words.append({"text": w.word.strip(), "start": round(t0 + w.start, 2), "end": round(t0 + w.end, 2)})
    t0 += PIECE - OVERLAP
print(json.dumps(words))
