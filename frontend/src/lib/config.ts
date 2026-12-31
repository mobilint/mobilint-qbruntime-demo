export const BACKEND_URL = (process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:5000").replace(/\/$/, "");
export const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL || "https://github.com/mobilint/mobilint-qbruntime-demo";
export const MOCK = process.env.NEXT_PUBLIC_MOCK === "1";

export const ATTRACT_IDLE_MS = 30_000;
export const RESET_IDLE_MS = 90_000;
export const HEALTH_POLL_MS = 5_000;

/** ws(s)://host:port/ws derived from the backend http(s) url. */
export function wsUrl(): string {
  const u = new URL(BACKEND_URL);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = "/ws";
  u.search = "";
  return u.toString();
}

/** Absolute url for an asset path returned by the backend (e.g. /api/assets/c/bus.jpg). */
export function assetUrl(path: string): string {
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return BACKEND_URL + (path.startsWith("/") ? path : "/" + path);
}

export function repoLabel(): string {
  return REPO_URL.replace(/^https?:\/\//, "").replace(/\/$/, "");
}
