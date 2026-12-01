import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../video/exec";
import { speakSarvam } from "../video/tts";

/**
 * Voice samples to choose a narrator: the same lines read by many Sarvam voices, plus a page to play them.
 *   npx tsx src/tools/voice-samples.ts [--text="..."] [--voices=tarun_te_narration,rahul,...] [--language=te-IN]
 * -> out/voice-samples/index.html + one mp3 per voice. Needs SARVAM_API_KEY (each sample costs well under Rs 1).
 */
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const text = arg("text") ?? "వరి పొలంలో ఎప్పుడూ నీళ్లు ఎందుకు నిలబెడతారు? వరికి నీళ్లు కావాలి. అది నిజమే. కానీ నిలబెట్టిన నీళ్లకు ఇంకో పెద్ద పని ఉంది. "
  + "కలుపుని అణచడం! మరి ఈ పైపుతో సగం నీళ్లు ఆదా చేయొచ్చు. ఎలాగో చూద్దాం.";
const language = arg("language") ?? "te-IN";
// Telugu personas of bulbul:v4-flash first, then the male bulbul:v3 voices (they speak every language).
const voices = (arg("voices") ?? "tarun_te_narration,kavitha_te_narration,kavitha_te_conversation,pooja_te_conversation,"
  + "rahul,aditya,shubh,rohan,vijay,gokul,anand,mani,kabir,varun,amit,sumit").split(",").map((v) => v.trim()).filter(Boolean);

const out = join("out", "voice-samples");
mkdirSync(out, { recursive: true });
const rows: string[] = [];
for (const [i, speaker] of voices.entries()) {
  for (const temp of speaker.includes("_") ? [0.6, 0.9] : [0.8]) {
    const name = `${String(i + 1).padStart(2, "0")}-${speaker}-${Math.round(temp * 10)}`;
    try {
      const wav = join(out, `${name}.wav`);
      await speakSarvam(text, { engine: "sarvam", languageCode: language, speakingRate: 1.08, sarvamSpeaker: speaker, sarvamTemperature: temp }, wav);
      await run("ffmpeg", ["-y", "-v", "error", "-i", wav, "-c:a", "libmp3lame", "-q:a", "4", join(out, `${name}.mp3`)]);
      rows.push(`<div class="v"><b>${name}</b><div class="n">${speaker} · expressiveness ${temp}</div><audio controls src="${name}.mp3"></audio></div>`);
      console.log(`  ok ${name}`);
    } catch (e) {
      console.warn(`  ${speaker}: ${(e as Error).message.slice(0, 160)}`);
    }
  }
}
writeFileSync(join(out, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><title>Voice samples</title>
<style>body{font-family:-apple-system,sans-serif;max-width:720px;margin:40px auto;padding:0 16px}.v{border:1px solid #ddd;border-radius:10px;padding:10px 14px;margin:10px 0}
.n{color:#666;font-size:14px}audio{width:100%;margin-top:6px}</style></head><body><h2>Voice samples (Sarvam)</h2><p>${text}</p>${rows.join("\n")}</body></html>`);
console.log(`${rows.length} samples -> ${out}/index.html`);
