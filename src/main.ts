import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadFeeds, loadSettings } from "./config";
import { callsUsed, providerName, setCallCap } from "./gemini";
import { fetchTopicNews, searchNews } from "./news/fetch";
import { fetchArticle } from "./news/article";
import { referencePages } from "./news/reference";
import { pickStory } from "./news/pick";
import { extractFacts } from "./script/facts";
import { systemPrompt } from "./script/prompts";
import { countWords, writeLong, writeOutline, writeShort } from "./script/write";
import { checkScripts } from "./script/safety";
import { loadSeenIds, markSeen, recentlyCovered } from "./state";
import { translateShort } from "./script/translate";
import type { ShortScript } from "./types";
import Parser from "rss-parser";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const topicArg = args.find((a) => a.startsWith("--topic="))?.split("=")[1];
// One-off video about a subject you choose, e.g. --query="Karthigai Deepam Tamil Nadu" --minutes=2
const queryArg = args.find((a) => a.startsWith("--query="))?.slice("--query=".length).trim() || undefined;
const minutesArg = Number(args.find((a) => a.startsWith("--minutes="))?.split("=")[1]) || undefined;
// Language for this one video (e.g. --language=Telugu); default = the channel's language.
const languageArg = args.find((a) => a.startsWith("--language="))?.split("=")[1]?.trim() || undefined;

