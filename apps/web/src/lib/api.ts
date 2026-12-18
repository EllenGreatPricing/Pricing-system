import { useSyncExternalStore } from 'react';

export type StaffRole = 'super_admin' | 'admin' | 'consultant';
/** `since` marks one sign-in, so other tabs notice a new sign-in even by the same kind of account. Not a secret. */
type StoredSession = { kind: 'staff' | 'client'; since: number };

/**
 * Session handling. The access token lives only in memory. The refresh token is an
 * httpOnly, SameSite=Strict cookie that the API sets and page scripts cannot read (fix
 * list M11). localStorage holds only which kind of account is signed in, so every tab
 * knows to refresh; tabs take turns to refresh (a Web Lock), so two tabs never send the
 * same cookie at once and trip the API's reuse detection. The API ends the session after
 * a period without activity, and this module signs out locally at the same point.
 */
const KEY = 'egf.session';
const ACTIVITY_KEY = 'egf.lastActivity';
/** Mirrors the API's idle windows (apps/api/src/auth/tokens.ts). */
const IDLE_MINUTES = { staff: 60, client: 12 * 60 } as const;

let accessToken: string | null = null;
let stored: StoredSession | null = readStored();
/** Bumped on every sign-in and sign-out, so a refresh that finishes late cannot undo either. */
let generation = 0;
const listeners = new Set<() => void>();
const changeHooks = new Set<() => void>();

/** Runs whenever the signed-in account changes (sign-in, sign-out, expiry). Used to drop cached data. */
export function onSessionChange(cb: () => void) {
  changeHooks.add(cb);
  return () => changeHooks.delete(cb);
}

function readStored(): StoredSession | null {
  try {
    // One-time move from the older per-tab storage.
    const legacy = sessionStorage.getItem(KEY);
    if (legacy) {
      sessionStorage.removeItem(KEY);
      if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, legacy);
    }
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as StoredSession & { refreshToken?: string }) : null;
    // A session from before the cookie: drop the stored token; the user signs in once more.
    if (parsed?.refreshToken) {
      localStorage.removeItem(KEY);
      return null;
    }
    return parsed?.kind ? { kind: parsed.kind, since: parsed.since ?? 0 } : null;
  } catch {
    return null;
  }
}
function writeStored(s: StoredSession | null) {
  const accountChanged = (stored?.kind ?? null) !== (s?.kind ?? null);
  stored = s;
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: session lasts until reload */
  }
  if (accountChanged) changeHooks.forEach((h) => h());
  listeners.forEach((l) => l());
}

function touchActivity() {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}
function idleFor(): number {
  try {
    const t = Number(localStorage.getItem(ACTIVITY_KEY));
    return Number.isFinite(t) && t > 0 ? Date.now() - t : 0;
  } catch {
    return 0;
  }
}

export function startSession(kind: 'staff' | 'client', tokens: { accessToken: string }) {
  generation++;
  accessToken = tokens.accessToken;
  touchActivity();
  // A new sign-in always clears cached data, even for the same kind of account.
  changeHooks.forEach((h) => h());
  writeStored({ kind, since: Date.now() });
}

export async function endSession() {
  const s = stored;
  generation++;
  accessToken = null;
  writeStored(null);
  if (s) await fetch(`/v1/auth/${s.kind}/logout`, { method: 'POST', credentials: 'same-origin' }).catch(() => {});
}

export function useSessionKind(): 'staff' | 'client' | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => stored?.kind ?? null,
  );
}

if (typeof window !== 'undefined') {
  // Another tab signed in, signed out or rotated the token.
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    const before = stored;
    stored = readStored();
    if (!stored || stored.kind !== before?.kind || stored.since !== before?.since) {
      accessToken = null;
      generation++;
      changeHooks.forEach((h) => h());
    }
    listeners.forEach((l) => l());
  });
  // Sign out after the idle window (spec 1.10), counted across every tab.
  let last = 0;
  const active = () => {
    if (Date.now() - last > 30_000) {
      last = Date.now();
      touchActivity();
    }
  };
  for (const ev of ['pointerdown', 'keydown', 'scroll'] as const) window.addEventListener(ev, active, { passive: true });
  setInterval(() => {
    if (stored && idleFor() > IDLE_MINUTES[stored.kind] * 60_000) void endSession();
  }, 60_000);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
    public body?: any,
  ) {
    super(message);
  }
}

type RefreshResult = 'ok' | 'signed-out' | 'unreachable';

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('egf.refresh', fn) : fn();
}

let refreshing: Promise<RefreshResult> | null = null;
function refresh(): Promise<RefreshResult> {
  if (!stored) return Promise.resolve('signed-out');
  refreshing ??= withLock(async (): Promise<RefreshResult> => {
    const gen = generation;
    // Read again inside the lock: another tab may have signed out while this one waited.
    const s = readStored();
    if (!s) {
      if (gen === generation) { accessToken = null; writeStored(null); }
      return 'signed-out';
    }
    stored = s;
    // The cookie goes with the request; the browser holds whichever token another tab rotated in last.
    const res = await fetch(`/v1/auth/${s.kind}/refresh`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    if (gen !== generation) return stored ? 'ok' : 'signed-out'; // signed out or in again meanwhile
    // Only the API saying "no" ends the session. A dropped connection or a server error keeps it,
    // so an open form is not lost to a network blip.
    if (!res || res.status >= 500 || res.status === 429) return 'unreachable';
    if (!res.ok) {
      accessToken = null;
      writeStored(null);
      return 'signed-out';
    }
    const body = await res.json();
    accessToken = body.accessToken;
    writeStored({ kind: s.kind, since: s.since });
    return 'ok';
  }).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  csv?: string;
  form?: FormData;
  onboardingToken?: string;
  auth?: boolean;
  /** Return the response body as a file (a PDF) instead of parsing JSON. */
  blob?: boolean;
};

const OFFLINE = () => new ApiError(0, 'NETWORK', 'The server could not be reached. Check your connection and try again; nothing was lost.');

export async function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const { method = opts.body !== undefined || opts.csv !== undefined || opts.form ? 'POST' : 'GET', auth = true } = opts;
  const session = auth && !opts.onboardingToken;
  if (session && !accessToken && stored && (await refresh()) === 'unreachable') throw OFFLINE();

  const send = () => {
    const headers: Record<string, string> = {};
    let body: BodyInit | undefined;
    if (opts.csv !== undefined) {
      headers['content-type'] = 'text/csv';
      body = opts.csv;
    } else if (opts.form) {
      body = opts.form;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (auth && accessToken) headers.authorization = `Bearer ${accessToken}`;
    if (opts.onboardingToken) headers['x-onboarding-token'] = opts.onboardingToken;
    return fetch(path, { method, headers, body }).catch(() => {
      throw OFFLINE();
    });
  };

  let res = await send();
  if (res.status === 401 && session && stored) {
    const r = await refresh();
    if (r === 'unreachable') throw OFFLINE();
    if (r === 'ok') res = await send();
  }
  if (res.status === 204) return undefined as T;
  if (opts.blob && res.ok) return (await res.blob()) as T;
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? `Request failed (${res.status})`, data?.fields, data);
  }
  return data as T;
}

/** True when a save failed because someone else changed the record first. */
export const isStale = (err: unknown) => err instanceof ApiError && err.code === 'STALE_VERSION';

/** Human-readable message for any thrown error. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'STALE_VERSION') return 'Someone else changed this while you were editing. The latest version has been loaded; check it and save again.';
    if (err.fields) {
      const details = Object.entries(err.fields).map(([k, v]) => `${k}: ${v}`).join('; ');
      return `${err.message} (${details})`;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
