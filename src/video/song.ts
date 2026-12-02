import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { duration, run } from "./exec";

// Songs for the kids channel: ElevenLabs Music sings our lyrics (each part exactly as long as asked), and
// ElevenLabs forced alignment tells when each lyric line starts, so pictures and sing-along words follow the music.

export interface SongSection { name: string; kind: string; duration_ms: number; lines: string[] }
export interface LineTime { section: number; line: number; start: number } // seconds from the start of the song

const API = "https://api.elevenlabs.io/v1";
const key = () => process.env.ELEVENLABS_API_KEY?.trim() ?? "";
export const songsConfigured = () => Boolean(key());

const NEGATIVE = ["explicit lyrics", "sad", "dark", "scary", "aggressive", "heavy distortion", "screaming", "growling vocals", "adult themes"];

// ACE-Step 1.5 (open-source song model, MIT licence) on Replicate: about $0.13 a song.
const ACE_VERSION = "74e3a7d383b18815e277de5223f5fe9d53d38832de15aa567fe729fa129d0d85"; // fishaudio/ace-step-1.5

/** Which service sings: "ace-step" (Replicate, default) or "elevenlabs" (paid plan needed). */
export type SongMaker = "ace-step" | "elevenlabs";

/**
 * Makes the song (mp3) once; later runs reuse the file. mock = a plain tone of the same length (no API call).
 * ElevenLabs keeps every part exactly as long as asked (fixed = true); ACE-Step only the total length.
 */
export async function makeSong(o: { sections: SongSection[]; sound: string; out: string; mock?: boolean; maker?: SongMaker }): Promise<string> {
  if (existsSync(o.out) && statSync(o.out).size > 10_000) return o.out;
  const totalMs = o.sections.reduce((n, s) => n + s.duration_ms, 0);
  if (o.mock) {
    await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=330:sample_rate=44100:duration=${(totalMs / 1000).toFixed(3)}`,
      "-ac", "2", "-b:a", "128k", o.out]);
    return o.out;
  }
  if ((o.maker ?? "ace-step") === "ace-step") return aceStep(o.sections, o.sound, totalMs, o.out);
  if (!key()) throw new Error("Songs need ELEVENLABS_API_KEY (an ElevenLabs paid plan with Music API access).");
  const styles = o.sound.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 7);
  // Newest model first (every part is kept exactly as long as asked); the older plan format as a fallback.
  const v25 = {
    model_id: "music_v2_5",
    composition_plan: {
      chunks: o.sections.map((s, i) => ({
        text: `[${s.name}]\n${s.lines.length ? s.lines.join("\n") : "{instrumental}"}`,
        duration_ms: s.duration_ms,
        positive_styles: i === 0 ? styles : styles.slice(0, 4),
        negative_styles: NEGATIVE,
      })),
    },
  };
  const v1 = {
    model_id: "music_v1",
    respect_sections_durations: true,
    composition_plan: {
      positive_global_styles: styles,
      negative_global_styles: NEGATIVE,
      sections: o.sections.map((s) => ({ section_name: s.name, positive_local_styles: [], negative_local_styles: [], duration_ms: s.duration_ms, lines: s.lines })),
    },
  };
  let lastError = "";
  for (const body of [v25, v1]) {
    const res = await fetch(`${API}/music?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15 * 60_000),
    });
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && !type.includes("json")) {
      writeFileSync(o.out, Buffer.from(await res.arrayBuffer()));
      console.log(`    song: ${body.model_id}, ${(await duration(o.out)).toFixed(1)}s (asked ${(totalMs / 1000).toFixed(1)}s)`);
      return o.out;
    }
    lastError = `${res.status} ${(await res.text()).slice(0, 400)}`;
    console.warn(`    ${body.model_id} failed: ${lastError}`);
    // Account problems (no paid plan, no music access, no credits) will not get better with the other model.
    if (res.status === 401 || res.status === 402 || /plan|subscription|quota|credit|permission/i.test(lastError)) break;
  }
  throw new Error(`ElevenLabs could not make the song: ${lastError}`);
}

