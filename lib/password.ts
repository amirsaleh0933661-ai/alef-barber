import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';

const HASH_PREFIX = 'scrypt';
const KEY_LENGTH = 64;

export function isPasswordHash(value: string): boolean {
  return String(value || '').startsWith(`${HASH_PREFIX}$`);
}

export function hashPassword(password: string): string {
  const clean = String(password || '');
  if (clean.length < 6 || clean.length > 256) throw new Error('رمز عبور باید بین ۶ تا ۲۵۶ نویسه باشد.');
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(clean, salt, KEY_LENGTH);
  return `${HASH_PREFIX}$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const clean = String(password || '');
  const value = String(stored || '');
  if (!clean || !value) return false;

  if (!isPasswordHash(value)) {
    const a = Buffer.from(clean);
    const b = Buffer.from(value);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const parts = value.split('$');
  if (parts.length !== 3 || !/^[a-f0-9]{32}$/i.test(parts[1]) || !/^[a-f0-9]{128}$/i.test(parts[2])) return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = scryptSync(clean, parts[1], expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
