/** OpenRouter OAuth PKCE helpers for one-click sign-in without copying API keys. */

const VERIFIER_KEY = "eh_openrouter_pkce_verifier";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomVerifier(): string {
  const bytes = new Uint8Array(32);
  window.crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function sha256Challenge(verifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await window.crypto.subtle.digest("SHA-256", encoded);
  return base64Url(new Uint8Array(digest));
}

export async function startOpenRouterOAuth(returnPath = "/settings"): Promise<void> {
  const verifier = randomVerifier();
  const challenge = await sha256Challenge(verifier);
  window.sessionStorage.setItem(VERIFIER_KEY, verifier);
  const callbackUrl = `${window.location.origin}${returnPath}`;
  const url =
    "https://openrouter.ai/auth?" +
    `callback_url=${encodeURIComponent(callbackUrl)}` +
    `&code_challenge=${encodeURIComponent(challenge)}` +
    "&code_challenge_method=S256";
  window.location.assign(url);
}

export function consumeOpenRouterCallback(): { code: string; verifier: string } | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const verifier = window.sessionStorage.getItem(VERIFIER_KEY);
  if (!code || !verifier) return null;
  window.sessionStorage.removeItem(VERIFIER_KEY);
  params.delete("code");
  const nextSearch = params.toString();
  const nextUrl =
    window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
  window.history.replaceState({}, "", nextUrl);
  return { code, verifier };
}
