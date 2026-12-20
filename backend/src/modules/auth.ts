import type { Db, User } from '../common/db.ts';
import { forbidden, notFound, unauthorized } from '../common/errors.ts';
import { currentUser, publicUser } from '../common/access.ts';
import type { Ctx, Router } from '../common/server.ts';
import { validate } from '../common/validate.ts';
import type { AppConfig } from '../config/env.ts';
import { hashPassword, verifyPassword } from '../helpers/password.ts';
import { newTokenId, signToken, TokenError, verifyToken } from '../helpers/token.ts';

const COOKIE = 'refresh_token';

export async function registerAuth(router: Router, db: Db, config: AppConfig): Promise<void> {
  const P = config.apiPrefix;
  const cookiePath = `${P}/auth`;
  // Verified when the email is unknown, so both cases take the same time.
  const decoyHash = await hashPassword('decoy-password-never-matches');

  const brandOf = (user: User) => {
    const brand = user.brandId ? db.data.brands.find((b) => b.id === user.brandId) : null;
    return brand ? { id: brand.id, slug: brand.slug, name: brand.name, theme: brand.theme } : null;
  };

  const startSession = (ctx: Ctx, user: User) => {
    const now = Date.now();
    db.data.sessions = db.data.sessions.filter((s) => s.expiresAt > now);
    const sessionId = newTokenId();
    db.data.sessions.push({ id: sessionId, userId: user.id, expiresAt: now + config.jwt.refreshTtl * 1000 });
    db.save();
    const accessToken = signToken({ sub: user.id, typ: 'access', role: user.role, brandId: user.brandId, email: user.email }, config.jwt.accessSecret, config.jwt.accessTtl, config.jwt.issuer);
    const refreshToken = signToken({ sub: user.id, typ: 'refresh', jti: sessionId }, config.jwt.refreshSecret, config.jwt.refreshTtl, config.jwt.issuer);
    ctx.setCookie(COOKIE, refreshToken, { path: cookiePath, maxAge: config.jwt.refreshTtl });
    return { accessToken, tokenType: 'Bearer', expiresIn: config.jwt.accessTtl, user: publicUser(user), brand: brandOf(user) };
  };

  /** Refresh and logout act on a cookie alone, so the Origin header must be one we trust. */
  const assertOrigin = (ctx: Ctx): void => {
    const origin = String(ctx.req.headers.origin ?? '').replace(/\/$/, '');
    if (origin && !config.corsOrigins.includes(origin)) throw forbidden('ORIGIN_NOT_ALLOWED', 'Origin is not allowed');
  };

  // What a brand's own sign-in page needs before anyone is signed in. Nothing sensitive.
  router.get(`${P}/public/brands/:slug`, { auth: 'public' }, (ctx) => {
    const brand = db.data.brands.find((b) => b.slug === ctx.params.slug);
    if (!brand) throw notFound('Brand');
    return { slug: brand.slug, name: brand.name, theme: brand.theme };
  });

  router.post(`${P}/auth/login`, { auth: 'public', limit: config.throttle.authLimit }, async (ctx) => {
    const body = validate<{ email: string; password: string; brandSlug?: string }>(ctx.body, {
      email: { type: 'string', required: true, max: 254, lower: true },
      password: { type: 'string', required: true, min: 8, max: 128, trim: false },
      brandSlug: { type: 'string', max: 60 },
    });
    const user = db.data.users.find((u) => u.email === body.email);
    const passwordOk = await verifyPassword(body.password, user?.passwordHash ?? decoyHash);
    // On a brand's sign-in page only that brand's users (and platform admins) may sign in.
    const brand = body.brandSlug ? db.data.brands.find((b) => b.slug === body.brandSlug) : null;
    const brandOk = !body.brandSlug || (brand !== null && brand !== undefined && user !== undefined && (user.role === 'admin' || user.brandId === brand.id));
    // One message for every failure: the response must not reveal which emails exist.
    if (!user || !passwordOk || !user.isActive || !brandOk) throw unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');
    ctx.status(200, 'Signed in');
    return startSession(ctx, user);
  });

  router.post(`${P}/auth/refresh`, { auth: 'public', limit: config.throttle.authLimit * 6 }, (ctx) => {
    assertOrigin(ctx);
    const clear = () => ctx.setCookie(COOKIE, '', { path: cookiePath, maxAge: 0 });
    const token = ctx.cookies[COOKIE];
    if (!token) throw unauthorized('REFRESH_TOKEN_MISSING', 'Session has ended');
    let claims;
    try {
      claims = verifyToken(token, config.jwt.refreshSecret, 'refresh', config.jwt.issuer);
    } catch (error) {
      clear();
      throw unauthorized(error instanceof TokenError ? error.code : 'TOKEN_INVALID', 'Session has ended');
    }
    // Rotation: each refresh token works once. A second use means it was copied: end every session.
    const index = db.data.sessions.findIndex((s) => s.id === claims.jti && s.userId === claims.sub && s.expiresAt > Date.now());
    if (index === -1) {
      db.data.sessions = db.data.sessions.filter((s) => s.userId !== claims.sub);
      db.save();
      clear();
      throw unauthorized('REFRESH_TOKEN_REVOKED', 'Session has ended');
    }
    db.data.sessions.splice(index, 1);
    const user = db.data.users.find((u) => u.id === claims.sub);
    if (!user || !user.isActive) {
      db.save();
      clear();
      throw unauthorized('USER_INACTIVE', 'Session has ended');
    }
    return startSession(ctx, user);
  });

  router.post(`${P}/auth/logout`, { auth: 'public' }, (ctx) => {
    assertOrigin(ctx);
    const token = ctx.cookies[COOKIE];
    if (token) {
      try {
        const claims = verifyToken(token, config.jwt.refreshSecret, 'refresh', config.jwt.issuer);
        db.data.sessions = db.data.sessions.filter((s) => s.id !== claims.jti);
        db.save();
      } catch {
        /* an invalid token has no session to end */
      }
    }
    ctx.setCookie(COOKIE, '', { path: cookiePath, maxAge: 0 });
    ctx.status(200, 'Signed out');
    return null;
  });

  router.get(`${P}/auth/me`, { auth: 'user' }, (ctx) => {
    const user = db.data.users.find((u) => u.id === currentUser(ctx).id);
    if (!user || !user.isActive) throw unauthorized('USER_INACTIVE', 'Session has ended');
    return { user: publicUser(user), brand: brandOf(user) };
  });
}