async function aceStep(sections: SongSection[], sound: string, totalMs: number, out: string): Promise<string> {
  const token = process.env.REPLICATE_API_TOKEN?.trim();
  if (!token) throw new Error("Songs with ACE-Step need REPLICATE_API_TOKEN.");
  const lyrics = sections.map((s) => `[${s.name}]\n${s.lines.length ? s.lines.join("\n") : "[Instrumental]"}`).join("\n\n");
  const bpm = Number(/(\d{2,3})\s*BPM/i.exec(sound)?.[1]) || 110;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "wait=60" };
  const res = await fetch("https://api.replicate.com/v1/predictions", {
    method: "POST", headers,
    body: JSON.stringify({ version: ACE_VERSION, input: {
      prompt: sound.slice(0, 500), lyrics: lyrics.slice(0, 4000), duration: Math.round(totalMs / 1000), bpm,
      time_signature: "4", audio_format: "mp3", batch_size: 1, seed: -1,
    } }),
  });
  let p = (await res.json()) as { status?: string; output?: string | string[]; error?: string; detail?: string; urls?: { get?: string } };
  const poll = p.urls?.get;
  if (!res.ok || !poll) throw new Error(`ACE-Step (Replicate) HTTP ${res.status} ${p.detail ?? p.error ?? ""}`.trim());
  for (let i = 0; i < 90 && !["succeeded", "failed", "canceled"].includes(p.status ?? ""); i++) {
    await new Promise((r) => setTimeout(r, 5000));
    p = (await (await fetch(poll, { headers: { Authorization: `Bearer ${token}` } })).json()) as typeof p;
  }
  if (p.status !== "succeeded") throw new Error(`ACE-Step ${p.status ?? "timed out"} ${p.error ?? ""}`.trim());
  const url = Array.isArray(p.output) ? p.output[0] : p.output;
  if (!url) throw new Error("ACE-Step returned no audio");
  const audio = await fetch(url);
  if (!audio.ok) throw new Error(`song download HTTP ${audio.status}`);
  writeFileSync(out, Buffer.from(await audio.arrayBuffer()));
  console.log(`    song: ACE-Step 1.5, ${(await duration(out)).toFixed(1)}s (asked ${(totalMs / 1000).toFixed(0)}s), ${bpm} BPM`);
  return out;
}

// \p{M} keeps Telugu vowel signs inside their word (without it "చిన్ని" fell apart into letters).
const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);

// Telugu in Latin letters, roughly as Whisper's English pass writes sung Telugu ("చిన్ని చేప" -> "chinni cheepa").
const TE_V: Record<string, string> = { "అ": "a", "ఆ": "aa", "ఇ": "i", "ఈ": "ii", "ఉ": "u", "ఊ": "uu", "ఋ": "ru", "ఎ": "e", "ఏ": "ee", "ఐ": "ai", "ఒ": "o", "ఓ": "oo", "ఔ": "au" };
const TE_C: Record<string, string> = { "క": "k", "ఖ": "kh", "గ": "g", "ఘ": "gh", "ఙ": "n", "చ": "ch", "ఛ": "chh", "జ": "j", "ఝ": "jh", "ఞ": "n", "ట": "t", "ఠ": "th",
  "డ": "d", "ఢ": "dh", "ణ": "n", "త": "t", "థ": "th", "ద": "d", "ధ": "dh", "న": "n", "ప": "p", "ఫ": "ph", "బ": "b", "భ": "bh", "మ": "m", "య": "y", "ర": "r",
  "ఱ": "r", "ల": "l", "ళ": "l", "వ": "v", "శ": "sh", "ష": "sh", "స": "s", "హ": "h" };
