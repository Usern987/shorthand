import { transcribeUrl } from "./ai.server";
import { fetchJson, fetchPublic, fetchText } from "./http.server";
import { parseCaptionBody, readableCues, transcriptFromCues } from "./text";
import type { Cue, JobResult } from "./types";
import {
  assertPublicUrl,
  classify,
  dailymotionId,
  loomId,
  safeEmbed,
  vimeoId,
  type Platform,
} from "./url";
import { loadYoutube } from "./youtube.server";

const NO_WORDS = "The words for this one aren't available. Upload a short recording if you have the file.";
const LOCKED = "That service doesn't share the words of a video. Upload a file you have the right to use.";
const MAX_REMOTE_BYTES = 80_000_000;

const empty = {
  author: null,
  embedUrl: null,
  mediaUrl: null,
  mediaKind: null,
  thumbnail: null,
  cues: [] as Cue[],
  transcript: "",
  wordsSource: "none" as const,
  durationSec: null,
  summary: null,
  targetWords: null,
};

export async function resolveLink(raw: string, depth = 0): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const url = assertPublicUrl(raw);
  const platform = classify(url);
  if (platform === "page") return fromPage(url, depth);
  return fromPlatform(url, platform);
}

async function fromPlatform(url: URL, platform: Platform): Promise<Omit<JobResult, "summary" | "targetWords">> {
  switch (platform) {
    case "youtube":
      return fromYoutube(url);
    case "vimeo":
      return fromVimeo(url);
    case "dailymotion":
      return fromDailymotion(url);
    case "loom":
      return fromLoom(url);
    case "direct":
      return fromDirect(url.toString(), null);
    case "tiktok":
      return social(url, "TikTok", `https://www.tiktok.com/oembed?url=${encodeURIComponent(url.toString())}`);
    case "x":
      return social(url, "X", `https://publish.twitter.com/oembed?url=${encodeURIComponent(url.toString())}`);
    case "instagram":
      return card(url, "Instagram", "Instagram post", NO_WORDS);
    case "twitch":
      return card(url, "Twitch", "Twitch video", NO_WORDS);
    case "locked":
      return card(url, "Locked stream", "This title stays on its own service", LOCKED);
    default:
      return fromPage(url, 0);
  }
}

async function fromYoutube(url: URL): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const video = await loadYoutube(url);
  const notice = video.transcript
    ? null
    : video.blockedReason
      ? `${video.blockedReason} ${NO_WORDS}`
      : `This video has no captions we can read. ${NO_WORDS}`;
  return {
    ...empty,
    title: video.title,
    author: video.author,
    platformLabel: "YouTube",
    sourceUrl: url.toString(),
    embedUrl: video.embedUrl,
    thumbnail: video.thumbnail,
    cues: video.cues,
    transcript: video.transcript,
    wordsSource: video.transcript ? "captions" : "none",
    notice,
    durationSec: video.durationSec,
    mediaKind: "video",
  };
}

async function fromVimeo(url: URL): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const id = vimeoId(url);
  if (!id) throw new Error("That Vimeo link doesn't point at one video.");
  let title = "Vimeo video";
  let author: string | null = null;
  let thumbnail: string | null = null;
  try {
    const oembed = await fetchJson<{ title?: string; author_name?: string; thumbnail_url?: string }>(
      `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(`https://vimeo.com/${id}`)}`,
    );
    title = oembed.title?.trim() || title;
    author = oembed.author_name ?? null;
    thumbnail = oembed.thumbnail_url ?? null;
  } catch {
    /* the embed can still stand without oEmbed */
  }
  const cues = await vimeoCues(id);
  let heard: { text: string; cues: Cue[]; durationSec: number | null } | null = null;
  if (!cues.length) {
    const file = await vimeoFile(id);
    if (file) {
      try {
        heard = await transcribeUrl(file);
      } catch {
        heard = null;
      }
    }
  }
  const transcript = cues.length ? transcriptFromCues(cues) : (heard?.text ?? "");
  return {
    ...empty,
    title,
    author,
    platformLabel: "Vimeo",
    sourceUrl: url.toString(),
    embedUrl: safeEmbed(`https://player.vimeo.com/video/${id}`),
    thumbnail,
    cues: cues.length ? cues : (heard?.cues ?? []),
    transcript,
    wordsSource: cues.length ? "captions" : heard ? "transcription" : "none",
    notice: transcript ? null : `Vimeo didn't share captions for this video. ${NO_WORDS}`,
    durationSec: heard?.durationSec ?? null,
    mediaKind: "video",
  };
}

