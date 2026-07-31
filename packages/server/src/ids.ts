/** Identifier generation for rooms, players and races. */

import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@riders/shared';

/**
 * Room codes are read aloud across a noisy exhibition hall and typed on a
 * phone keyboard, so the alphabet excludes glyph pairs that get confused
 * (0/O, 1/I/L) and the code stays short.
 */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

export function generateId(prefix: string): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `${prefix}_${hex}`;
}

export function generatePlayerId(): string {
  return generateId('p');
}

export function generateRaceId(): string {
  return generateId('race');
}

export function generateTournamentId(): string {
  return generateId('trn');
}

/** Room codes map to Durable Object ids by name, so the code *is* the room. */
export function roomIdFromCode(code: string): string {
  return `room:${code.toUpperCase()}`;
}

export function isValidRoomCode(code: string): boolean {
  if (typeof code !== 'string' || code.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of code.toUpperCase()) {
    if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}
