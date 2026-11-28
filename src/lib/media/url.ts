const MEDIA_EXT = /\.(mp3|wav|m4a|mp4|webm|mov|ogg|opus|flac|aac|mkv)(?:$|\?)/i;

const BLOCKED_HOSTS = new Set([
  "localhost",
  "0.0.0.0",
  "::1",
  "metadata.google.internal",
]);

export type Platform =
  | "youtube"
  | "vimeo"
  | "dailymotion"
  | "loom"
  | "tiktok"
  | "instagram"
  | "twitch"
  | "x"
  | "locked"
  | "direct"
  | "page";

export function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("That link doesn't look valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Use an http or https link.");
  }
  if (isBlockedHost(url.hostname)) {
    throw new Error("That link can't be opened from here.");
  }
  return url;
}

export function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  return isPrivateIp(host);
}

export function isPrivateIp(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return true;
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = host.toLowerCase();
  return lower === "::1" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd");
}

export function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

export function classify(url: URL): Platform {
  const host = bareHost(url.hostname);
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtu.be" ||
    host === "youtube-nocookie.com"
  ) {
    return "youtube";
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") return "vimeo";
  if (host === "dailymotion.com" || host === "dai.ly") return "dailymotion";
  if (host === "loom.com") return "loom";
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
  if (host === "instagram.com") return "instagram";
  if (host === "twitch.tv" || host.endsWith(".twitch.tv")) return "twitch";
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") return "x";
  if (
    host === "netflix.com" ||
    host === "disneyplus.com" ||
    host === "primevideo.com" ||
    host === "hulu.com" ||
    host === "max.com" ||
    host === "spotify.com" ||
    host === "open.spotify.com"
  ) {
    return "locked";
  }
  if (MEDIA_EXT.test(url.pathname)) return "direct";
  return "page";
}

export function youtubeId(url: URL): string | null {
  const host = bareHost(url.hostname);
  if (host === "youtu.be") return validYoutubeId(url.pathname.split("/").filter(Boolean)[0]);
  if (url.pathname === "/watch" || url.pathname.startsWith("/watch/")) {
    return validYoutubeId(url.searchParams.get("v"));
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && ["embed", "shorts", "live", "v"].includes(parts[0] ?? "")) {
    return validYoutubeId(parts[1]);
  }
  return null;
}

function validYoutubeId(id: string | null | undefined): string | null {
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  return id;
}

export function youtubeStart(url: URL): number {
  const raw = url.searchParams.get("t") || url.searchParams.get("start");
  const fromQuery = raw ? parseClock(raw) : null;
  if (fromQuery != null) return fromQuery;
  const hash = url.hash.replace(/^#/, "");
  const match = /(?:^|&)t=([^&]+)/.exec(hash);
  return match ? (parseClock(match[1] ?? "") ?? 0) : 0;
}

function parseClock(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

export function vimeoId(url: URL): string | null {
  const parts = url.pathname.split("/").filter(Boolean);
  const idx = parts[0] === "video" ? 1 : 0;
  const id = parts[idx];
  return id && /^\d+$/.test(id) ? id : null;
}

export function dailymotionId(url: URL): string | null {
  const host = bareHost(url.hostname);
  if (host === "dai.ly") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return id && /^[a-z0-9]+$/i.test(id) ? id : null;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const videoIdx = parts.indexOf("video");
  const id = videoIdx >= 0 ? parts[videoIdx + 1] : null;
  return id && /^[a-z0-9]+$/i.test(id) ? id : null;
}

export function loomId(url: URL): string | null {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "share" || parts[0] === "embed")) {
    const id = parts[1];
    return id && /^[a-z0-9]+$/i.test(id) ? id : null;
  }
  return null;
}

export function safeEmbed(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname;
    const path = parsed.pathname;
    const ok =
      (host === "www.youtube.com" && path.startsWith("/embed/")) ||
      (host === "www.youtube-nocookie.com" && path.startsWith("/embed/")) ||
      (host === "player.vimeo.com" && path.startsWith("/video/")) ||
      (host === "www.dailymotion.com" && path.startsWith("/embed/")) ||
      (host === "www.loom.com" && path.startsWith("/embed/"));
    return ok ? parsed.toString() : null;
  } catch {
    return null;
  }
}
