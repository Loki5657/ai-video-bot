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
  // A daily time belongs to a channel (its "schedule") or to one kind of video of it ("schedules": song/rhyme/story).
  const bySchedule = schedule ? listChannels().find((c) => {
    const st = loadSettings(c);
    return st.schedule.trim() === schedule || st.schedules.some((x) => x.cron.trim() === schedule);
  }) : undefined;
  const id = process.env.CHANNEL_INPUT?.trim() || fromScript
    || (process.env.MANIFEST_DIR ? fromManifest(process.env.MANIFEST_DIR) : undefined)
    || bySchedule
    || "news";
  const s = loadSettings(id);
  const slot = schedule ? s.schedules.find((x) => x.cron.trim() === schedule) : undefined;
  const format = slot?.format ?? "";
  const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  let skip = Boolean(slot?.from && todayIst < slot.from); // not started yet, or paused
  if (skip) console.log(`This time (${schedule}) starts on ${slot!.from}: nothing to make today.`);
  // A compilation day (songs.plan "<date>": "COMPILE: ..."): the song slot makes nothing; the planner posts the compilation.
  // (automatic runs only: timers, planner and starters; a song asked for by hand is still made)
  const auto = Boolean(schedule) || process.env.AUTO_INPUT === "true";
  const kindOfRun = format || (process.env.FORMAT_INPUT && process.env.FORMAT_INPUT !== "default" ? process.env.FORMAT_INPUT : "");
  const compileDay = auto && kindOfRun === "song" && /^COMPILE:/i.test(s.songs.plan[todayIst] ?? "");
  if (compileDay) { skip = true; console.log(`Compilation day (${todayIst}): no new song today.`); }
  const lines = `id=${id}\nprefix=${s.secretPrefix}\nkind=${s.kind}\nformat=${format}\nskip=${skip ? "yes" : "no"}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
  console.log(`Channel: ${id} (${s.channelName}, ${s.kind})${format ? ` | ${format}` : ""}`);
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