async function main(): Promise<number> {
  const settings = loadSettings();
  if (languageArg && languageArg !== "default") {
    if (!settings.video.voices[languageArg]) throw new Error(`No voice set up for ${languageArg} (video.voices in the settings)`);
    settings.language = languageArg;
  }
  const feeds = loadFeeds();
  setCallCap(settings.maxGeminiCallsPerRun);

  const today = new Date();
  const date = today.toISOString().slice(0, 10);
  if (minutesArg) {
    // The voice speaks about 150 words a minute.
    settings.longWords = { min: Math.round(minutesArg * 140), max: Math.round(minutesArg * 160) };
  }
  // Kids: a sing-along song when the channel makes songs (or --format=song / --format=story for one run), else a story.
  const format = args.find((a) => a.startsWith("--format="))?.split("=")[1];
  if (settings.kind === "kids" && (format === "song" || format === "rhyme" || (settings.songs.enabled && format !== "story"))) {
    return (await import("./kids/song")).makeKidsSong(settings, { date, dryRun, query: queryArg, format: format === "rhyme" ? "rhyme" : "song" });
  }
  if (settings.kind === "kids") return (await import("./kids/main")).makeKidsScript(settings, { date, dryRun, query: queryArg, minutes: minutesArg });
  // News: a topic per weekday. Awareness: the next subject from the channel's list, one per day.
  const dayNumber = Math.floor(today.getTime() / 86_400_000);
  const rotating = settings.kind === "awareness" && settings.topics.length ? settings.topics[dayNumber % settings.topics.length] : undefined;
  // Awareness channels with "trending": today's real news first (several searches + Google Trends India), the rotation
  // only when nothing fresh is found.
  const trend = !queryArg && !topicArg && settings.kind === "awareness" && settings.trending?.queries.length
    ? await trendingNews(settings.trending).catch((e: Error) => { console.log(`    trending search failed: ${e.message.slice(0, 120)}`); return null; })
    : null;
  const topic = queryArg ?? topicArg ?? (trend ? trend.topic : rotating) ?? settings.topicsByWeekday[String(today.getUTCDay())];
  if (!topic) throw new Error("No topic set for today in the channel settings");
  console.log(`\n== ${date} | channel: ${settings.channel} | topic: ${topic} | language: ${settings.language} | model: ${providerName()}${dryRun ? " | DRY RUN" : ""}`);

  // 1. News
  console.log("1/6 Fetching news...");
  const seen = loadSeenIds();
  // A requested subject may be covered again (you asked for it); the daily run skips what it already used.
  const fresh = queryArg
    ? await searchNews(queryArg, settings.kind === "awareness" ? Math.max(7 * 24, settings.maxStoryAgeHours) : 7 * 24)
    : trend
      ? trend.items.filter((i) => !seen.has(i.id))
      : settings.kind === "awareness"
      ? (await searchNews(topic, settings.maxStoryAgeHours)).filter((i) => !seen.has(i.id))
      : (await fetchTopicNews(topic, feeds, settings.maxStoryAgeHours)).filter((i) => !seen.has(i.id));
  console.log(`    ${fresh.length} fresh stories`);

  // 2. Pick a story reported by 2+ sources
  console.log("2/6 Picking a story...");
  // Awareness channels (e.g. FarmTechi): a how-to subject that is not in the news is explained from reference pages.
  const fromReference = async (why: string) => {
    const items = settings.kind === "awareness" ? await referencePages(queryArg ?? (trend ? rotating ?? topic : topic)).catch(() => []) : [];
    if (items.length < settings.minSources) throw new Error(why);
    console.log(`    Not enough news: explaining it from reference pages (${items.map((i) => i.title).join(", ")})`);
    return { angle: `A simple, practical guide for viewers: ${queryArg ?? (trend ? rotating ?? topic : topic)}`, items };
  };
  const story = fresh.length < 2 && settings.kind === "awareness"
    ? await fromReference(`Only ${fresh.length} fresh stories and no reference pages found for "${topic}".`)
    : await pickStory(fresh, topic, settings, queryArg ? [] : recentlyCovered()).catch((e: Error) => fromReference(e.message));
  console.log(`    Angle: ${story.angle}`);
  console.log(`    Sources: ${story.items.map((i) => i.source).join(", ")}`);

  // 3. Facts
  console.log("3/6 Reading articles and extracting facts...");
  const articles = await Promise.all(story.items.map(fetchArticle));
  const system = systemPrompt(settings, topic);
  const facts = await extractFacts(story.angle, articles, system);
  console.log(`    ${facts.facts.length} verified facts`);
  if (format === "stickman") return saveStickman();

  // FarmTechi stickman Short: the checked facts told by a farmer and an expert (no long video). Every number shown on
  // screen must come from the facts, else it is written once more, then refused.
  async function saveStickman(): Promise<number> {
    const { writeStickman } = await import("./stickman/write");
    const digits = (t: string) => (t.match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[,]/g, "").replace(/\.$/, ""));
    // Numbers in the facts, also when written as words ("nine-digit" = 9, "twenty" = 20)
    const WORDS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
      ten: "10", eleven: "11", twelve: "12", fifteen: "15", twenty: "20", thirty: "30", forty: "40", fifty: "50", hundred: "100",
      first: "1", second: "2", third: "3", fourth: "4", fifth: "5", half: "50" };
    const wordNums = (t: string) => (t.toLowerCase().match(/[a-z]+/g) ?? []).map((w) => WORDS[w]).filter(Boolean) as string[];
    const known = new Set(facts.facts.flatMap((f) => [...digits(f.claim), ...wordNums(f.claim)]));
    const invented = (st: Awaited<ReturnType<typeof writeStickman>>) => st.scenes.flatMap((sc) => [sc.big, sc.caption ?? "",
      ...(sc.bars ?? []).map((b) => String(b.value))]).flatMap(digits).filter((n) => !known.has(n) && n !== "100" && n !== "0" && !/^20\d\d$/.test(n));
    console.log("4/6 Writing the stickman story...");
    let st = await writeStickman(story.angle, facts, settings, system);
    let bad = invented(st);
    if (bad.length) {
      console.warn(`    numbers not in the facts: ${bad.join(", ")}; writing it again`);
      st = await writeStickman(story.angle, facts, settings, `${system}\nNEVER show a number that is not in the facts (last time: ${bad.join(", ")}).`);
      bad = invented(st);
    }
    const articleUrls = new Set(articles.map((a) => a.url));
    const cited = [...new Set(facts.facts.flatMap((f) => f.sourceUrls))].filter((u) => articleUrls.has(u));
    const result = {
      channel: settings.channel, kind: "stickman", format: "stickman", date, topic, language: settings.language, title: st.title,
      description: st.caption_points.join("\n"), tags: st.tags, sources: cited.length ? cited : [...articleUrls], facts: facts.facts,
      stickman: st, long: { wordCount: 0, scenes: [] }, short: { wordCount: 0, hook: st.title, title: st.title, scenes: [], caption: "", hashtags: st.hashtags },
      safety: { passed: !bad.length, issues: bad.length ? [`numbers not in the facts: ${bad.join(", ")}`] : [], warnings: [] as string[] },
      modelCalls: callsUsed(),
    };
    console.log(`    Title: ${st.title} | ${st.scenes.length} scenes, ${st.scenes.reduce((n, sc) => n + sc.say.split(/\s+/).length, 0)} words`);
    if (dryRun) { console.log(JSON.stringify(st, null, 2)); return bad.length ? 2 : 0; }
    const outDir = join(process.cwd(), "out", date);
    mkdirSync(outDir, { recursive: true });
    if (bad.length) {
      writeFileSync(join(outDir, "script.rejected.json"), JSON.stringify(result, null, 2));
      console.error(`    REFUSED: numbers not in the facts: ${bad.join(", ")}`);
      return 2;
    }
    writeFileSync(join(outDir, "script.json"), JSON.stringify(result, null, 2));
    markSeen(story.items, date, { topic, title: st.title, angle: story.angle });
    console.log(`    Saved out/${date}/script.json | Model calls used: ${callsUsed()}`);
    return 0;
  }

  // 4. Scripts
  console.log("4/6 Writing scripts...");
  const outline = await writeOutline(story.angle, facts, system, settings.language, Boolean(settings.publish.affiliate.amazonTag));
  const longScenes = await writeLong(outline, facts, settings, system);
  const short = await writeShort(outline, facts, settings, system);
  const longWords = countWords(longScenes);
  const shortWords = countWords(short.scenes);
  console.log(`    Long: ${longWords} words (~${(longWords / 150).toFixed(1)} min) | Short: ${shortWords} words`);

  // 5. Safety checks
  console.log("5/6 Safety review...");
  // List only the articles the facts actually came from (the picker can add an unrelated headline).
  const articleUrls = new Set(articles.map((a) => a.url));
  const cited = [...new Set(facts.facts.flatMap((f) => f.sourceUrls))].filter((u) => articleUrls.has(u));
  const sourceUrls = cited.length ? cited : [...articleUrls];
  const dropped = [...articleUrls].filter((u) => !sourceUrls.includes(u));
  if (dropped.length) console.warn(`    note: not listing ${dropped.length} article(s) no fact came from: ${dropped.join(", ")}`);
  const safety = await checkScripts(topic, facts, longScenes, short, new Set(story.items.map((i) => i.source)).size, settings, system);
  safety.warnings.forEach((w) => console.warn(`    warning: ${w}`));

  // Rewrite the approved short into extra languages (e.g. Telugu for Facebook/Instagram).
  const translations: Record<string, ShortScript> = {};
  if (safety.passed) {
    for (const lang of settings.video.shortTranslations) {
      console.log(`    Writing ${lang} short...`);
      translations[lang] = await translateShort(short, facts, lang, settings, topic);
    }
  }

  const result = {
    channel: settings.channel,
    date,
    topic,
    language: settings.language,
    title: outline.title,
    description: `${outline.description}\n\nSources:\n${sourceUrls.map((u) => `- ${u}`).join("\n")}\n\n${settings.aiDisclosure}`,
    tags: outline.tags,
    theme: outline.theme,
    thumbnail: outline.thumbnail_text || outline.thumbnail_picture ? { text: outline.thumbnail_text ?? null, picture: outline.thumbnail_picture ?? null } : null,
    products: outline.products,
    sources: sourceUrls,
    facts: facts.facts,
    long: { wordCount: longWords, scenes: longScenes },
    short: { wordCount: shortWords, ...short },
    shortTranslations: translations,
    safety,
    modelCalls: callsUsed(),
  };

  // 6. Save
  console.log("6/6 Saving...");
  if (dryRun) {
    console.log("    Dry run: nothing saved. Title:", outline.title);
    console.log("    Hook:", short.hook);
    console.log(`    Safety: ${safety.passed ? "PASSED" : "FAILED"} | Model calls used: ${callsUsed()}`);
    safety.issues.forEach((i) => console.error(`    issue: ${i}`));
    return safety.passed ? 0 : 2;
  }

  const outDir = join(process.cwd(), "out", date);
  mkdirSync(outDir, { recursive: true });
  if (!safety.passed) {
    writeFileSync(join(outDir, "script.rejected.json"), JSON.stringify(result, null, 2));
    console.error("    Safety review FAILED. Saved as script.rejected.json. Issues:");
    safety.issues.forEach((i) => console.error(`      - ${i}`));
    return 2;
  }
  writeFileSync(join(outDir, "script.json"), JSON.stringify(result, null, 2));
  markSeen(story.items, date, { topic, title: outline.title, angle: story.angle });
  console.log(`    Saved out/${date}/script.json | Model calls used: ${callsUsed()}`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e: Error) => {
    console.error("\nFAILED:", e.message);
    process.exit(1);
  });


