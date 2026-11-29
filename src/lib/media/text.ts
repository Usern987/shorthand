import type { Cue, LengthMode } from "./types";

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Word budget for a summary. Percent mode floors short pieces at 40 unless the transcript is shorter. */
export function targetWordCount(mode: LengthMode, amount: number, transcriptWords: number): number {
  if (transcriptWords <= 0) return 0;
  const ceiling = Math.min(1200, transcriptWords);
  if (mode === "words") return clamp(Math.round(amount), 20, ceiling);
  const pct = clamp(amount, 5, 60);
  const raw = Math.round((transcriptWords * pct) / 100);
  const floored = Math.max(raw, Math.min(40, transcriptWords));
  return clamp(floored, 1, ceiling);
}

export function formatTs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const rs = String(r).padStart(2, "0");
  if (h) return `${h}:${String(m).padStart(2, "0")}:${rs}`;
  return `${m}:${rs}`;
}

export function readableCues(cues: Cue[]): Cue[] {
  const clean = cues
    .map((cue) => ({ start: cue.start, text: cue.text.replace(/\s+/g, " ").trim() }))
    .filter((cue) => cue.text && cue.text !== "[Music]" && cue.text !== "[Applause]");
  if (clean.length < 2) return clean;
  const avg = clean.reduce((n, cue) => n + cue.text.length, 0) / clean.length;
  if (avg > 80) return clean;
  const out: Cue[] = [];
  let buf: Cue | null = null;
  for (const cue of clean) {
    if (!buf) {
      buf = { ...cue };
      continue;
    }
    if (`${buf.text} ${cue.text}`.length < 140) buf.text = `${buf.text} ${cue.text}`;
    else {
      out.push(buf);
      buf = { ...cue };
    }
  }
  if (buf) out.push(buf);
  return out;
}

export function transcriptFromCues(cues: Cue[]): string {
  return cues
    .map((cue) => cue.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fitTranscript(text: string, max = 48000): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.45);
  const mid = Math.floor(max * 0.2);
  const tail = max - head - mid - 80;
  const midStart = Math.max(0, Math.floor((text.length - mid) / 2));
  return [
    text.slice(0, head),
    "\n\n[…middle of the recording…]\n\n",
    text.slice(midStart, midStart + mid),
    "\n\n[…later in the recording…]\n\n",
    text.slice(-tail),
  ].join("");
}

export function decodeEntities(value: string): string {
  let text = value;
  for (let pass = 0; pass < 2; pass++) {
    const next = text
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;/g, "'")
      .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)));
    if (next === text) break;
    text = next;
  }
  return text.replace(/<[^>]+>/g, "");
}

export function parseCaptionBody(body: string): Cue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) return parseJson3(trimmed);
  if (trimmed.includes("<text")) return parseXml(trimmed);
  if (trimmed.startsWith("WEBVTT") || trimmed.includes("-->")) return parseVtt(trimmed);
  return [];
}

function parseJson3(body: string): Cue[] {
  let data: { events?: { tStartMs?: number; segs?: { utf8?: string }[] }[] };
  try {
    data = JSON.parse(body) as typeof data;
  } catch {
    return [];
  }
  const cues: Cue[] = [];
  for (const event of data.events ?? []) {
    const text = (event.segs ?? [])
      .map((seg) => seg.utf8 ?? "")
      .join("")
      .replace(/\n/g, " ")
      .trim();
    if (!text) continue;
    cues.push({ start: (event.tStartMs ?? 0) / 1000, text });
  }
  return cues;
}

function parseXml(body: string): Cue[] {
  const cues: Cue[] = [];
  for (const match of body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const start = Number(/start="([^"]+)"/.exec(match[1] ?? "")?.[1] ?? 0);
    const text = decodeEntities(match[2] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) cues.push({ start: Number.isFinite(start) ? start : 0, text });
  }
  return cues;
}

function parseVtt(body: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = body.replace(/\r/g, "").split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line && !line.startsWith("WEBVTT") && !line.startsWith("NOTE"));
    const timing = lines.find((line) => line.includes("-->"));
    if (!timing) continue;
    const start = vttTime(timing.split("-->")[0] ?? "");
    const text = decodeEntities(
      lines
        .filter((line) => !line.includes("-->") && !/^\d+$/.test(line))
        .join(" "),
    ).trim();
    if (text) cues.push({ start, text });
  }
  return cues;
}

function vttTime(value: string): number {
  const parts = value.trim().split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number(value) || 0;
}

export function cuesFromWords(words: { text?: string; start?: number }[]): Cue[] {
  const cues: Cue[] = [];
  let buf: string[] = [];
  let start = 0;
  const flush = () => {
    const text = buf.join(" ").replace(/\s+/g, " ").trim();
    if (text) cues.push({ start, text });
    buf = [];
  };
  for (const word of words) {
    const token = (word.text ?? "").trim();
    if (!token) continue;
    if (!buf.length) start = word.start ?? 0;
    buf.push(token);
    const joined = buf.join(" ");
    if (joined.length > 110 || /[.!?]["']?$/.test(token)) flush();
  }
  flush();
  return cues;
}
