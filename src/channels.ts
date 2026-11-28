import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listChannels, loadSettings } from "./config";

// Used by the workflows to decide which channel a run is for:
//   tsx src/channels.ts pick   reads CHANNEL_INPUT (Run workflow button), SCRIPT_FILE (a draft), SCHEDULE (the cron
//                              that fired) or MANIFEST_DIR (downloaded videos), and writes id=, prefix=, kind= to $GITHUB_OUTPUT.
//   tsx src/channels.ts list   prints every channel as JSON (used by the Studio app).

function fromManifest(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const found = existsSync(join(dir, "publish.json")) ? [join(dir, "publish.json")]
    : readdirSync(dir).sort().reverse().map((d) => join(dir, d, "publish.json")).filter(existsSync);
  return found[0] ? (JSON.parse(readFileSync(found[0], "utf8")) as { channel?: string }).channel ?? "news" : undefined;
}

const cmd = process.argv[2];
if (cmd === "pick") {
  const schedule = process.env.SCHEDULE?.trim();
  const fromScript = process.env.SCRIPT_FILE && existsSync(process.env.SCRIPT_FILE)
    ? (JSON.parse(readFileSync(process.env.SCRIPT_FILE, "utf8")) as { channel?: string }).channel ?? "news" : undefined;
  const id = process.env.CHANNEL_INPUT?.trim() || fromScript
    || (process.env.MANIFEST_DIR ? fromManifest(process.env.MANIFEST_DIR) : undefined)
    || (schedule ? listChannels().find((c) => loadSettings(c).schedule.trim() === schedule) : undefined)
    || "news";
  const s = loadSettings(id);
  const lines = `id=${id}\nprefix=${s.secretPrefix}\nkind=${s.kind}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
  console.log(`Channel: ${id} (${s.channelName}, ${s.kind})`);
} else if (cmd === "list") {
  console.log(JSON.stringify(listChannels().map((id) => {
    const s = loadSettings(id);
    return { id, name: s.channelName, kind: s.kind, language: s.language, schedule: s.schedule, secretPrefix: s.secretPrefix,
      autoPublish: s.publish.autoPublish, topics: s.topics };
  }), null, 2));
} else {
  console.error("Usage: tsx src/channels.ts pick | list");
  process.exit(1);
}
