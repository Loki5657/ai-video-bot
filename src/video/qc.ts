import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { run } from "./exec";

// Quality check for kids pictures and animated clips: Claude (on the Claude subscription, via the Claude Code CLI)
// LOOKS at each picture and says which ones are broken: melted or merged faces, two animals mixed into one,
// extra or missing eyes/limbs, characters fused together, written text, anything scary, or a picture that does
// not show what the lyric/scene says. Broken pictures are drawn again; broken clips fall back to their picture.

export interface QcItem { file: string; expect: string; clip?: boolean }

export const qcAvailable = () => Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN) && process.env.KIDS_QC !== "off";

/** A small copy to look at (pictures) or a strip of 3 frames: start, middle, end (clips). */
async function preview(item: QcItem, dir: string, n: number): Promise<string> {
  const out = join(dir, `qc-${String(n).padStart(3, "0")}-${basename(item.file).replace(/\.\w+$/, "")}.jpg`);
  if (!item.clip) {
    await run("ffmpeg", ["-y", "-v", "error", "-i", item.file, "-vf", "scale=640:-2", "-q:v", "4", out]);
    return out;
  }
  const len = Number.parseFloat((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", item.file])).trim()) || 3;
  const frames: string[] = [];
  for (const [i, f] of [0.1, 0.5, 0.92].entries()) {
    const fr = join(dir, `qc-f${n}-${i}.jpg`);
    await run("ffmpeg", ["-y", "-v", "error", "-ss", (len * f).toFixed(2), "-i", item.file, "-frames:v", "1", "-vf", "scale=-2:300", fr]);
    frames.push(fr);
  }
  await run("ffmpeg", ["-y", "-v", "error", ...frames.flatMap((f) => ["-i", f]), "-filter_complex", "hstack=inputs=3", "-q:v", "4", out]);
  return out;
}

function askClaude(prompt: string, dir: string): Promise<string> {
  const args = ["-p", "--output-format", "json", "--model", process.env.CLAUDE_QC_MODEL?.trim() || "sonnet", // lighter model: saves the weekly Claude limit
    "--tools", "Read", "--allowedTools", "Read", "--add-dir", resolve(dir), "--strict-mcp-config", "--no-session-persistence",
    "--system-prompt", "You check pictures for a children's video channel. Read every image file you are given, look carefully, and reply with ONLY the requested JSON."];
  return new Promise((done) => {
    const child = spawn("claude", args, { stdio: ["pipe", "pipe", "pipe"], timeout: 600_000 });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => done(""));
    child.on("close", () => {
      try { const r = JSON.parse(out) as { is_error?: boolean; result?: string }; done(r.is_error ? "" : r.result ?? ""); } catch { done(""); }
    });
    child.stdin.end(prompt);
  });
}

/**
 * Returns the items that failed (index -> reason). Items it could not check count as fine (logged), so a hiccup in
 * the checker never stops a video. Checked in batches of 8 to keep the number of Claude calls small.
 */
export async function findBroken(items: QcItem[], workDir: string): Promise<Map<number, string>> {
  const bad = new Map<number, string>();
  if (!items.length || !qcAvailable()) return bad;
  const dir = join(workDir, "qc");
  mkdirSync(dir, { recursive: true });
  for (let start = 0; start < items.length; start += 8) {
    const batch = items.slice(start, start + 8);
    const files: string[] = [];
    for (const [k, it] of batch.entries()) files.push(await preview(it, dir, start + k).catch(() => ""));
    const list = batch.map((it, k) => files[k] ? `${k + 1}. ${resolve(files[k])}\n   ${it.clip ? "ANIMATED CLIP (3 frames: start, middle, end)" : "PICTURE"} that should show: ${it.expect}` : "").filter(Boolean).join("\n");
    const text = await askClaude(`Check these ${batch.length} images for a video for small children. Read each file.
${list}

Mark an image BAD if ANY of these is true:
- a face or body is deformed, melted, stretched or blurred into a smear; wrong number of eyes, ears, beaks, arms or legs
- two characters are merged or overlap into one body, or one creature has parts of another (e.g. a mouse with a bird's beak)
- in a clip, a character changes into something else, morphs, or loses its shape between the frames
- letters, words or numbers are written in the picture
- anything scary, ugly, dark or unsuitable for a 3-year-old
- it clearly does not show what it should show (wrong object, wrong colour, wrong animal)
Small style differences are fine. Be strict about faces: they must look clean and cute.
Return JSON: {"bad":[{"n":1,"why":"short reason"}]} (n = the number above; {"bad":[]} if all are fine).`, dir);
    const json = /\{[\s\S]*\}/.exec(text)?.[0];
    if (!json) { console.warn(`    picture check: no answer for items ${start + 1}-${start + batch.length} (kept)`); continue; }
    try {
      for (const b of (JSON.parse(json) as { bad?: { n: number; why?: string }[] }).bad ?? []) {
        if (b.n >= 1 && b.n <= batch.length) bad.set(start + b.n - 1, b.why ?? "broken");
      }
    } catch { console.warn("    picture check: unreadable answer (kept)"); }
  }
  return bad;
}
