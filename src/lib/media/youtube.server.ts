import { fetchPublic } from "./http.server";
import { parseCaptionBody, readableCues, transcriptFromCues } from "./text";
import type { Cue } from "./types";
import { safeEmbed, youtubeId, youtubeStart } from "./url";

type CaptionTrack = { baseUrl?: string; url?: string; languageCode?: string; kind?: string; label?: string };

type Player = {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: {
    title?: string;
    author?: string;
    lengthSeconds?: string;
    thumbnail?: { thumbnails?: { url?: string; width?: number }[] };
  };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } };
};

const BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Public Invidious instances. YouTube's own player API answers LOGIN_REQUIRED from many hosts. */
const CAPTION_MIRRORS = ["https://yt.chocolatemoo53.com", "https://inv.nadeko.net"];

const CLIENTS: { client: Record<string, string | number>; ua: string }[] = [
  {
    client: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceModel: "iPhone16,2",
      hl: "en",
      gl: "US",
    },
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X)",
  },
  {
    client: { clientName: "ANDROID", clientVersion: "20.10.38", hl: "en", gl: "US" },
    ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
  },
];

export async function loadYoutube(pageUrl: URL): Promise<{
  title: string;
  author: string | null;
  thumbnail: string | null;
  embedUrl: string | null;
  durationSec: number | null;
  cues: Cue[];
  transcript: string;
  blockedReason: string | null;
}> {
  const id = youtubeId(pageUrl);
  if (!id) {
    if (pageUrl.pathname.includes("playlist")) throw new Error("Paste one video, not a whole playlist.");
    throw new Error("That YouTube link doesn't point at one video.");
  }

  let player: Player | null = null;
  let blockedReason: string | null = null;
  for (const client of CLIENTS) {
    const next = await postPlayer(id, client.client, client.ua);
    if (!next) continue;
    const status = next.playabilityStatus?.status;
    if (status === "OK" || next.videoDetails?.title) {
      player = next;
      if (status === "OK" || (next.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length ?? 0) > 0) break;
    }
    if (status === "LOGIN_REQUIRED") blockedReason = "YouTube asked us to sign in before it would share this video.";
    else if (next.playabilityStatus?.reason) blockedReason = next.playabilityStatus.reason;
  }

  const details = player?.videoDetails;
  let title = details?.title?.trim() || "";
  let author = details?.author ?? null;
  const thumbs = details?.thumbnail?.thumbnails ?? [];
  let thumbnail =
    [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const start = youtubeStart(pageUrl);
  const durationSec = details?.lengthSeconds ? Number(details.lengthSeconds) : null;

  let cues = await loadTracks(player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []);
  if (!cues.length) cues = await loadMirrorCues(id);
  if (!title) {
    const meta = await loadOembed(id);
    title = meta?.title || "YouTube video";
    author = author ?? meta?.author ?? null;
    thumbnail = meta?.thumbnail || thumbnail;
  }

  return {
    title,
    author,
    thumbnail,
    embedUrl: safeEmbed(`https://www.youtube.com/embed/${id}?enablejsapi=1&rel=0${start ? `&start=${start}` : ""}`),
    durationSec: Number.isFinite(durationSec) ? durationSec : null,
    cues,
    transcript: transcriptFromCues(cues),
    blockedReason: cues.length ? null : blockedReason,
  };
}

async function postPlayer(id: string, client: Record<string, string | number>, ua: string): Promise<Player | null> {
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": ua },
      body: JSON.stringify({ context: { client }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
      signal: AbortSignal.timeout(14000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Player;
  } catch {
    return null;
  }
}

async function loadTracks(tracks: CaptionTrack[]): Promise<Cue[]> {
  const ordered = [...tracks].sort((a, b) => scoreTrack(b) - scoreTrack(a));
  for (const track of ordered) {
    if (!track.baseUrl) continue;
    try {
      const res = await fetch(track.baseUrl, { signal: AbortSignal.timeout(14000) });
      if (!res.ok) continue;
      const cues = readableCues(parseCaptionBody(await res.text()));
      if (cues.length) return cues;
    } catch {
      continue;
    }
  }
  return [];
}

async function loadMirrorCues(id: string): Promise<Cue[]> {
  for (const base of CAPTION_MIRRORS) {
    try {
      const listRes = await fetchPublic(`${base}/api/v1/captions/${id}`, {
        headers: { Accept: "application/json", "User-Agent": BROWSER },
        signal: AbortSignal.timeout(8000),
      });
      if (!listRes.ok) continue;
      const list = (await listRes.json()) as { captions?: CaptionTrack[] };
      const tracks = [...(list.captions ?? [])].sort((a, b) => scoreTrack(b) - scoreTrack(a)).slice(0, 2);
      for (const track of tracks) {
        const trackUrl = mirrorTrackUrl(base, id, track.url || track.baseUrl);
        if (!trackUrl) continue;
        const res = await fetchPublic(trackUrl, {
          headers: { Accept: "text/vtt,*/*", "User-Agent": BROWSER },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const cues = readableCues(parseCaptionBody(await res.text()));
        if (cues.length) return cues;
      }
    } catch {
      continue;
    }
  }
  return [];
}

function mirrorTrackUrl(base: string, id: string, raw: string | undefined): string | null {
  if (!raw) return null;
  let path = raw;
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    try {
      const parsed = new URL(raw);
      if (parsed.origin !== new URL(base).origin) return null;
      path = `${parsed.pathname}${parsed.search}`;
    } catch {
      return null;
    }
  }
  if (!path.startsWith(`/api/v1/captions/${id}`)) return null;
  return `${base}${path}`;
}

async function loadOembed(id: string): Promise<{ title: string; author: string | null; thumbnail: string | null } | null> {
  try {
    const res = await fetchPublic(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`,
      { headers: { Accept: "application/json", "User-Agent": BROWSER }, signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    return {
      title: body.title?.trim() || "",
      author: body.author_name ?? null,
      thumbnail: body.thumbnail_url ?? null,
    };
  } catch {
    return null;
  }
}

function scoreTrack(track: CaptionTrack): number {
  const lang = (track.languageCode ?? "").toLowerCase();
  const label = (track.label ?? "").toLowerCase();
  let score = 0;
  if (lang.startsWith("en")) score += 4;
  if (track.kind !== "asr" && !label.includes("auto")) score += 2;
  return score;
}
