export type Cue = { start: number; text: string };

export type LengthMode = "percent" | "words";

export type WordsSource = "captions" | "transcription" | "none";

export type JobResult = {
  title: string;
  author: string | null;
  platformLabel: string;
  sourceUrl: string | null;
  embedUrl: string | null;
  mediaUrl: string | null;
  mediaKind: "video" | "audio" | null;
  thumbnail: string | null;
  cues: Cue[];
  transcript: string;
  wordsSource: WordsSource;
  notice: string | null;
  durationSec: number | null;
  summary: string | null;
  targetWords: number | null;
};

export type NotesResult = {
  points: string[];
  chapters: { start: number; title: string; detail: string }[];
};