/** Today's real, trending news for an awareness channel: its searches + matching Google Trends India items (newest first). */
async function trendingNews(t: { queries: string[]; trendWords: string; hours: number; focus: string }) {
  const words = t.trendWords ? new RegExp(t.trendWords, "i") : null;
  const fromTrends: string[] = [];
  if (words) {
    try {
      const feed = await new Parser({ timeout: 15_000 }).parseURL("https://trends.google.com/trending/rss?geo=IN");
      for (const it of feed.items) if (it.title && words.test(it.title)) fromTrends.push(it.title);
    } catch { /* Trends unavailable: the searches are enough */ }
  }
  const queries = [...fromTrends.map((q) => `${q} farmers`), ...t.queries];
  const all = new Map<string, Awaited<ReturnType<typeof searchNews>>[number]>();
  for (const q of queries) {
    try { for (const it of await searchNews(q, t.hours)) if (!all.has(it.id)) all.set(it.id, it); } catch { /* one search failing is fine */ }
  }
  const items = [...all.values()];
  console.log(`    trending: ${items.length} stories from ${queries.length} searches${fromTrends.length ? ` (Google Trends: ${fromTrends.join(", ")})` : ""}`);
  if (items.length < 4) return null;
  return { topic: t.focus || "today's most important news", items };
}
