import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/** Minimal HS256 JWT. Access and refresh tokens use different secrets and a `typ` claim. */

export interface TokenClaims {
  sub: string;
  typ: 'access' | 'refresh';
  role?: string;
  brandId?: string | null;
  email?: string;
  jti?: string;
  iss: string;
  iat: number;
  exp: number;
}

export class TokenError extends Error {
  code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED';
  constructor(code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED') {
    super(code);
    this.code = code;
  }
}

const b64 = (value: string | Buffer): string => Buffer.from(value).toString('base64url');
const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

function signature(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signToken(
  payload: Omit<TokenClaims, 'iat' | 'exp' | 'iss'>,
  secret: string,
  ttlSeconds: number,
  issuer: string,
  now: number = Date.now(),
): string {
  const iat = Math.floor(now / 1000);
  const body = b64(JSON.stringify({ ...payload, iss: issuer, iat, exp: iat + ttlSeconds }));
  return `${HEADER}.${body}.${signature(`${HEADER}.${body}`, secret).toString('base64url')}`;
}

export function verifyToken(token: string, secret: string, typ: 'access' | 'refresh', issuer: string, now: number = Date.now()): TokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) throw new TokenError('TOKEN_INVALID');
  const expected = signature(`${parts[0]}.${parts[1]}`, secret);
  const actual = Buffer.from(parts[2] ?? '', 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new TokenError('TOKEN_INVALID');
  let claims: TokenClaims;
  try {
    claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as TokenClaims;
  } catch {
    throw new TokenError('TOKEN_INVALID');
  }
  if (claims.typ !== typ || claims.iss !== issuer || typeof claims.sub !== 'string' || typeof claims.exp !== 'number') {
    throw new TokenError('TOKEN_INVALID');
  }
  if (claims.exp * 1000 <= now) throw new TokenError('TOKEN_EXPIRED');
  return claims;
}

export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (rest.length || !scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

export const newTokenId = (): string => randomUUID();
