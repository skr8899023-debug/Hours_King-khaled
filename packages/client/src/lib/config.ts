/**
 * Client configuration.
 *
 * Everything here is public by definition — it ships to the browser. No
 * operator password, signing secret or host token is ever read from this
 * module; those live on the server and reach the client only as short-lived
 * session tokens the user has just authenticated for.
 */

export type Quality = 'auto' | 'low' | 'medium' | 'high' | 'event';

export interface ClientConfig {
  gatewayUrl: string;
  publicUrl: string;
  defaultLocale: 'ar' | 'en';
  defaultQuality: Quality;
  showDiagnostics: boolean;
}

function readEnv(key: string, fallback: string): string {
  const value = (import.meta.env as Record<string, string | undefined>)[key];
  return value && value.length > 0 ? value : fallback;
}

export const config: ClientConfig = {
  gatewayUrl: readEnv('VITE_GATEWAY_URL', 'http://127.0.0.1:8787').replace(/\/$/, ''),
  publicUrl: readEnv('VITE_PUBLIC_URL', window.location.origin).replace(/\/$/, ''),
  defaultLocale: readEnv('VITE_DEFAULT_LOCALE', 'ar') === 'en' ? 'en' : 'ar',
  defaultQuality: readEnv('VITE_DEFAULT_QUALITY', 'auto') as Quality,
  showDiagnostics: readEnv('VITE_SHOW_DIAGNOSTICS', '0') === '1',
};

/** WebSocket URL for a room, derived from the gateway's scheme. */
export function socketUrl(code: string, params: Record<string, string> = {}): string {
  const base = config.gatewayUrl.replace(/^http/, 'ws');
  const search = new URLSearchParams({ code, ...params });
  return `${base}/ws?${search.toString()}`;
}

export function apiUrl(path: string): string {
  return `${config.gatewayUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Fetch JSON from the gateway with a sane timeout and typed failure. */
export async function apiFetch<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const { timeoutMs = 8000, ...init } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl(path), { ...init, signal: controller.signal });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: String(body.error ?? response.statusText),
      };
    }
    return { ok: true, data: body as T };
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === 'AbortError';
    return { ok: false, status: 0, error: aborted ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}
