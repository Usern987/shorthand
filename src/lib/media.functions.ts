import { createServerFn } from "@tanstack/react-start";
import type { Cue, JobResult, LengthMode, NotesResult } from "./media/types";

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

function readLength(mode: unknown, amount: unknown): { mode: LengthMode; amount: number } {
  if (mode !== "percent" && mode !== "words") throw new Error("Choose how long the summary should be.");
  const value = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(value)) throw new Error("Enter a length.");
  if (mode === "percent" && (value < 5 || value > 60)) throw new Error("Use a share between 5% and 60%.");
  if (mode === "words" && (value < 20 || value > 1200)) throw new Error("Use a word limit between 20 and 1,200.");
  return { mode, amount: value };
}

async function finish(
  prepared: Omit<JobResult, "summary" | "targetWords">,
  mode: LengthMode,
  amount: number,
): Promise<JobResult> {
  if (!prepared.transcript.trim()) return { ...prepared, summary: null, targetWords: null };
  const { writeSummary } = await import("./media/ai.server");
  try {
    const written = await writeSummary(prepared.transcript, mode, amount);
    return { ...prepared, summary: written.summary, targetWords: written.targetWords };
  } catch (err) {
    const message = err instanceof Error ? err.message : "The summary could not be written.";
    return {
      ...prepared,
      summary: null,
      targetWords: null,
      notice: prepared.notice ? `${prepared.notice} ${message}` : message,
    };
  }
}

export const summarizeLink = createServerFn({ method: "POST" })
  .validator((input: { url: string; mode: LengthMode; amount: number }) => {
    if (!input || typeof input.url !== "string" || !input.url.trim()) throw new Error("Paste a link.");
    return { url: input.url.trim(), ...readLength(input.mode, input.amount) };
  })
  .handler(async ({ data }): Promise<JobResult> => {
    const { resolveLink } = await import("./media/resolve.server");
    return finish(await resolveLink(data.url), data.mode, data.amount);
  });

export const summarizeUpload = createServerFn({ method: "POST" })
  .validator((input: FormData) => {
    const file = input.get("file");
    if (!(file instanceof File)) throw new Error("Choose an audio or video file.");
    if (file.size <= 0) throw new Error("That file is empty.");
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new Error("This file is over 4 MB. Use a shorter recording, or paste a link to the full video.");
    }
    const typeOk = file.type.startsWith("audio/") || file.type.startsWith("video/") || file.type === "";
    const nameOk = /\.(mp3|wav|m4a|mp4|webm|mov|ogg|flac|aac|mkv|opus)$/i.test(file.name);
    if (!typeOk && !nameOk) throw new Error("Use an audio or video file.");
    return { file, ...readLength(input.get("mode"), input.get("amount")) };
  })
  .handler(async ({ data }): Promise<JobResult> => {
    const { transcribeFile, writeSummary } = await import("./media/ai.server");
    const kind = data.file.type.startsWith("audio/") ? "audio" : "video";
    const heard = await transcribeFile(data.file, data.file.name || "upload");
    const title = (data.file.name || "Recording").replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ");
    const base: Omit<JobResult, "summary" | "targetWords" | "notice"> = {
      title,
      author: null,
      platformLabel: kind === "audio" ? "Uploaded audio" : "Uploaded video",
      sourceUrl: null,
      embedUrl: null,
      mediaUrl: null,
      mediaKind: kind,
      thumbnail: null,
      cues: heard.cues,
      transcript: heard.text,
      wordsSource: "transcription",
      durationSec: heard.durationSec,
    };
    try {
      const written = await writeSummary(heard.text, data.mode, data.amount);
      return { ...base, notice: null, summary: written.summary, targetWords: written.targetWords };
    } catch (err) {
      return {
        ...base,
        notice: err instanceof Error ? err.message : "The summary could not be written.",
        summary: null,
        targetWords: null,
      };
    }
  });

export const rewriteSummary = createServerFn({ method: "POST" })
  .validator((input: { transcript: string; mode: LengthMode; amount: number }) => {
    if (!input || typeof input.transcript !== "string" || input.transcript.trim().length < 10) {
      throw new Error("There's no transcript to rewrite.");
    }
    if (input.transcript.length > 200_000) throw new Error("That transcript is too long to rewrite in one pass.");
    return { transcript: input.transcript, ...readLength(input.mode, input.amount) };
  })
  .handler(async ({ data }) => {
    const { writeSummary } = await import("./media/ai.server");
    return writeSummary(data.transcript, data.mode, data.amount);
  });

export const otherResponse = createServerFn({ method: "POST" })
  .validator((input: { transcript: string; cues: Cue[] }) => {
    if (!input || typeof input.transcript !== "string" || !input.transcript.trim()) {
      throw new Error("There's no transcript for another response.");
    }
    const cues = Array.isArray(input.cues)
      ? input.cues.filter((cue) => cue && typeof cue.text === "string" && typeof cue.start === "number").slice(0, 800)
      : [];
    return { transcript: input.transcript.slice(0, 200_000), cues };
  })
  .handler(async ({ data }): Promise<NotesResult> => {
    const { writeNotes } = await import("./media/ai.server");
    return writeNotes(data.transcript, data.cues);
  });
