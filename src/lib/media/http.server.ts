import { lookup } from "node:dns/promises";
import { assertPublicUrl, isPrivateIp } from "./url";

export async function fetchPublic(raw: string, init: RequestInit = {}, hops = 0): Promise<Response> {
  if (hops > 3) throw new Error("That link redirected too many times.");
  const url = assertPublicUrl(raw);
  await assertResolvedPublic(url.hostname);
  const res = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: init.signal ?? AbortSignal.timeout(14000),
  });
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    const location = res.headers.get("location");
    if (!location) throw new Error("That link redirected nowhere.");
    return fetchPublic(new URL(location, url).toString(), init, hops + 1);
  }
  return res;
}

async function assertResolvedPublic(hostname: string): Promise<void> {
  if (isPrivateIp(hostname)) throw new Error("That link can't be opened from here.");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) return;
  try {
    const looked = await lookup(hostname);
    if (isPrivateIp(looked.address)) throw new Error("That link can't be opened from here.");
  } catch (err) {
    if (err instanceof Error && err.message.includes("can't be opened")) throw err;
  }
}

export async function fetchText(raw: string, maxBytes = 1_200_000): Promise<{ url: string; text: string; contentType: string }> {
  const res = await fetchPublic(raw, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (!res.ok) throw new Error("That page didn't open.");
  const length = Number(res.headers.get("content-length") || 0);
  if (length > maxBytes * 2) throw new Error("That page is too large to read.");
  const text = (await res.text()).slice(0, maxBytes);
  return { url: res.url || raw, text, contentType: res.headers.get("content-type") || "" };
}

export async function fetchJson<T>(raw: string): Promise<T> {
  const res = await fetchPublic(raw, {
    headers: { Accept: "application/json", "User-Agent": "Shorthand/1.0" },
  });
  if (!res.ok) throw new Error("That page didn't open.");
  return (await res.json()) as T;
}