const TE_S: Record<string, string> = { "ా": "aa", "ి": "i", "ీ": "ii", "ు": "u", "ూ": "uu", "ృ": "ru", "ె": "e", "ే": "ee", "ై": "ai", "ొ": "o", "ో": "oo", "ౌ": "au", "్": "", "ం": "m", "ః": "h" };
function latin(w: string): string {
  let out = "";
  const ch = [...w];
  for (let i = 0; i < ch.length; i++) {
    const c = ch[i];
    if (TE_C[c]) out += TE_C[c] + (TE_S[ch[i + 1]] === undefined ? "a" : "");
    else if (TE_S[c] !== undefined) out += TE_S[c];
    else out += TE_V[c] ?? c;
  }
  return out;
}
/** A sound key for loose matching across spellings: consonants only, voiced = unvoiced ("cheepa", "jipa" -> "cp"). */
const soundKey = (w: string) => latin(w).toLowerCase()
  .replace(/[^a-z]/g, "").replace(/[aeiouyh]/g, "").replace(/j/g, "c").replace(/b/g, "p").replace(/d/g, "t").replace(/g/g, "k")
  .replace(/v/g, "w").replace(/z/g, "s").replace(/(.)\1+/g, "$1");

/**
 * When each lyric line starts, from words heard with times (undefined: not found). Words are matched in order
 * (longest common subsequence); a Telugu lyric word also matches the same sounds heard in Latin letters. A line
 * found by a later word (e.g. only its English word) starts that many words earlier (~0.45 s a word).
 */
export function matchLines(lines: string[], heard: { text: string; start: number }[]): (number | undefined)[] {
  const lyric: { w: string; line: number; pos: number }[] = lines.flatMap((l, li) => words(l).map((w, pos) => ({ w, line: li, pos })));
  const got = heard.flatMap((h) => words(h.text).map((w) => ({ w, start: h.start })));
  const keyOf = new Map<string, string>();
  const key_ = (w: string) => keyOf.get(w) ?? (keyOf.set(w, soundKey(w)), keyOf.get(w)!);
  const same = (x: string, y: string) => x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y.slice(0, 4)) || y.startsWith(x.slice(0, 4))))
    // Telugu lyric vs. Latin letters heard (or the other way): the same consonant sounds
    || (/[^\x00-\x7f]/.test(x) !== /[^\x00-\x7f]/.test(y) && key_(x).length >= 2 && key_(x) === key_(y));
  const n = lyric.length, m = got.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = same(lyric[i].w, got[j].w) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lineStart: (number | undefined)[] = lines.map(() => undefined);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(lyric[i].w, got[j].w) && dp[i][j] === dp[i + 1][j + 1] + 1) {
      lineStart[lyric[i].line] ??= Math.max(0, got[j].start - lyric[i].pos * 0.45); i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return lineStart;
}

/**
 * When each lyric line starts. Each part's place in the song is known exactly (its length was fixed); inside a part,
 * forced alignment gives the line starts. Lines it cannot place sensibly are spread evenly over their part.
 */
