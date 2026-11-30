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

const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);

/**
 * When each lyric line starts. Each part's place in the song is known exactly (its length was fixed); inside a part,
 * forced alignment gives the line starts. Lines it cannot place sensibly are spread evenly over their part.
 */
export async function lineTimes(o: { song: string; sections: SongSection[]; mock?: boolean; fixed?: boolean }): Promise<LineTime[]> {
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
  if (o.mock || !key()) return even;

  try {
    const form = new FormData();
    form.append("file", new Blob([readFileSync(o.song)], { type: "audio/mpeg" }), "song.mp3");
    form.append("text", o.sections.flatMap((s) => s.lines).join("\n"));
    const res = await fetch(`${API}/forced-alignment`, { method: "POST", headers: { "xi-api-key": key() }, body: form, signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    const found = ((await res.json()) as { words?: { text: string; start: number; end: number }[] }).words ?? [];
    const sung = found.filter((w) => words(w.text).length);
    const expected = o.sections.flatMap((s) => s.lines).reduce((n, l) => n + words(l).length, 0);
    if (Math.abs(sung.length - expected) > expected * 0.15) throw new Error(`${sung.length} words found, ${expected} expected`);
    let i = 0;
    let placed = 0;
    const out = even.map((e) => {
      const w = sung[Math.min(i, sung.length - 1)];
      i += words(o.sections[e.section].lines[e.line]).length;
      // Trust it only inside the line's own part (a small margin for singers who start a little early).
      const inside = o.fixed ? w && w.start >= starts[e.section] - 0.6 && w.start < ends[e.section] : Boolean(w);
      if (w && inside) { placed++; return { ...e, start: Math.max(0, w.start - 0.1) }; }
      return e;
    });
    // Keep the order strictly increasing.
    for (let j = 1; j < out.length; j++) if (out[j].start <= out[j - 1].start + 0.4) out[j] = { ...out[j], start: out[j - 1].start + 0.4 };
    console.log(`    lyrics timing: ${placed}/${out.length} lines placed by alignment`);
    return out;
  } catch (e) {
    console.warn(`    lyrics timing: alignment unavailable (${(e as Error).message.slice(0, 120)}), lines spread evenly`);
    return even;
  }
}

/** Where each part starts and ends in the finished song (seconds). */
export async function sectionTimes(song: string, sections: SongSection[]): Promise<{ start: number; end: number }[]> {
  const real = await duration(song);
  const asked = sections.reduce((n, s) => n + s.duration_ms, 0) / 1000;
  const k = asked > 0 ? real / asked : 1;
  let t = 0;
  return sections.map((s) => { const start = t; t += (s.duration_ms / 1000) * k; return { start, end: Math.min(t, real) }; });
}
