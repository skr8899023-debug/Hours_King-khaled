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
export declare const config: ClientConfig;
/** WebSocket URL for a room, derived from the gateway's scheme. */
export declare function socketUrl(code: string, params?: Record<string, string>): string;
export declare function apiUrl(path: string): string;
/** Fetch JSON from the gateway with a sane timeout and typed failure. */
export declare function apiFetch<T>(path: string, options?: RequestInit & {
    timeoutMs?: number;
}): Promise<{
    ok: true;
    data: T;
} | {
    ok: false;
    status: number;
    error: string;
}>;
//# sourceMappingURL=config.d.ts.map