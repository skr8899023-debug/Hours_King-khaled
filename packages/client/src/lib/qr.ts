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

import QRCode from 'qrcode';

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
export async function renderQr(
  container: HTMLElement,
  text: string,
  options: QrOptions = {},
): Promise<void> {
  const { size = 512, dark = '#0a0f1c', light = '#ffffff' } = options;

  const canvas = document.createElement('canvas');
  try {
    await QRCode.toCanvas(canvas, text, {
      errorCorrectionLevel: 'H',
      margin: 1,
      width: size,
      color: { dark, light },
    });
    container.replaceChildren(canvas);
  } catch {
    // A QR that fails to render must not take the display down — the room
    // code is printed next to it and is a complete fallback on its own.
    container.replaceChildren();
  }
}

/** Build the join URL a QR points at. */
export function joinUrl(publicUrl: string, code: string, token?: string): string {
  const url = new URL('/join', publicUrl || window.location.origin);
  url.searchParams.set('code', code);
  if (token) url.searchParams.set('k', token);
  return url.toString();
}
