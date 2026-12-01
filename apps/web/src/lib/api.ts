import { useSyncExternalStore } from 'react';

export type StaffRole = 'super_admin' | 'admin' | 'consultant';
type StoredSession = { kind: 'staff' | 'client'; refreshToken: string };

/**
 * Session handling. The access token lives only in memory; the refresh token is
 * kept in sessionStorage so a reload in the same tab stays signed in, and closing
 * the tab signs out.
 * TODO(security): move the refresh token to an httpOnly, SameSite=Strict cookie set by the API.
 */
const KEY = 'egf.session';
let accessToken: string | null = null;
let stored: StoredSession | null = readStored();
const listeners = new Set<() => void>();

function readStored(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}
function writeStored(s: StoredSession | null) {
  stored = s;
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked: session lasts until reload */
  }
  listeners.forEach((l) => l());
}

export function startSession(kind: 'staff' | 'client', tokens: { accessToken: string; refreshToken: string }) {
  accessToken = tokens.accessToken;
  writeStored({ kind, refreshToken: tokens.refreshToken });
}

export async function endSession() {
  const s = stored;
  accessToken = null;
  writeStored(null);
  if (s) await fetch(`/v1/auth/${s.kind}/logout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: s.refreshToken }) }).catch(() => {});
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

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  if (!stored) return false;
  refreshing ??= (async () => {
    const s = stored!;
    const res = await fetch(`/v1/auth/${s.kind}/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: s.refreshToken }),
    }).catch(() => null);
    if (!res || !res.ok) {
      accessToken = null;
      writeStored(null);
      return false;
    }
    const body = await res.json();
    startSession(s.kind, body);
    return true;
  })().finally(() => {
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
};

export async function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const { method = opts.body !== undefined || opts.csv !== undefined || opts.form ? 'POST' : 'GET', auth = true } = opts;
  if (auth && !accessToken && stored && !opts.onboardingToken) await refresh();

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
    return fetch(path, { method, headers, body });
  };

  let res = await send();
  if (res.status === 401 && auth && stored && !opts.onboardingToken) {
    if (await refresh()) res = await send();
  }
  if (res.status === 204) return undefined as T;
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

/** Human-readable message for any thrown error. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.fields) {
      const details = Object.entries(err.fields).map(([k, v]) => `${k}: ${v}`).join('; ');
      return `${err.message} (${details})`;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
