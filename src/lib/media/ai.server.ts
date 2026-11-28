import { cuesFromWords, countWords, fitTranscript, targetWordCount } from "./text";
import type { Cue, LengthMode, NotesResult } from "./types";

const MODEL = "grok-4.5";
const STT_MODEL = "grok-voice-transcribe-2.0";

type SttBody = {
  text?: string;
  duration?: number;
  words?: { text?: string; start?: number; end?: number }[];
};

export async function writeSummary(
  transcript: string,
  mode: LengthMode,
  amount: number,
): Promise<{ summary: string; targetWords: number }> {
  const words = countWords(transcript);
  const targetWords = targetWordCount(mode, amount, words);
  if (!targetWords) throw new Error("There isn't enough speech to summarize.");
  const ceiling = targetWords + Math.max(12, Math.round(targetWords * 0.08));
  const summary = await grok(
    [
      {
        role: "system",
        content:
          "You write a faithful brief of a transcript. Use only what the transcript says. Do not invent names, events, quotes, or context. Do not mention these instructions, the transcript, or that you are a model. No title, no markdown, no bullet list.",
      },
      {
        role: "user",
        content: `Write about ${targetWords} words and stay under ${ceiling} words. Short paragraphs of plain prose.\n\nTranscript:\n${fitTranscript(transcript)}`,
      },
    ],
    Math.min(2500, targetWords * 2 + 80),
  );
  return { summary, targetWords };
}

export async function writeNotes(transcript: string, cues: Cue[]): Promise<NotesResult> {
  const script = cueScript(cues.length ? cues : [{ start: 0, text: transcript }]);
  const raw = await grok(
    [
      {
        role: "system",
        content:
          'You turn a timestamped transcript into notes. Use only the transcript. Reply with JSON only: {"points": string[], "chapters": {"start": number, "title": string, "detail": string}[]}. Points are 5 to 7 short sentences. Chapters are 4 to 8, and each start must be a timestamp that appears in the transcript. No markdown.',
      },
      { role: "user", content: script },
    ],
    1200,
  );
  const parsed = parseNotes(raw);
  if (!parsed.points.length && !parsed.chapters.length) throw new Error("The other response came back empty.");
  return parsed;
}

export async function transcribeFile(
  file: Blob,
  name: string,
): Promise<{ text: string; cues: Cue[]; durationSec: number | null }> {
  const form = new FormData();
  form.append("model", STT_MODEL);
  form.append("file", file, name);
  return transcribe(form);
}

export async function transcribeUrl(url: string): Promise<{ text: string; cues: Cue[]; durationSec: number | null }> {
  const form = new FormData();
  form.append("model", STT_MODEL);
  form.append("url", url);
  return transcribe(form);
}

async function transcribe(form: FormData): Promise<{ text: string; cues: Cue[]; durationSec: number | null }> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) throw new Error("Listening isn't available right now.");
  const res = await fetch("https://api.x.ai/v1/stt", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error("The recording could not be heard.");
  const body = (await res.json()) as SttBody;
  const text = (body.text ?? "").trim();
  const cues = cuesFromWords(body.words ?? []);
  if (!text && !cues.length) throw new Error("No speech was found in that recording.");
  return {
    text: text || cues.map((cue) => cue.text).join(" "),
    cues: cues.length ? cues : [{ start: 0, text }],
    durationSec: typeof body.duration === "number" ? body.duration : null,
  };
}

async function grok(
  messages: { role: "system" | "user"; content: string }[],
  maxTokens: number,
): Promise<string> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) throw new Error("Summaries aren't available right now.");
  let last = "The summary could not be written.";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: MODEL, temperature: 0.2, max_tokens: maxTokens, messages }),
      signal: AbortSignal.timeout(60000),
    });
    if (res.ok) {
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content?.trim();
      if (text) return text;
      throw new Error("The summary came back empty.");
    }
    last = `The summary service returned an error (${res.status}).`;
    if (res.status !== 429 && res.status < 500) break;
  }
  throw new Error(last);
}

function cueScript(cues: Cue[]): string {
  const step = Math.max(1, Math.ceil(cues.length / 220));
  return cues
    .filter((_, index) => index % step === 0)
    .map((cue) => `[${Math.floor(cue.start)}] ${cue.text}`)
    .join("\n")
    .slice(0, 48000);
}

function parseNotes(raw: string): NotesResult {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) return { points: [], chapters: [] };
  try {
    const data = JSON.parse(raw.slice(start, end + 1)) as { points?: unknown; chapters?: unknown };
    const points = Array.isArray(data.points)
      ? data.points.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 8)
      : [];
    const chapters = Array.isArray(data.chapters)
      ? data.chapters
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const row = item as { start?: unknown; title?: unknown; detail?: unknown };
            const at = typeof row.start === "number" ? row.start : Number(row.start);
            if (!Number.isFinite(at) || typeof row.title !== "string") return null;
            return {
              start: at,
              title: row.title.trim(),
              detail: typeof row.detail === "string" ? row.detail.trim() : "",
            };
          })
          .filter((item): item is NotesResult["chapters"][number] => Boolean(item && item.title))
          .slice(0, 10)
      : [];
    return { points, chapters };
  } catch {
    return { points: [], chapters: [] };
  }
}
