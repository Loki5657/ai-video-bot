#!/usr/bin/env node
// Daily planner (runs on GitHub from the "Start at a set time" chain, no schedule needed): for today's India date it
// starts one "Start at a set time" waiter per daily slot (config/channels/*.json "schedules", with weekdays and "from")
// and one per later Short (songs.moreShortsAt, to post the post queue), then books itself for tomorrow 00:05 IST.
// GitHub's own timers often fire hours late or not at all (Dec 2-3 2026); waiters started by "Run workflow" do not.
// Double starts are safe: script.yml's guard stops a second daily run, and the queue never posts twice.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const REPO = process.env.GITHUB_REPOSITORY || "Loki5657/ai-video-bot";
const DRY = Boolean(process.env.DRY_RUN);
const IST = 5.5 * 3600e3;
const now = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const today = new Date(now + IST).toISOString().slice(0, 10);
const weekday = new Date(now + IST).getUTCDay();
const tomorrow = new Date(now + IST + 24 * 3600e3).toISOString().slice(0, 10);

const gh = (...a) => {
  if (DRY) return console.log(`  (dry run) gh ${a.join(" ")}`);
  for (let i = 1; ; i++) {
    try { return execFileSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60e3 }); }
    catch (e) { if (i >= 3) throw e; execFileSync("sleep", [String(15 * i)]); }
  }
};
// Waiters already booked (a waiter that is still waiting): never book the same one twice.
const booked = new Set(DRY ? [] : JSON.parse(gh("run", "list", "-R", REPO, "--workflow", "at.yml", "--limit", "100", "--json", "displayTitle,status")
  || "[]").filter((r) => r.status !== "completed").map((r) => r.displayTitle.trim()));
const waiter = (at, workflow, fields) => {
  const title = `at ${at} | ${workflow} ${fields}`.trim();
  if (booked.has(title)) return console.log(`  ${at}  ${workflow} ${fields} (already booked)`);
  console.log(`  ${at}  ${workflow} ${fields}`);
  gh("workflow", "run", "at.yml", "-R", REPO, "-f", `at=${at}`, "-f", `workflow=${workflow}`, "-f", `fields=${fields}`);
  booked.add(title);
};
// "M H * * D" (UTC) -> today's India time as an ISO string, or null when not today.
const slotTime = (cron) => {
  const [m, h, , , dow] = cron.trim().split(/\s+/);
  const days = dow === "*" ? null : new Set(dow.split(",").flatMap((p) => {
    const [a, b] = p.split("-").map(Number);
    return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }));
  if (days && !days.has(weekday)) return null;
  let t = Date.parse(`${today}T${h.padStart(2, "0")}:${m.padStart(2, "0")}:00Z`);
  const midnight = Date.parse(`${today}T00:00:00+05:30`);
  if (t < midnight) t += 24 * 3600e3;
  if (t >= midnight + 24 * 3600e3) t -= 24 * 3600e3;
  return new Date(t + IST).toISOString().slice(0, 19) + "+05:30";
};

console.log(`Plan for ${today} (India):`);
for (const f of readdirSync("config/channels").filter((x) => x.endsWith(".json"))) {
  const ch = f.replace(/\.json$/, "");
  const c = JSON.parse(readFileSync(`config/channels/${f}`, "utf8"));
  const slots = [...(c.schedule?.trim() ? [{ cron: c.schedule }] : []), ...(c.schedules ?? [])];
  let started = false;
  for (const s of slots) {
    if (s.from && today < s.from) continue;
    const at = slotTime(s.cron);
    if (!at || Date.parse(at) < now - 30 * 60e3) continue; // not today, or long past
    if (s.format === "song" && /^COMPILE:/i.test(c.songs?.plan?.[today] ?? "")) {
      waiter(at, "compile.yml", `channel=${ch} format=song plan=${today}`); // reuses posted videos: no new song today
    } else waiter(at, "script.yml", `channel=${ch} format=${s.format ?? "default"} auto=true`);
    started = true;
  }
  // Later Shorts of a song (post queue): a posting check 2 minutes after each time.
  if (started && c.songs?.moreShortsAt?.length && !/^COMPILE:/i.test(c.songs?.plan?.[today] ?? "")) {
    for (const hm of c.songs.moreShortsAt) {
      const at = `${today}T${hm}:00+05:30`;
      if (Date.parse(at) < now) continue;
      waiter(new Date(Date.parse(at) + 2 * 60e3 + IST).toISOString().slice(0, 19) + "+05:30", "publish.yml", "run_id=queue");
    }
  }
}
// A queue check at 07:05: anything that was ready outside the posting hours (07:00-22:00 India) goes out then.
if (Date.parse(`${today}T07:05:00+05:30`) > now) waiter(`${today}T07:05:00+05:30`, "publish.yml", "run_id=queue");
// Tomorrow's plan, twice (00:05 and 00:35): GitHub sometimes loses a long-waiting run (Dec 4 2026), and a second
// planner only books what is not booked yet. The Mac backup check also re-books a missing plan (backup-timer.mjs).
waiter(`${tomorrow}T00:05:00+05:30`, "plan", "");
waiter(`${tomorrow}T00:35:00+05:30`, "plan", "");
