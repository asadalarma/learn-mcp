import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Better Auth's CIMD feature makes THIS server fetch a URL chosen by whoever
// connects (the client's "metadata document"). That is a classic SSRF risk, so
// every such fetch goes through this guard.
//
// HONEST LIMIT: Better Auth asks for DNS "resolve once, then pin the address".
// Workers cannot do that: fetch() does its own DNS and exposes no peer address.
// What we CAN do, and do here: HTTPS only, public DNS names only (no IP
// literals, no single-label or internal-looking hosts), no credentials, no
// redirects, GET/HEAD only, a timeout. Cloudflare also does not let a Worker
// connect to private network ranges. We do not pretend this equals pinning.

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".test", ".invalid", ".example"];

export function isAllowedMetadataUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "must be https" };
  if (url.username || url.password) return { ok: false, reason: "credentials are not allowed" };
  if (url.port && url.port !== "443") return { ok: false, reason: "only the default https port is allowed" };
  const host = url.hostname.toLowerCase();
  // IPv6 literals keep their brackets in URL.hostname; IPv4 literals are digits and dots.
  if (host.startsWith("[") || /^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return { ok: false, reason: "IP addresses are not allowed" };
  }
  if (!host.includes(".")) return { ok: false, reason: "single-label host names are not allowed" };
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "internal host names are not allowed" };
  }
  return { ok: true, url };
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const raw = input instanceof Request ? input.url : String(input);
  const checked = isAllowedMetadataUrl(raw);
  if (!checked.ok) throw new Error(`Blocked client metadata URL: ${checked.reason}`);

  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") throw new Error("Only GET and HEAD are allowed");

  const signal = init?.signal ?? AbortSignal.timeout(5000);
  // redirect: "manual" returns the 3xx as-is; Better Auth then rejects it.
  return fetch(checked.url, { method, headers: init?.headers, signal, redirect: "manual" });
};
