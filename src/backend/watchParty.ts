export interface WatchPartySubtitleState {
  enabled: boolean;
  delay: number;
  captionId?: string;
  language?: string;
  label?: string;
  url?: string;
  overrideCasing?: boolean;
  srtData?: string;
}

export interface WatchPartyAudioState {
  id?: string;
  language?: string;
  label?: string;
}

export interface WatchPartyState {
  mediaPath: string;
  time: number;
  playing: boolean;
  playbackRate?: number;
  subtitles?: WatchPartySubtitleState | null;
  audioTrack?: WatchPartyAudioState | null;
  updatedAt: number;
}

export interface WatchPartySnapshot {
  state: WatchPartyState;
  participants: number;
  hostId?: string;
}

export interface WatchPartyRoom {
  id: string;
  state: WatchPartyState;
  participants: number;
  hostId?: string;
}

let memoryParticipantId: string | null = null;

export function getWatchPartyParticipantId(): string {
  if (typeof window === "undefined") return "";
  if (memoryParticipantId) return memoryParticipantId;
  const key = "papi-tv-watch-party-participant";
  const makeId = () =>
    window.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const remember = (id: string) => {
    memoryParticipantId = id;
    return id;
  };
  // One identity per tab: a refresh in the same tab keeps the host role, while
  // a second tab on the same device joining the code stays a separate viewer.
  try {
    const stored = window.sessionStorage.getItem(key);
    if (stored) return remember(stored);
    const id = makeId();
    window.sessionStorage.setItem(key, id);
    return remember(id);
  } catch {
    try {
      const stored = window.localStorage.getItem(key);
      if (stored) return remember(stored);
      const id = makeId();
      window.localStorage.setItem(key, id);
      return remember(id);
    } catch {
      return remember(makeId());
    }
  }
}

let remoteSubtitlesControlled = false;
const remoteSubtitlesListeners = new Set<() => void>();

export function isWatchPartyRemoteSubtitlesControlled(): boolean {
  return remoteSubtitlesControlled;
}

export function subscribeWatchPartyRemoteSubtitles(listener: () => void): () => void {
  remoteSubtitlesListeners.add(listener);
  return () => {
    remoteSubtitlesListeners.delete(listener);
  };
}

export function setWatchPartyRemoteSubtitlesControlled(value: boolean): void {
  if (remoteSubtitlesControlled === value) return;
  remoteSubtitlesControlled = value;
  remoteSubtitlesListeners.forEach((listener) => listener());
}

async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const message = await response.text();
    const error = new Error(message || "Watch party request failed") as Error & { status?: number };
    error.status = response.status;
    throw error;
  }

  return response.json() as Promise<T>;
}

export function createWatchParty(participantId: string, state: Omit<WatchPartyState, "updatedAt">): Promise<WatchPartyRoom> {
  return request<WatchPartyRoom>("/api/watch-party", { participantId, state });
}

export function joinWatchParty(id: string, participantId: string): Promise<WatchPartyRoom> {
  return request<WatchPartyRoom>(`/api/watch-party/${encodeURIComponent(id)}/join`, { participantId });
}

export function updateWatchParty(id: string, participantId: string, state: Omit<WatchPartyState, "updatedAt">): Promise<void> {
  return request<void>(`/api/watch-party/${encodeURIComponent(id)}/state`, { participantId, state });
}

export function leaveWatchParty(id: string, participantId: string): Promise<void> {
  return request<void>(`/api/watch-party/${encodeURIComponent(id)}/leave`, { participantId });
}

export function watchPartyEvents(id: string, participantId: string): EventSource {
  const query = new URLSearchParams({ participantId });
  return new EventSource(`/api/watch-party/${encodeURIComponent(id)}/events?${query.toString()}`);
}
