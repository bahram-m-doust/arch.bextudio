import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** scrypt password hashing. Format: scrypt$N$r$p$salt$hash (base64url). */
const N = 16384, R = 8, P = 1, KEYLEN = 64;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scrypt(password.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length > 1024) throw new Error('Password length is out of range');
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !hash || !password || password.length > 1024) return false;
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length !== KEYLEN) return false;
  try {
    return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64url'), Number(n), Number(r), Number(p)), expected);
  } catch {
    return false;
  }
}
