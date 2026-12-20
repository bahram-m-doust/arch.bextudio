import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/env.ts';
import { ListQueryError, parseListQuery, type ListQueryOptions, type ParsedListQuery } from '../helpers/list-query.ts';
import { errorBody, successBody, type RequestContext } from '../helpers/response.ts';
import { extractBearer, TokenError, verifyToken } from '../helpers/token.ts';
import { badRequest, forbidden, HttpError, unauthorized } from './errors.ts';
import type { AuthUser, Role } from './roles.ts';

/**
 * A small HTTP layer with the same moving parts as a framework:
 *
 *   request id -> security headers -> CORS -> rate limit -> route match
 *   -> auth guard (verifies the JWT, puts user / userId / role on the context)
 *   -> role guard -> handler -> response envelope | error filter
 *
 * A route declares its access in one place, the `auth` option:
 *   auth: 'public'                 no token needed
 *   auth: 'user'                   any signed-in user
 *   auth: ['admin', 'designer']    only these roles
 */

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  config: AppConfig;
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: unknown;
  ip: string;
  requestId: string;
  startedAt: number;
  /** Set by the auth guard on protected routes. */
  user: AuthUser | null;
  userId: string | null;
  role: Role | null;
  cookies: Record<string, string>;
  /** Parses page, limit, sort, search and filters against a whitelist. */
  listQuery(options: ListQueryOptions): ParsedListQuery;
  setCookie(name: string, value: string, options: { maxAge?: number; path: string; httpOnly?: boolean }): void;
  status(code: number, message?: string): void;
}

export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

/** Return this from a handler to send a file instead of the JSON envelope. */
export class Raw {
  body: Buffer;
  contentType: string;
  /** Files whose name changes with their content (images) may be cached; anything rebuilt per request must not be. */
  cache: string;
  constructor(body: Buffer, contentType: string, cache: 'no-store' | 'private, max-age=3600' = 'private, max-age=3600') {
    this.body = body;
    this.contentType = contentType;
    this.cache = cache;
  }
}

export interface RouteOptions {
  auth: 'public' | 'user' | readonly Role[];
  /** Stricter per-IP limit for this route (requests per window). */
  limit?: number;
}

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  options: RouteOptions;
  handler: Handler;
}

export class Router {
  routes: Route[] = [];
  add(method: string, path: string, options: RouteOptions, handler: Handler): void {
    const keys: string[] = [];
    const source = path.replace(/:[A-Za-z]+/g, (m) => {
      keys.push(m.slice(1));
      return '([^/]+)';
    });
    this.routes.push({ method, pattern: new RegExp(`^${source}/?$`), keys, options, handler });
  }
  get(path: string, options: RouteOptions, handler: Handler) { this.add('GET', path, options, handler); }
  post(path: string, options: RouteOptions, handler: Handler) { this.add('POST', path, options, handler); }
  put(path: string, options: RouteOptions, handler: Handler) { this.add('PUT', path, options, handler); }
  patch(path: string, options: RouteOptions, handler: Handler) { this.add('PATCH', path, options, handler); }
  delete(path: string, options: RouteOptions, handler: Handler) { this.add('DELETE', path, options, handler); }
}

