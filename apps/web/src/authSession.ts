export const SESSION_STORAGE_KEY = "eh_access_token";
export const SESSION_USER_KEY = "eh_user_id";
export const SESSION_CHANGED_EVENT = "eh-session-changed";
export const SESSION_CLEARED_EVENT = "eh-session-cleared";

export function readSessionToken(): string | null {
  try {
    return (
      window.sessionStorage.getItem(SESSION_STORAGE_KEY) ||
      window.localStorage.getItem(SESSION_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

const DEMO_KEY = "eh_demo";

export function isDemoSession(): boolean {
  try {
    return readSessionToken() !== null && window.localStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSessionToken(token: string, userId?: string, demo = false): void {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    window.localStorage.setItem(SESSION_STORAGE_KEY, token);
    if (demo) window.localStorage.setItem(DEMO_KEY, "1");
    else window.localStorage.removeItem(DEMO_KEY);
    if (userId) window.localStorage.setItem(SESSION_USER_KEY, userId);
    window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  } catch {
    // Ignore storage quota or private-mode restrictions; in-memory auth still works.
  }
}

export function readSessionUserId(): string | null {
  try {
    return window.localStorage.getItem(SESSION_USER_KEY);
  } catch {
    return null;
  }
}

export function clearSessionToken(): void {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    window.localStorage.removeItem(SESSION_USER_KEY);
    window.localStorage.removeItem(DEMO_KEY);
    window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Drop an expired bearer session once and tell the shell about it.
 * Returns false when there was nothing to clear, which keeps parallel 401
 * responses from broadcasting the same event more than once.
 */
export function expireSession(): boolean {
  if (readSessionToken() === null) return false;
  clearSessionToken();
  window.dispatchEvent(new Event(SESSION_CLEARED_EVENT));
  return true;
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
