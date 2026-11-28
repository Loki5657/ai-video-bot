import { z } from "zod";

const API = "https://generativelanguage.googleapis.com/v1beta/models";

let used = 0;
let cap = 12;

export const setCallCap = (n: number): void => {
  cap = n;
};
export const callsUsed = (): number => used;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rawCall(prompt: string, system: string | undefined, temperature: number): Promise<string> {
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

  for (let attempt = 0; attempt < 4; attempt++) {
    if (used >= cap) {
      throw new Error(`Gemini call cap reached (${cap} per run). Raise maxGeminiCallsPerRun if your quota allows.`);
    }
    used++;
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
      if (attempt === 3) throw e;
      const wait = 2000 * 2 ** attempt + Math.random() * 1000;
      console.warn(`  ! Gemini request failed (${(e as Error).message}), retrying in ${Math.round(wait / 1000)}s...`);
      await sleep(wait);
      continue;
    }

    if (res.ok) {
      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      if (!text) throw new Error("Gemini returned no text: " + JSON.stringify(data).slice(0, 300));
      return text;
    }

    const errText = (await res.text()).slice(0, 300);
    const retryable = [429, 500, 503].includes(res.status);
    if (!retryable || attempt === 3) throw new Error(`Gemini error ${res.status}: ${errText}`);
    const wait = 2000 * 2 ** attempt + Math.random() * 1000;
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
