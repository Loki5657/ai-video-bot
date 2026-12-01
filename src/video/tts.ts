import { rmSync, writeFileSync } from "node:fs";
import { run, sleep } from "./exec";

const API = "https://texttospeech.googleapis.com/v1/text:synthesize";

export interface Voice {
  engine: "edge" | "google" | "sarvam";
  languageCode: string;
  name?: string;
  edgeVoice?: string;
  speakingRate: number;
  pitch?: string; // Edge only, e.g. "+30Hz" for a cartoon voice
  sarvamSpeaker?: string; // Sarvam only: "tarun_te_narration" (persona of bulbul:v4-flash) or "rahul" (bulbul:v3)
  sarvamTemperature?: number;
}

/** Names the voices would misread: how each is said, per language (only the audio changes, captions keep the spelling). */
const SAY: [RegExp, Record<string, string>][] = [
  [/farm\s*-?\s*techi|ఫార్మ్\s*‌?\s*టె(?:కీ|కి|చి)|ఫామ్\s*‌?\s*టె(?:కీ|కి|చి)/giu, { "te-IN": "ఫార్మ్ టెక్కీ", default: "Farm Tekki" }],
];

export function sayable(text: string, languageCode: string): string {
  for (const [re, say] of SAY) text = text.replace(re, say[languageCode] ?? say.default);
  return text;
}

/** Default Edge voices when settings name none. */
const EDGE_DEFAULTS: Record<string, string> = { "en-IN": "en-IN-PrabhatNeural", "te-IN": "te-IN-MohanNeural" };

/**
 * Writes `text` as speech to `outFile` (WAV, 44.1 kHz).
 * With mock=true no API is called: it writes a quiet tone as long as the speech would roughly be.
 */
export async function speak(text: string, voice: Voice, outFile: string, mock = false): Promise<void> {
  if (mock) {
    const seconds = Math.max(1.5, text.split(/\s+/).length / 2.6);
    await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=220:duration=${seconds.toFixed(2)}`,
      "-af", "volume=0.05", "-ar", "44100", "-ac", "1", outFile]);
    return;
  }

  text = sayable(text, voice.languageCode);
  if (voice.engine === "edge") return speakEdge(text, voice, outFile);
  if (voice.engine === "sarvam") return speakSarvam(text, voice, outFile);

  const key = process.env.GOOGLE_TTS_API_KEY;
  if (!key) throw new Error("GOOGLE_TTS_API_KEY is missing. Create a key for the Cloud Text-to-Speech API.");

  const body = {
    input: { text },
    voice: { languageCode: voice.languageCode, ...(voice.name ? { name: voice.name } : {}) },
    audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 44100, speakingRate: voice.speakingRate },
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    }).catch((e: Error) => e);

    if (!(res instanceof Error) && res.ok) {
      const { audioContent } = (await res.json()) as { audioContent?: string };
      if (!audioContent) throw new Error("Google TTS returned no audio");
      writeFileSync(outFile, Buffer.from(audioContent, "base64")); // LINEAR16 comes back as a complete WAV file
      return;
    }

    const status = res instanceof Error ? 0 : res.status;
    const detail = res instanceof Error ? res.message : (await res.text()).slice(0, 300);
    if (status !== 0 && ![429, 500, 503].includes(status)) throw new Error(`Google TTS error ${status}: ${detail}`);
    if (attempt === 4) throw new Error(`Google TTS failed: ${detail}`);
    await sleep(3000 * 2 ** attempt);
  }
}

/**
 * Microsoft Edge read-aloud voices through the "edge-tts" tool (pip/pipx install edge-tts).
 * Free and needs no key, but it is not an official API, so it can change or stop working;
 * set "tts": "google" in config/settings.json to switch back to Google.
 */
async function speakEdge(text: string, voice: Voice, outFile: string): Promise<void> {
  const name = voice.edgeVoice ?? EDGE_DEFAULTS[voice.languageCode];
  if (!name) throw new Error(`No Edge voice for ${voice.languageCode}: set video.voices.<language>.edgeVoice in config/settings.json`);
  const pct = Math.round((voice.speakingRate - 1) * 100);
  const mp3 = `${outFile}.mp3`;
  const bin = process.env.EDGE_TTS_BIN || "edge-tts";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await run(bin, ["--voice", name, `--rate=${pct >= 0 ? "+" : ""}${pct}%`, ...(voice.pitch ? [`--pitch=${voice.pitch}`] : []),
        "--text", text, "--write-media", mp3]);
      await run("ffmpeg", ["-y", "-v", "error", "-i", mp3, "-ar", "44100", "-ac", "1", outFile]);
      rmSync(mp3, { force: true });
      return;
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes("could not start")) throw new Error(`edge-tts is not installed (pipx install edge-tts): ${msg}`);
      if (attempt === 4) throw new Error(`Edge voice failed after 5 tries: ${msg}`);
      await sleep(5000 * 2 ** attempt);
    }
  }
}

/**
 * Sarvam AI Bulbul (https://docs.sarvam.ai): voices trained on Indian speech, natural in Telugu.
 * Persona voices "<name>_<language>_<style>" use bulbul:v4-flash, plain names ("rahul") bulbul:v3.
 * Long text is sent in pieces of whole sentences and joined.
 */
export async function speakSarvam(text: string, voice: Voice, outFile: string): Promise<void> {
  const key = process.env.SARVAM_API_KEY;
  if (!key) throw new Error("SARVAM_API_KEY is missing (sarvam.ai dashboard -> API keys).");
  const speaker = voice.sarvamSpeaker ?? "tarun_te_narration";
  const model = speaker.includes("_") ? "bulbul:v4-flash" : "bulbul:v3";
  const pieces: string[] = [];
  for (const s of text.match(/[^.!?।|]+[.!?।|]*\s*/g) ?? [text]) {
    if (pieces.length && pieces[pieces.length - 1].length + s.length <= 1400) pieces[pieces.length - 1] += s;
    else pieces.push(s);
  }
  const parts: string[] = [];
  for (const [i, piece] of pieces.entries()) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-subscription-key": key },
        body: JSON.stringify({ text: piece.trim(), target_language_code: voice.languageCode, speaker, model,
          pace: voice.speakingRate, temperature: voice.sarvamTemperature ?? 0.6, speech_sample_rate: 44100 }),
        signal: AbortSignal.timeout(90_000),
      }).catch((e: Error) => e);
      if (!(res instanceof Error) && res.ok) {
        const { audios } = (await res.json()) as { audios?: string[] };
        if (!audios?.length) throw new Error("Sarvam returned no audio");
        const part = `${outFile}.${i}.wav`;
        writeFileSync(part, Buffer.from(audios.join(""), "base64"));
        parts.push(part);
        break;
      }
      const status = res instanceof Error ? 0 : res.status;
      const detail = res instanceof Error ? res.message : (await res.text()).slice(0, 300);
      if ((status !== 0 && ![429, 500, 502, 503].includes(status)) || attempt === 4) throw new Error(`Sarvam TTS error ${status}: ${detail}`);
      await sleep(3000 * 2 ** attempt);
    }
  }
  await run("ffmpeg", ["-y", "-v", "error", ...parts.flatMap((p) => ["-i", p]), "-filter_complex",
    `${parts.map((_, k) => `[${k}:a]`).join("")}concat=n=${parts.length}:v=0:a=1,aresample=44100`, "-ac", "1", outFile]);
  for (const p of parts) rmSync(p, { force: true });
}
