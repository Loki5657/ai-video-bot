import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Settings } from "../config";
import type { PublishManifest } from "../types";
import { duration, run } from "../video/exec";
import { addSubscribe } from "../video/subscribe";
import { speak } from "../video/tts";
import { type StickmanStory, toRenderStory } from "./write";

/** A stickman script (src/stickman/write.ts) -> out/<date>/short-<language>.mp4 + publish.json (a Short/Reel only). */
export async function makeStickmanVideo(script: { date: string; title: string; language: string; tags: string[]; sources: string[];
  stickman: StickmanStory }, settings: Settings, outDir: string, workDir: string): Promise<number> {
  const dir = resolve(workDir, "stickman");
  mkdirSync(dir, { recursive: true });
  const voice = settings.video.voices[script.language]?.edgeVoice ?? "te-IN-MohanNeural";
  const storyFile = join(dir, "story.json");
  const story = toRenderStory(script.stickman, voice);
  // The channel's voice engine (FarmTechi: Sarvam "Tarun" narration) reads each line first; Edge is the fallback.
  const v = settings.video.voices[script.language];
  if (settings.video.tts !== "edge" && v) {
    for (const [i, sc] of story.scenes.entries()) {
      const file = join(dir, `voice${i}.wav`);
      try { await speak(sc.say, { ...v, engine: settings.video.tts }, file); (sc as { audio?: string }).audio = file; }
      catch (e) { console.warn(`    voice line ${i + 1}: ${settings.video.tts} failed (${(e as Error).message.slice(0, 100)}), Edge reads it`); }
    }
  }
  writeFileSync(storyFile, JSON.stringify(story, null, 2));
  console.log(`1/2 Drawing the stickman Short (${script.stickman.scenes.length} scenes)...`);
  await run(process.env.STICKMAN_PYTHON || "python3", ["scripts/stickman/stickman.py", storyFile, dir]);
  const file = `short-${script.language}.mp4`;
  copyFileSync(join(dir, "short.mp4"), join(outDir, file));
  await addSubscribe(join(outDir, file)); // ends with SUBSCRIBE (bell) & FOLLOW, like every Short
  const seconds = await duration(join(outDir, file));
  if (seconds < 20 || seconds > 90) throw new Error(`The stickman Short came out ${seconds.toFixed(0)} s long (expected 30-75 s)`);
  if (seconds > 59) console.warn(`    ! ${seconds.toFixed(0)} s: Instagram may refuse Reels over ~60 s (fewer words next time)`);
  console.log(`    -> ${join(outDir, file)} (${seconds.toFixed(0)}s)`);

  const s = script.stickman;
  const caption = `${s.question}\n\n${s.caption_points.map((p) => `• ${p}`).join("\n")}\n\n`
    + (script.sources.length ? `Sources:\n${script.sources.map((u) => `- ${u}`).join("\n")}\n\n` : "")
    + "Stickman animation drawn by code; script and voice made with the help of AI, facts from the news reports above.\n\n"
    + s.hashtags.map((h) => `#${h.replace(/^#/, "").replace(/\s+/g, "")}`).join(" ");
  const manifest: PublishManifest = {
    channel: settings.channel, date: script.date, title: script.title, description: caption, tags: script.tags, language: script.language,
    shorts: { [script.language]: { file, hook: script.title, title: script.title, caption } },
  };
  writeFileSync(join(outDir, "publish.json"), JSON.stringify(manifest, null, 2));
  console.log("2/2 Done. Files are in " + outDir);
  return 0;
}
