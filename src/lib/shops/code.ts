import crypto from 'crypto';

/**
 * Shop codes: 6 characters printed under each shop's QR poster and used in its link
 * (https://<web>/s/<code>). The alphabet leaves out look-alikes (0/O, 1/I/L) so a code
 * read aloud or typed from the poster is unambiguous.
 *
 * Dependency-free on purpose: scripts/migrate-partner-shops.ts runs it under plain ts-node.
 */
export const SHOP_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const SHOP_CODE_LENGTH = 6;
export const SHOP_CODE_PATTERN = new RegExp(`^[${SHOP_CODE_ALPHABET}]{${SHOP_CODE_LENGTH}}$`);

/** A random code (crypto.randomInt, so every character is uniform over the alphabet). */
export function generateShopCode(): string {
  let out = '';
  for (let i = 0; i < SHOP_CODE_LENGTH; i++) out += SHOP_CODE_ALPHABET[crypto.randomInt(SHOP_CODE_ALPHABET.length)];
  return out;
}

/** Upper-cases a code from a URL; null if it can't be a shop code. */
export function normaliseShopCode(raw: string | null | undefined): string | null {
  const code = String(raw ?? '').trim().toUpperCase();
  return SHOP_CODE_PATTERN.test(code) ? code : null;
}