/** Fixed-window counter per key. In memory: use a shared store when running several instances. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  check(key: string, limit: number, windowMs: number, now = Date.now()): { allowed: boolean; retryAfter: number } {
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfter: 0 };
    }
    entry.count += 1;
    return { allowed: entry.count <= limit, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }
}

/** `filter[status][in]=a,b` arrives flat; the list-query parser understands that form directly. */
function parseQuery(search: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of search) {
    const existing = out[key];
    out[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return out;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    try {
      out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      /* ignore a malformed cookie */
    }
  }
  return out;
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  const type = String(req.headers['content-type'] ?? '');
  if (!type.includes('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send JSON with Content-Type: application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest('Request body is not valid JSON', [], 'MALFORMED_REQUEST');
  }
}

export function createApp(config: AppConfig, router: Router, log: (line: string) => void = console.log): Server {
  const limiter = new RateLimiter();

  return createServer(async (req, res) => {
    const startedAt = Date.now();
    const incomingId = String(req.headers['x-request-id'] ?? '');
    const requestId = /^[A-Za-z0-9._-]{8,64}$/.test(incomingId) ? incomingId : randomUUID();
    const url = new URL(req.url ?? '/', 'http://local');
    const method = (req.method ?? 'GET').toUpperCase();
    const rc: RequestContext = { requestId, path: url.pathname, method, startedAt };
    let statusCode = 200;
    let message = 'OK';

    const send = (code: number, body: unknown): void => {
      if (res.headersSent) return;
      const text = JSON.stringify(body);
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    };

    try {
      res.setHeader('X-Request-Id', requestId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");

      // CORS: only listed origins, with credentials because the refresh token is a cookie.
      const origin = String(req.headers.origin ?? '').replace(/\/$/, '');
      const originAllowed = origin !== '' && config.corsOrigins.includes(origin);
      if (originAllowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Retry-After');
        res.setHeader('Vary', 'Origin');
      }
      if (method === 'OPTIONS') {
        if (originAllowed) {
          res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id');
          res.setHeader('Access-Control-Max-Age', '600');
        }
        res.writeHead(204).end();
        return;
      }

      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
      const ip = (config.trustProxy && forwarded) || req.socket.remoteAddress || 'unknown';

      const general = limiter.check(`all:${ip}`, config.throttle.limit, config.throttle.windowMs);
      if (!general.allowed) {
        res.setHeader('Retry-After', String(general.retryAfter));
        throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many requests, please try again later');
      }

      const match = router.routes
        .map((route) => ({ route, m: route.method === method ? route.pattern.exec(url.pathname) : null }))
        .find((entry) => entry.m);
      if (!match || !match.m) {
        const pathExists = router.routes.some((route) => route.pattern.test(url.pathname));
        throw pathExists ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed') : new HttpError(404, 'NOT_FOUND', 'Route not found');
      }
      const { route } = match;

      if (route.options.limit !== undefined) {
        const strict = limiter.check(`${route.method}:${route.pattern.source}:${ip}`, route.options.limit, config.throttle.windowMs);
        if (!strict.allowed) {
          res.setHeader('Retry-After', String(strict.retryAfter));
          throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later');
        }
      }

      const params: Record<string, string> = {};
      route.keys.forEach((key, i) => (params[key] = decodeURIComponent(match.m?.[i + 1] ?? '')));

      // Auth guard: verify the access token and inject the identity.
      let user: AuthUser | null = null;
      if (route.options.auth !== 'public') {
        const token = extractBearer(req.headers.authorization);
        if (!token) throw unauthorized('TOKEN_MISSING');
        try {
          const claims = verifyToken(token, config.jwt.accessSecret, 'access', config.jwt.issuer);
          user = { id: claims.sub, role: claims.role as Role, brandId: claims.brandId ?? null, email: claims.email ?? '' };
        } catch (error) {
          const code = error instanceof TokenError ? error.code : 'TOKEN_INVALID';
          throw unauthorized(code, code === 'TOKEN_EXPIRED' ? 'Token has expired' : 'Invalid token');
        }
        // Role guard.
        if (Array.isArray(route.options.auth) && !route.options.auth.includes(user.role)) throw forbidden('FORBIDDEN_ROLE');
      }

      const query = parseQuery(url.searchParams);
      const ctx: Ctx = {
        req, res, config, method, path: url.pathname, params, query, ip, requestId, startedAt,
        body: await readJsonBody(req, config.bodyLimitBytes),
        user, userId: user?.id ?? null, role: user?.role ?? null,
        cookies: parseCookies(req.headers.cookie),
        listQuery(options) {
          try {
            return parseListQuery(query, options);
          } catch (error) {
            if (error instanceof ListQueryError) throw badRequest('Invalid list query', error.details, 'INVALID_QUERY');
            throw error;
          }
        },
        setCookie(name, value, options) {
          const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path}`, `SameSite=${config.cookie.sameSite}`];
          if (options.httpOnly !== false) parts.push('HttpOnly');
          if (config.cookie.secure) parts.push('Secure');
          if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
          const previous = res.getHeader('Set-Cookie');
          res.setHeader('Set-Cookie', [...(Array.isArray(previous) ? previous : previous ? [String(previous)] : []), parts.join('; ')]);
        },
        status(code, text) {
          statusCode = code;
          if (text) message = text;
        },
      };

      const data = await route.handler(ctx);
      if (data instanceof Raw) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        res.writeHead(200, { 'Content-Type': data.contentType, 'Content-Length': data.body.length, 'Cache-Control': data.cache });
        res.end(data.body);
      } else {
        send(statusCode, successBody(data, rc, statusCode, message));
      }
      log(`${method} ${url.pathname} ${statusCode} ${Date.now() - startedAt}ms user=${user?.id ?? '-'} id=${requestId}`);
    } catch (error) {
      if (error instanceof HttpError) {
        send(error.statusCode, errorBody(rc, error.statusCode, error.message, error.code, error.details));
        log(`${method} ${url.pathname} ${error.statusCode} ${error.code} id=${requestId}`);
      } else {
        // Unexpected: log the stack, tell the client nothing about internals.
        console.error(`[${requestId}]`, error);
        send(500, errorBody(rc, 500, 'Internal server error', 'INTERNAL_ERROR'));
      }
    }
  });
}