export async function lineTimes(o: { song: string; sections: SongSection[]; mock?: boolean; fixed?: boolean; language?: string }): Promise<LineTime[]> {
  const real = await duration(o.song);
  const asked = o.sections.reduce((n, s) => n + s.duration_ms, 0) / 1000;
  const k = asked > 0 ? real / asked : 1; // the parts' times, stretched if the song came out a little longer or shorter
  const starts: number[] = [];
  let t = 0;
  for (const s of o.sections) { starts.push(t); t += (s.duration_ms / 1000) * k; }
  const ends = o.sections.map((_, i) => (i + 1 < starts.length ? starts[i + 1] : real));

  const even: LineTime[] = o.sections.flatMap((s, si) => s.lines.map((_, li) => ({
    section: si, line: li, start: starts[si] + ((ends[si] - starts[si]) * li) / s.lines.length + (li === 0 ? 0.15 : 0),
  })));
  if (o.mock) return even;

  // What was heard, with times: ElevenLabs alignment when the key allows it, else Whisper (free, on the runner).
  const lyricsText = o.sections.flatMap((s) => s.lines).join("\n");
  let heard: { text: string; start: number }[] = [];
  let source = "";
  if (key()) {
    try {
      const form = new FormData();
      form.append("file", new Blob([readFileSync(o.song)], { type: "audio/mpeg" }), "song.mp3");
      form.append("text", lyricsText);
      const res = await fetch(`${API}/forced-alignment`, { method: "POST", headers: { "xi-api-key": key() }, body: form, signal: AbortSignal.timeout(5 * 60_000) });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
      heard = ((await res.json()) as { words?: { text: string; start: number }[] }).words ?? [];
      source = "ElevenLabs alignment";
    } catch (e) { console.warn(`    lyrics timing: ElevenLabs alignment unavailable (${(e as Error).message.slice(0, 100)})`); }
  }
  if (!heard.length) {
    try {
      const lyricsFile = `${o.song}.lyrics.txt`;
      writeFileSync(lyricsFile, lyricsText);
      const lang = (o.language ?? "en").slice(0, 2);
      const pass = async (l: string) => JSON.parse((await run(process.env.WHISPER_PYTHON || "python3",
        ["src/video/align.py", o.song, lyricsFile, l, ...(lang === "en" ? [] : ["pieces"])]))
        .trim().split("\n").pop() || "[]") as { text: string; start: number }[];
      heard = await pass(lang);
      source = "Whisper";
      // Bilingual rhymes ("తాబేలు - Turtle వచ్చెను"): Whisper hears Telugu singing badly (Dec 2 2026: 11/42 lines, so the
      // pictures drifted away from the words) but English words well. A second, English pass finds the English word
      // of each line; both passes together place the lines.
      if (lang !== "en" && /[a-z]{3,}/i.test(lyricsText)) {
        const en = await pass("en").catch(() => []);
        heard = [...heard, ...en].sort((a, b) => a.start - b.start);
        source = "Whisper (two passes)";
      }
    } catch (e) { console.warn(`    lyrics timing: Whisper unavailable (${(e as Error).message.slice(0, 160)})`); }
  }
  heard = heard.filter((w) => words(w.text).length);
  if (!heard.length) { console.warn("    lyrics timing: no alignment, lines spread evenly"); return even; }

  // Match lyric words to heard words in order (longest common subsequence, tolerant of small mishearings).
  const lineStart = matchLines(even.map((e) => o.sections[e.section].lines[e.line]), heard);
  // A line's start is trusted only if it comes after the previous trusted one.
  let last = -1;
  for (let li = 0; li < lineStart.length; li++) {
    const t = lineStart[li];
    if (t === undefined) continue;
    if (t <= last + 0.3) lineStart[li] = undefined; else last = t;
  }
  const placed = lineStart.filter((t) => t !== undefined).length;
  if (placed < even.length * 0.4) {
    console.warn(`    lyrics timing: ${source} placed only ${placed}/${even.length} lines, lines spread evenly`);
    return even;
  }
  // Lines it could not place sit evenly between their placed neighbours.
  const out = even.map((e, li) => ({ ...e, start: lineStart[li] ?? NaN }));
  for (let li = 0; li < out.length; li++) {
    if (!Number.isNaN(out[li].start)) continue;
    let a = li - 1; while (a >= 0 && Number.isNaN(out[a].start)) a--;
    let b = li + 1; while (b < out.length && Number.isNaN(out[b].start)) b++;
    const ta = a >= 0 ? out[a].start : Math.max(0, (b < out.length ? out[b].start : real) - (b - a) * 2.5);
    const tb = b < out.length ? out[b].start : Math.min(real - 0.5, ta + (b - a) * 3);
    out[li] = { ...out[li], start: ta + ((tb - ta) * (li - a)) / (b - a) };
  }
  for (let j = 0; j < out.length; j++) out[j] = { ...out[j], start: Math.max(0, out[j].start - 0.15) };
  for (let j = 1; j < out.length; j++) if (out[j].start <= out[j - 1].start + 0.4) out[j] = { ...out[j], start: out[j - 1].start + 0.4 };
  console.log(`    lyrics timing: ${placed}/${out.length} lines placed by ${source}, the rest between them`);
  return out;
}

/** Where each part starts and ends in the finished song (seconds). */
export async function sectionTimes(song: string, sections: SongSection[]): Promise<{ start: number; end: number }[]> {
  const real = await duration(song);
  const asked = sections.reduce((n, s) => n + s.duration_ms, 0) / 1000;
  const k = asked > 0 ? real / asked : 1;
  let t = 0;
  return sections.map((s) => { const start = t; t += (s.duration_ms / 1000) * k; return { start, end: Math.min(t, real) }; });
}
