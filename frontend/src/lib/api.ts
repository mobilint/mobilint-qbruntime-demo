import { BACKEND_URL, MOCK, wsUrl } from "./config";
import { WsSocket, type LabSocket } from "./socket";
import type { Health, Track } from "./types";

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BACKEND_URL + path, { cache: "no-store", ...init });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function getHealth(): Promise<Health> {
  if (MOCK) return (await import("@/mock/browser")).mockHealth();
  return getJson<Health>("/api/health");
}

export async function getTracks(): Promise<Track[]> {
  if (MOCK) return (await (await import("@/mock/browser")).mockTracks()).tracks;
  return (await getJson<{ tracks: Track[] }>("/api/tracks")).tracks;
}

export async function postReset(): Promise<void> {
  if (MOCK) {
    await (await import("@/mock/browser")).mockReset();
    return;
  }
  await getJson<{ ok: boolean }>("/api/reset", { method: "POST" });
}

export async function createSocket(): Promise<LabSocket> {
  if (MOCK) {
    const { MockSocket } = await import("@/mock/browser");
    return new MockSocket();
  }
  return new WsSocket(wsUrl());
}
