/**
 * QR rendering for the display and the host console.
 *
 * The payload is only ever a join URL. It carries a room code and a
 * single-use join token — never a host session, never an admin credential,
 * never anything that survives being photographed by a passer-by. The token
 * expires on a short timer and the room burns it after the first seat it
 * buys, so a photographed code is worth at most one entry that was already
 * being offered to the queue.
 */
export interface QrOptions {
    /** Rendered size in device pixels. */
    size?: number;
    dark?: string;
    light?: string;
}
/**
 * Render into a container element. Uses high error correction so the code
 * still scans from a phone held at an angle across a crowded room.
 */
export declare function renderQr(container: HTMLElement, text: string, options?: QrOptions): Promise<void>;
/** Build the join URL a QR points at. */
export declare function joinUrl(publicUrl: string, code: string, token?: string): string;
//# sourceMappingURL=qr.d.ts.map