async function vimeoCues(id: string): Promise<Cue[]> {
  try {
    const config = await fetchJson<unknown>(`https://player.vimeo.com/video/${id}/config`);
    const urls = collectUrls(config).filter((item) => /texttrack|subtitle|caption|\.vtt/i.test(item));
    for (const track of urls) {
      const cues = await cuesFromRemote(track);
      if (cues.length) return cues;
    }
  } catch {
    return [];
  }
  return [];
}

async function vimeoFile(id: string): Promise<string | null> {
  try {
    const config = await fetchJson<unknown>(`https://player.vimeo.com/video/${id}/config`);
    return collectUrls(config).find((item) => /\.mp4(\?|$)/i.test(item)) ?? null;
  } catch {
    return null;
  }
}

async function fromDailymotion(url: URL): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const id = dailymotionId(url);
  if (!id) throw new Error("That Dailymotion link doesn't point at one video.");
  let title = "Dailymotion video";
  let thumbnail: string | null = null;
  let durationSec: number | null = null;
  let cues: Cue[] = [];
  try {
    const meta = await fetchJson<{
      title?: string;
      duration?: number;
      thumbnails?: Record<string, string>;
      subtitles?: unknown;
    }>(`https://www.dailymotion.com/player/metadata/video/${id}`);
    title = meta.title?.trim() || title;
    durationSec = typeof meta.duration === "number" ? meta.duration : null;
    const thumbs = meta.thumbnails ? Object.values(meta.thumbnails).filter((item) => typeof item === "string") : [];
    thumbnail = thumbs.at(-1) ?? null;
    for (const track of collectUrls(meta.subtitles)) {
      cues = await cuesFromRemote(track);
      if (cues.length) break;
    }
  } catch {
    /* embed still works */
  }
  return {
    ...empty,
    title,
    platformLabel: "Dailymotion",
    sourceUrl: url.toString(),
    embedUrl: safeEmbed(`https://www.dailymotion.com/embed/video/${id}?api=1`),
    thumbnail,
    cues,
    transcript: transcriptFromCues(cues),
    wordsSource: cues.length ? "captions" : "none",
    notice: cues.length ? null : `Dailymotion didn't share captions for this video. ${NO_WORDS}`,
    durationSec,
    mediaKind: "video",
  };
}

