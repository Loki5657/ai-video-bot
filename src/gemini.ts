import { spawn } from "node:child_process";
import { z } from "zod";

const API = "https://generativelanguage.googleapis.com/v1beta/models";

let used = 0;
let cap = 12;

export const setCallCap = (n: number): void => {
  cap = n;
};
export const callsUsed = (): number => used;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Which model provider to use: "claude" runs the Claude Code CLI on your Claude subscription
// (needs CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`); "gemini" uses the Gemini API.
const provider = (): "claude" | "gemini" =>
  (process.env.LLM_PROVIDER ?? (process.env.CLAUDE_CODE_OAUTH_TOKEN ? "claude" : "gemini")).trim().toLowerCase() ===
  "claude"
    ? "claude"
    : "gemini";

export const providerName = (): string =>
  provider() === "claude" ? `Claude (${process.env.CLAUDE_MODEL?.trim() || "opus"})` : `Gemini (${process.env.GEMINI_MODEL?.trim()})`;

interface CliResult {
  ok: boolean;
  text: string;
}

function runClaudeCli(prompt: string, system: string | undefined): Promise<CliResult> {
  const args = [
    "-p",
    "--output-format", "json",
    "--model", process.env.CLAUDE_MODEL?.trim() || "opus",
    "--tools", "", // no file, shell or web access: text in, text out
    "--strict-mcp-config",
    "--no-session-persistence",
    "--system-prompt",
    `${system ?? "You are a careful assistant."}\n\nReply with ONLY the requested JSON. No prose, no code fences.`,
  ];
  return new Promise((resolve) => {
    const child = spawn("claude", args, { stdio: ["pipe", "pipe", "pipe"], timeout: 600_000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) =>
      resolve({ ok: false, text: `could not start the claude CLI (${e.message}). Install it with: npm i -g @anthropic-ai/claude-code` }),
    );
    child.on("close", (code) => {
      try {
        const r = JSON.parse(out) as { is_error?: boolean; result?: string; subtype?: string; total_cost_usd?: number;
          usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
        // How much of the Claude plan the bot uses, so we know how much to keep free for it.
        const u = r.usage ?? {};
        const tin = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        console.log(`    Claude call: ${tin} in / ${u.output_tokens ?? 0} out tokens (~$${(r.total_cost_usd ?? 0).toFixed(3)} at API prices)`);
        if (!r.is_error && r.result) return resolve({ ok: true, text: r.result });
        resolve({ ok: false, text: `${r.subtype ?? "error"}: ${(r.result ?? err).slice(0, 300)}` });
      } catch {
        resolve({ ok: false, text: `exit ${code}: ${(err || out).slice(0, 300)}` });
      }
    });
    child.stdin.end(prompt);
  });
}

async function claudeCall(prompt: string, system: string | undefined): Promise<string> {
  const MAX_ATTEMPTS = 4;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (used >= cap) {
      throw new Error(`Model call cap reached (${cap} per run). Raise maxGeminiCallsPerRun if your quota allows.`);
    }
    const r = await runClaudeCli(prompt, system);
    if (r.ok) {
      used++;
      return r.text;
    }
    // The Claude plan's session/weekly limit (shared with the owner's own Claude use): waiting will not help. The owner
    // does NOT want Gemini scripts (Dec 5 2026): stop with a clear message. The Claude plan is kept free for the bot.
    if (/hit your (weekly|session|usage|daily)? ?limit|usage limit|rate limit reached|limit · resets/i.test(r.text)) {
      throw new Error(`Claude plan limit reached, no video made (no Gemini, owner's choice): ${r.text.slice(0, 160)}`);
    }
    if (attempt === MAX_ATTEMPTS - 1) throw new Error(`Claude CLI failed: ${r.text}`);
    const wait = Math.min(10_000 * 2 ** attempt, 60_000);
    console.warn(`  ! Claude CLI failed (${r.text.slice(0, 120)}), retrying in ${wait / 1000}s...`);
    await sleep(wait);
  }
  throw new Error("Unreachable");
}

async function rawCall(prompt: string, system: string | undefined, temperature: number): Promise<string> {
  if (provider() === "claude") return claudeCall(prompt, system);
  const key = process.env.GEMINI_API_KEY;
  // Accept "models/xyz", surrounding quotes or stray whitespace when the ID is pasted from AI Studio.
  const model = process.env.GEMINI_MODEL?.trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^models\//, "");
  if (!key) throw new Error("GEMINI_API_KEY is missing. Add it to your .env file.");
  if (!model) {
    throw new Error("GEMINI_MODEL is missing. Copy the exact model ID from Google AI Studio into .env.");
  }

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", temperature },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const MAX_ATTEMPTS = 6;
  const backoff = (attempt: number) => Math.min(5000 * 2 ** attempt, 60_000) + Math.random() * 1000;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (used >= cap) {
      throw new Error(`Gemini call cap reached (${cap} per run). Raise maxGeminiCallsPerRun if your quota allows.`);
    }
    let res: Response;
    try {
      res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(240_000),
      });
    } catch (e) {
      // Timeouts and network errors are usually temporary: retry them like a 503.
      if (attempt === MAX_ATTEMPTS - 1) throw e;
      const wait = backoff(attempt);
      console.warn(`  ! Gemini request failed (${(e as Error).message}), retrying in ${Math.round(wait / 1000)}s...`);
      await sleep(wait);
      continue;
    }

    if (res.ok) {
      used++; // only successful calls count toward the per-run cap
      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      if (!text) throw new Error("Gemini returned no text: " + JSON.stringify(data).slice(0, 300));
      return text;
    }

    const errText = (await res.text()).slice(0, 300);
    const retryable = [429, 500, 503].includes(res.status);
    if (!retryable || attempt === MAX_ATTEMPTS - 1) throw new Error(`Gemini error ${res.status}: ${errText}`);
    const wait = backoff(attempt);
    console.warn(`  ! Gemini ${res.status}, retrying in ${Math.round(wait / 1000)}s...`);
    await sleep(wait);
  }
  throw new Error("Unreachable");
}

export async function geminiJson<T>(
  prompt: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  opts: { system?: string; temperature?: number } = {},
): Promise<T> {
  let lastError = "";
  for (let i = 0; i < 2; i++) {
    const p = i === 0 ? prompt : `${prompt}\n\nYour previous answer was invalid: ${lastError}\nReturn ONLY the corrected JSON.`;
    const text = await rawCall(p, opts.system, opts.temperature ?? 0.6);
    try {
      const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
      return schema.parse(JSON.parse(cleaned));
    } catch (e) {
      lastError = (e as Error).message.slice(0, 400);
    }
  }
  throw new Error("Gemini output failed validation twice: " + lastError);
}
