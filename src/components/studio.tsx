import { useEffect, useRef, useState, type FormEvent } from "react";
import { AdSlot } from "@/components/ad-slot";
import { adSlots } from "@/lib/ads";
import { otherResponse, rewriteSummary, summarizeLink, summarizeUpload } from "@/lib/media.functions";
import { countWords, formatTs } from "@/lib/media/text";
import type { JobResult, LengthMode, NotesResult } from "@/lib/media/types";

type Source = "link" | "file";
type ReplyView = "default" | "points" | "chapters" | "summary-only";

type Recent = {
  id: string;
  title: string;
  platformLabel: string;
  summary: string;
  at: number;
};

const RECENT_KEY = "shorthand.recent.v1";

export function Studio() {
  const [source, setSource] = useState<Source>("link");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<LengthMode>("words");
  const [words, setWords] = useState(180);
  const [percent, setPercent] = useState(15);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<JobResult | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState<NotesResult | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [view, setView] = useState<ReplyView>("default");
  const [recent, setRecent] = useState<Recent[]>([]);
  const [openRecent, setOpenRecent] = useState<string | null>(null);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const localUrlRef = useRef<string | null>(null);

  useEffect(() => {
    setRecent(readRecent());
  }, []);

  useEffect(() => {
    localUrlRef.current = localUrl;
  }, [localUrl]);

  useEffect(() => {
    return () => {
      if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
    };
  }, []);

  const amount = mode === "words" ? words : percent;
  const rail = Boolean(job && adSlots.rail.enabled);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotes(null);
    setNotesOpen(false);
    setView("default");
    setBusy(source === "file" ? "Listening, then writing the summary…" : "Reading the words and writing the summary…");
    try {
      const next = source === "file" ? await submitFile(file, mode, amount) : await summarizeLink({ data: { url, mode, amount } });
      if (source === "file" && file) {
        if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
        const objectUrl = URL.createObjectURL(file);
        localUrlRef.current = objectUrl;
        setLocalUrl(objectUrl);
      } else if (localUrlRef.current) {
        URL.revokeObjectURL(localUrlRef.current);
        localUrlRef.current = null;
        setLocalUrl(null);
      }
      setJob(next);
      if (next.summary) setRecent(remember(next));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  }

  async function onRewrite() {
    if (!job?.transcript) return;
    setError(null);
    setBusy("Rewriting the summary…");
    try {
      const written = await rewriteSummary({ data: { transcript: job.transcript, mode, amount } });
      const next = { ...job, summary: written.summary, targetWords: written.targetWords, notice: null };
      setJob(next);
      setRecent(remember(next));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  }

  async function onOther() {
    const opening = !notesOpen;
    setNotesOpen(opening);
    if (!opening || notes || !job?.transcript) return;
    setNotesError(null);
    setBusy("Writing the other response…");
    try {
      const next = await otherResponse({ data: { transcript: job.transcript, cues: job.cues } });
      setNotes(next);
      setView("points");
    } catch (err) {
      setNotesError(messageOf(err));
    } finally {
      setBusy(null);
    }
  }

  function startOver() {
    if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
    localUrlRef.current = null;
    setLocalUrl(null);
    setJob(null);
    setNotes(null);
    setNotesOpen(false);
    setView("default");
    setError(null);
  }

  function seek(sec: number) {
    if (mediaRef.current) {
      mediaRef.current.currentTime = sec;
      void mediaRef.current.play().catch(() => undefined);
      return;
    }
    const frame = document.getElementById("shorthand-frame") as HTMLIFrameElement | null;
    const win = frame?.contentWindow;
    if (!win || !job) return;
    if (job.platformLabel === "Vimeo") {
      win.postMessage(JSON.stringify({ method: "seekTo", value: sec }), "*");
      return;
    }
    if (job.platformLabel === "Dailymotion") {
      win.postMessage(JSON.stringify({ command: "seek", parameters: [sec] }), "*");
      return;
    }
    win.postMessage(JSON.stringify({ event: "listening" }), "*");
    win.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [sec, true] }), "*");
  }

  return (
    <main className="min-h-screen bg-paper text-ink">
      <div className={`mx-auto w-full px-5 py-8 sm:py-12 ${job ? "max-w-5xl" : "max-w-3xl"}`}>
        <header className="flex items-end justify-between gap-4">
          <div>
            <p className="font-serif text-3xl italic leading-none">Shorthand</p>
            {!job && (
              <p className="mt-3 max-w-md text-muted">
                Paste a link or a short recording. You get every word, then a summary as long as you ask.
              </p>
            )}
          </div>
          {job && (
            <button
              type="button"
              onClick={startOver}
              className="h-11 shrink-0 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
            >
              Start over
            </button>
          )}
        </header>

        {!job && (
          <form onSubmit={onSubmit} className="mt-8 space-y-6" aria-busy={Boolean(busy)}>
            <Segmented
              label="Where the video is"
              value={source}
              onChange={setSource}
              options={[
                { value: "link", label: "Link" },
                { value: "file", label: "Upload" },
              ]}
            />

            {source === "link" ? (
              <label className="block">
                <span className="text-sm font-medium">Link</span>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="YouTube, Vimeo, or a page with a video"
                  className="mt-2 h-12 w-full rounded-card border border-line bg-card px-4 text-ink outline-none"
                />
                <span className="mt-2 block text-sm text-muted">
                  A video link, a page that only embeds one, or a public audio file. The video stays where it is. If a
                  site won't share the words, upload a short recording.
                </span>
              </label>
            ) : (
              <label className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-card border border-dashed border-line bg-card px-4 py-6 text-center">
                <input
                  type="file"
                  required
                  accept="audio/*,video/*,.mp3,.wav,.m4a,.mp4,.webm,.mov,.ogg,.flac,.aac,.mkv,.opus"
                  className="sr-only"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
                <span className="font-medium">{file ? file.name : "Choose an audio or video file"}</span>
                <span className="mt-1 text-sm text-muted">Up to 4 MB. A full video works better as a link.</span>
              </label>
            )}

            <LengthFields
              mode={mode}
              words={words}
              percent={percent}
              onMode={setMode}
              onWords={setWords}
              onPercent={setPercent}
            />

            {error && <p className="text-sm text-copper">{error}</p>}
            {busy && <p className="text-sm text-muted">{busy}</p>}

            <button
              type="submit"
              disabled={Boolean(busy)}
              className="h-12 w-full rounded-full bg-copper px-6 font-semibold text-copper-ink disabled:opacity-50 sm:w-auto"
            >
              Write the summary
            </button>
          </form>
        )}

        {job && (
          <div className={rail ? "mt-8 lg:grid lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start lg:gap-8" : "mt-8"}>
            <article>
              <p className="text-sm text-muted">
                {job.platformLabel}
                {job.author ? ` · ${job.author}` : ""}
              </p>
              <h1 className="mt-1 font-serif text-3xl leading-tight">{job.title}</h1>

              <div className="mt-5">
                <Player
                  job={job}
                  localUrl={localUrl}
                  onMedia={(node) => {
                    mediaRef.current = node;
                  }}
                />
              </div>

              <div className="mt-8 max-w-2xl">
                <LengthFields
                  mode={mode}
                  words={words}
                  percent={percent}
                  onMode={setMode}
                  onWords={setWords}
                  onPercent={setPercent}
                />
                <div className="mt-3 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={onRewrite}
                    disabled={Boolean(busy) || !job.transcript}
                    className="h-11 text-sm font-medium text-copper disabled:opacity-50"
                  >
                    Rewrite
                  </button>
                  {busy && <p className="text-sm text-muted">{busy}</p>}
                  {error && <p className="text-sm text-copper">{error}</p>}
                </div>
              </div>

              {job.notice && <p className="mt-6 max-w-2xl border-l-2 border-copper pl-4 text-sm text-ink">{job.notice}</p>}

              {job.summary && (
                <section className="mt-8" aria-label="Summary">
                  <h2 className="font-serif text-lg italic text-muted">The short version</h2>
                  <Prose text={job.summary} />
                  <p className="mt-3 text-sm tabular-nums text-muted">
                    {countWords(job.summary)} words
                    {job.targetWords ? ` · asked for about ${job.targetWords}` : ""}
                  </p>
                  <button
                    type="button"
                    onClick={onOther}
                    className="mt-4 text-sm text-muted underline decoration-line underline-offset-4 hover:text-ink"
                  >
                    Other response
                  </button>
                  {notesOpen && (
                    <div className="mt-3">
                      <div className="flex flex-wrap gap-2" role="group" aria-label="Other response">
                        <ViewChip
                          label="Key points"
                          active={view === "points"}
                          onClick={() => setView(view === "points" ? "default" : "points")}
                        />
                        <ViewChip
                          label="Timestamps"
                          active={view === "chapters"}
                          onClick={() => setView(view === "chapters" ? "default" : "chapters")}
                        />
                        <ViewChip
                          label="Summary only"
                          active={view === "summary-only"}
                          onClick={() => setView(view === "summary-only" ? "default" : "summary-only")}
                        />
                      </div>
                      {notesError && <p className="mt-3 text-sm text-copper">{notesError}</p>}
                      {view === "points" && notes && <PointList points={notes.points} />}
                      {view === "chapters" && notes && <ChapterList chapters={notes.chapters} onSeek={seek} />}
                    </div>
                  )}
                </section>
              )}

              {view !== "summary-only" && job.transcript && (
                <>
                  <AdSlot place="band" />
                  <section className="mt-8" aria-label="Transcript">
                    <h2 className="font-serif text-lg italic text-muted">Every word</h2>
                    <p className="mt-1 text-sm tabular-nums text-muted">{countWords(job.transcript).toLocaleString()} words</p>
                    <ol className="mt-3 max-h-[32rem] overflow-y-auto pr-1">
                      {job.cues.map((cue, index) => (
                        <li key={`${cue.start}-${index}`}>
                          <button type="button" onClick={() => seek(cue.start)} className="flex min-h-11 w-full gap-4 py-2 text-left">
                            <span className="w-14 shrink-0 tabular-nums text-sm text-muted">{formatTs(cue.start)}</span>
                            <span className="text-pretty">{cue.text}</span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  </section>
                </>
              )}
            </article>
            {job && <AdSlot place="rail" />}
          </div>
        )}

        {!job && recent.length > 0 && (
          <section className="mt-12" aria-label="Recent summaries">
            <div className="flex items-baseline justify-between">
              <h2 className="font-serif text-lg italic text-muted">On this browser</h2>
              <button
                type="button"
                className="text-sm text-muted underline-offset-4 hover:underline"
                onClick={() => {
                  localStorage.removeItem(RECENT_KEY);
                  setRecent([]);
                }}
              >
                Clear
              </button>
            </div>
            <ul className="mt-3 divide-y divide-line border-y border-line">
              {recent.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="flex w-full flex-col gap-1 py-3 text-left"
                    onClick={() => setOpenRecent(openRecent === item.id ? null : item.id)}
                  >
                    <span className="text-sm text-muted">{item.platformLabel}</span>
                    <span className="font-medium">{item.title}</span>
                    {openRecent === item.id && <span className="mt-2 text-pretty text-sm leading-6">{item.summary}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}

function submitFile(file: File | null, mode: LengthMode, amount: number) {
  if (!file) throw new Error("Choose an audio or video file.");
  const data = new FormData();
  data.set("file", file);
  data.set("mode", mode);
  data.set("amount", String(amount));
  return summarizeUpload({ data });
}

function Player({
  job,
  localUrl,
  onMedia,
}: {
  job: JobResult;
  localUrl: string | null;
  onMedia: (node: HTMLMediaElement | null) => void;
}) {
  if (job.embedUrl) {
    return (
      <div className="overflow-hidden rounded-card border border-line bg-ink">
        <iframe
          id="shorthand-frame"
          src={job.embedUrl}
          title={job.title}
          className="aspect-video w-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
        />
      </div>
    );
  }
  const src = localUrl || job.mediaUrl;
  if (src) {
    return job.mediaKind === "audio" ? (
      <audio ref={onMedia} src={src} controls className="w-full" />
    ) : (
      <video ref={onMedia} src={src} controls playsInline className="aspect-video w-full rounded-card bg-ink" />
    );
  }
  if (!job.sourceUrl) return null;
  return (
    <a href={job.sourceUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-card border border-line bg-card">
      {job.thumbnail && <img src={job.thumbnail} alt="" className="aspect-video w-full object-cover" />}
      <span className="block px-4 py-3 text-sm font-medium">Open on {job.platformLabel}</span>
    </a>
  );
}

function LengthFields({
  mode,
  words,
  percent,
  onMode,
  onWords,
  onPercent,
}: {
  mode: LengthMode;
  words: number;
  percent: number;
  onMode: (mode: LengthMode) => void;
  onWords: (value: number) => void;
  onPercent: (value: number) => void;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">Summary length</legend>
      <div className="mt-2">
        <Segmented
          label="How to measure the summary"
          value={mode}
          onChange={onMode}
          options={[
            { value: "words", label: "Word limit" },
            { value: "percent", label: "Share of the video" },
          ]}
        />
      </div>
      {mode === "words" ? (
        <label className="mt-3 block">
          <span className="sr-only">Word limit</span>
          <input
            type="number"
            min={40}
            max={800}
            value={words}
            onChange={(event) => onWords(Number(event.target.value))}
            className="h-12 w-full rounded-card border border-line bg-card px-4 tabular-nums outline-none sm:w-40"
          />
          <span className="mt-2 block text-sm text-muted">No more than {words || 0} words.</span>
        </label>
      ) : (
        <label className="mt-3 block">
          <span className="sr-only">Share of the spoken words</span>
          <input
            type="range"
            min={5}
            max={40}
            step={5}
            value={percent}
            onChange={(event) => onPercent(Number(event.target.value))}
            className="w-full"
          />
          <span className="mt-1 block text-sm text-muted">About {percent}% of the words that were spoken.</span>
        </label>
      )}
    </fieldset>
  );
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 rounded-full border border-line bg-card p-1">
      {options.map((option) => {
        const on = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(option.value)}
            className={`h-11 rounded-full px-3 text-sm font-medium ${on ? "bg-copper text-copper-ink" : "text-muted"}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ViewChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`h-10 rounded-full border px-3 text-sm ${active ? "border-copper bg-copper text-copper-ink" : "border-line bg-card text-ink"}`}
    >
      {label}
    </button>
  );
}

function Prose({ text }: { text: string }) {
  const parts = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    <div className="mt-3 max-w-2xl space-y-4 font-serif text-lg leading-8">
      {(parts.length ? parts : [text]).map((part, index) => (
        <p key={index}>{part}</p>
      ))}
    </div>
  );
}

function PointList({ points }: { points: string[] }) {
  if (!points.length) return <p className="mt-3 text-sm text-muted">No key points came back.</p>;
  return (
    <ul className="mt-4 max-w-2xl space-y-3">
      {points.map((point, index) => (
        <li key={index} className="border-l-2 border-line pl-4 text-pretty">
          {point}
        </li>
      ))}
    </ul>
  );
}

function ChapterList({ chapters, onSeek }: { chapters: NotesResult["chapters"]; onSeek: (sec: number) => void }) {
  if (!chapters.length) return <p className="mt-3 text-sm text-muted">No timestamps came back.</p>;
  return (
    <ol className="mt-4 max-w-2xl">
      {chapters.map((chapter, index) => (
        <li key={`${chapter.start}-${index}`}>
          <button type="button" onClick={() => onSeek(chapter.start)} className="flex min-h-11 w-full gap-4 py-2 text-left">
            <span className="w-14 shrink-0 tabular-nums text-sm text-muted">{formatTs(chapter.start)}</span>
            <span>
              <span className="block font-medium">{chapter.title}</span>
              {chapter.detail && <span className="mt-1 block text-sm text-pretty text-muted">{chapter.detail}</span>}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Try again.";
}

function readRecent(): Recent[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecent).slice(0, 6);
  } catch {
    return [];
  }
}

function remember(job: JobResult): Recent[] {
  if (!job.summary) return readRecent();
  const next: Recent[] = [
    { id: `${Date.now()}`, title: job.title, platformLabel: job.platformLabel, summary: job.summary, at: Date.now() },
    ...readRecent(),
  ].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}

function isRecent(value: unknown): value is Recent {
  if (!value || typeof value !== "object") return false;
  const row = value as Recent;
  return typeof row.id === "string" && typeof row.title === "string" && typeof row.summary === "string";
}
