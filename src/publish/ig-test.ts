/**
 * Instagram diagnosis: uploads several versions of a video to Instagram WITHOUT publishing them (Instagram discards
 * unpublished uploads after 24 h) and prints which ones Instagram processes and which it refuses (e.g. 2207076).
 *   tsx src/publish/ig-test.ts name=file.mp4[@cover.jpg] ...
 * A "@cover.jpg" suffix also sends that picture as the Reel cover (the way real posts are sent); a "safe:" before the
 * file first makes the Instagram-format copy that real posts use.
 */
import { instagramOnce, instagramSafe, publicPictureUrl } from "./meta";

const tests = process.argv.slice(2).map((a) => {
  const [name, rest] = a.split("=");
  const [file, cover] = rest.split("@");
  return { name, file, cover };
});

const one = async (t: (typeof tests)[number]) => {
  const started = Date.now();
  try {
    const file = t.file.startsWith("safe:") ? await instagramSafe(t.file.slice(5)) : t.file;
    const coverUrl = t.cover ? await publicPictureUrl(t.cover) : null;
    if (t.cover && !coverUrl) return `${t.name}: could not prepare cover`;
    await instagramOnce(file, "test upload (not published)", false, undefined, coverUrl);
    return `${t.name}: OK (processed in ${Math.round((Date.now() - started) / 1000)}s)`;
  } catch (e) {
    return `${t.name}: REFUSED - ${(e as Error).message.slice(0, 160)}`;
  }
};
// IG_TEST_SEQUENTIAL=1: one upload at a time (parallel uploads may disturb each other).
const results: string[] = [];
if (process.env.IG_TEST_SEQUENTIAL) for (const t of tests) { const r = await one(t); console.log(r); results.push(r); }
else results.push(...(await Promise.all(tests.map(one))));
// The account's publishing limit (posts in the last 24 h).
const ig = process.env.IG_USER_ID ?? "";
const lim = await fetch(`https://graph.facebook.com/v21.0/${ig}/content_publishing_limit?fields=config,quota_usage&access_token=${encodeURIComponent(process.env.META_ACCESS_TOKEN ?? "")}`);
console.log("publishing limit:", (await lim.text()).slice(0, 300));
console.log("\n==== Instagram test results ====");
for (const r of results) console.log(r);
