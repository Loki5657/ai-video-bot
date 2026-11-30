"""Finds when words are sung in a song (free, open-source Whisper via faster-whisper, runs on the CPU).
Usage: python align.py SONG.mp3 LYRICS.txt LANGUAGE(en|te|...) > words.json
Prints [{"text": "...", "start": 1.23, "end": 1.6}, ...]. The lyrics are given as a hint so sung words are heard right."""
import json
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

song, lyrics_file, lang = sys.argv[1], sys.argv[2], sys.argv[3]
lyrics = open(lyrics_file, encoding="utf-8").read()
# Decode with ffmpeg ourselves (16 kHz mono floats): newer PyAV versions break faster-whisper's own decoder.
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", song, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                     check=True, capture_output=True).stdout
audio = np.frombuffer(raw, dtype=np.float32)
model = WhisperModel("small.en" if lang == "en" else "small", device="cpu", compute_type="int8")
segments, _ = model.transcribe(
    audio,
    language=lang,
    word_timestamps=True,
    vad_filter=False,               # music everywhere: never skip parts
    condition_on_previous_text=True,
    initial_prompt=" ".join(lyrics.split())[:600],
    beam_size=5,
)
words = [{"text": w.word.strip(), "start": round(w.start, 2), "end": round(w.end, 2)}
         for s in segments for w in (s.words or []) if w.word.strip()]
print(json.dumps(words))