async function fromLoom(url: URL): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const id = loomId(url);
  if (!id) throw new Error("That Loom link doesn't point at one video.");
  let title = "Loom video";
  let file: string | null = null;
  try {
    const page = await fetchText(url.toString());
    const heading = /<title>([^<]+)<\/title>/i.exec(page.text)?.[1];
    if (heading) title = decodeHtml(heading).replace(/\s+[|–-]\s+Loom$/, "").trim() || title;
    const matches = [...page.text.matchAll(/https:\/\/cdn\.loom\.com\/[^"'\\\s]+\.mp4/g)].map((match) =>
      match[0].replace(/\\u0026/g, "&").replace(/\\\//g, "/"),
    );
    file = matches.find((item) => item.includes("transcoded")) ?? matches[0] ?? null;
  } catch {
    file = null;
  }
  let heard: { text: string; cues: Cue[]; durationSec: number | null } | null = null;
  if (file) {
    try {
      await assertRemoteSize(file);
      heard = await transcribeUrl(file);
    } catch {
      heard = null;
    }
  }
  return {
    ...empty,
    title,
    platformLabel: "Loom",
    sourceUrl: url.toString(),
    embedUrl: safeEmbed(`https://www.loom.com/embed/${id}`),
    cues: heard?.cues ?? [],
    transcript: heard?.text ?? "",
    wordsSource: heard ? "transcription" : "none",
    notice: heard ? null : `Loom didn't share a recording we can hear. ${NO_WORDS}`,
    durationSec: heard?.durationSec ?? null,
    mediaKind: "video",
  };
}

async function fromDirect(
  raw: string,
  noticePrefix: string | null,
): Promise<Omit<JobResult, "summary" | "targetWords">> {
  const kind = await sniffMedia(raw);
  if (!kind) throw new Error("That file isn't an audio or video link we can open.");
  await assertRemoteSize(raw);
  const heard = await transcribeUrl(raw);
  return {
    ...empty,
    title: fileName(raw),
    platformLabel: kind === "audio" ? "Audio file" : "Video file",
    sourceUrl: raw,
    mediaUrl: raw,
    mediaKind: kind,
    cues: heard.cues,
    transcript: heard.text,
    wordsSource: "transcription",
    notice: noticePrefix,
    durationSec: heard.durationSec,
  };
}

async function fromPage(url: URL, depth: number): Promise<Omit<JobResult, "summary" | "targetWords">> {
  if (depth > 0) throw new Error("That page doesn't point at a video we can open.");
  const page = await fetchText(url.toString());
  const found = findEmbedded(page.text, url);
  if (!found) {
    return card(url, "Web page", pageTitle(page.text) || "No video found", `No video was embedded in that page. ${NO_WORDS}`);
  }
  const inner = await resolveLink(found, depth + 1);
  const prefix = "This video was embedded in the page you pasted.";
  return { ...inner, notice: inner.notice ? `${prefix} ${inner.notice}` : prefix };
}

function findEmbedded(html: string, page: URL): string | null {
  const found = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (!value) return;
    try {
      const absolute = new URL(decodeHtml(value), page);
      if (absolute.protocol === "http:" || absolute.protocol === "https:") found.add(absolute.toString());
    } catch {
      /* skip malformed */
    }
  };
  for (const match of html.matchAll(/https?:\/\/[^\s"'<>]+/g)) add(match[0]);
  for (const match of html.matchAll(
    /<meta[^>]+(?:property|name)=["'](?:og:video(?::url|:secure_url)?|twitter:player)["'][^>]*>/gi,
  )) {
    add(/content=["']([^"']+)["']/i.exec(match[0])?.[1]);
  }
  for (const match of html.matchAll(
    /content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:video(?::url|:secure_url)?|twitter:player)["']/gi,
  )) {
    add(match[1]);
  }
  const order: Platform[] = ["youtube", "vimeo", "dailymotion", "direct", "loom", "tiktok", "twitch", "instagram", "x"];
  const ranked = [...found]
    .map((item) => {
      try {
        return { item, platform: classify(new URL(item)) };
      } catch {
        return null;
      }
    })
    .filter((item): item is { item: string; platform: Platform } => Boolean(item))
    .filter((item) => item.platform !== "page" && item.platform !== "locked");
  ranked.sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform));
  return ranked[0]?.item ?? null;
}

async function social(
  url: URL,
  label: string,
  oembedUrl: string,
): Promise<Omit<JobResult, "summary" | "targetWords">> {
  try {
    const data = await fetchJson<{ title?: string; author_name?: string; thumbnail_url?: string }>(oembedUrl);
    return card(
      url,
      label,
      data.title?.trim() || `${label} video`,
      NO_WORDS,
      data.author_name ?? null,
      data.thumbnail_url ?? null,
    );
  } catch {
    return card(url, label, `${label} video`, NO_WORDS);
  }
}

function card(
  url: URL,
  platformLabel: string,
  title: string,
  notice: string,
  author: string | null = null,
  thumbnail: string | null = null,
): Omit<JobResult, "summary" | "targetWords"> {
  return { ...empty, title, author, platformLabel, sourceUrl: url.toString(), thumbnail, notice };
}

async function cuesFromRemote(raw: string): Promise<Cue[]> {
  try {
    const res = await fetchPublic(raw);
    if (!res.ok) return [];
    return readableCues(parseCaptionBody(await res.text()));
  } catch {
    return [];
  }
}

async function sniffMedia(raw: string): Promise<"audio" | "video" | null> {
  const head = await fetchPublic(raw, { method: "HEAD" }).catch(() => null);
  const type = head?.headers.get("content-type") ?? "";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (/\.(mp3|wav|m4a|ogg|opus|flac|aac)(?:$|\?)/i.test(raw)) return "audio";
  if (/\.(mp4|webm|mov|mkv)(?:$|\?)/i.test(raw)) return "video";
  return null;
}

async function assertRemoteSize(raw: string): Promise<void> {
  const head = await fetchPublic(raw, { method: "HEAD" }).catch(() => null);
  const length = Number(head?.headers.get("content-length") || 0);
  if (length > MAX_REMOTE_BYTES) {
    throw new Error("That file is too long to listen to from a link. Upload a shorter piece, or paste a video that has captions.");
  }
}

function collectUrls(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((item) => collectUrls(item, out));
    return out;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if ((key === "url" || key === "src") && typeof value === "string" && value.startsWith("http")) out.push(value);
    else if (key === "urls" && Array.isArray(value)) {
      value.forEach((item) => {
        if (typeof item === "string" && item.startsWith("http")) out.push(item);
      });
    } else if (value && typeof value === "object") collectUrls(value, out);
  }
  return out;
}

function pageTitle(html: string): string | null {
  const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1];
  return title ? decodeHtml(title).trim() : null;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&/g, "&")
    .replace(/"/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/</g, "<")
    .replace(/>/g, ">");
}

function fileName(raw: string): string {
  try {
    const base = decodeURIComponent(new URL(raw).pathname.split("/").filter(Boolean).pop() || "");
    return base.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ") || "Recording";
  } catch {
    return "Recording";
  }
}
