import type { Brand, Db, User } from './db.ts';
import { forbidden, notFound } from './errors.ts';
import type { AuthUser } from './roles.ts';
import type { Ctx } from './server.ts';

/** The signed-in user of a protected route. */
export function currentUser(ctx: Ctx): AuthUser {
  if (!ctx.user) throw forbidden();
  return ctx.user;
}

/** Brand isolation: a platform admin reaches every brand, everyone else only their own. */
export function assertBrandAccess(user: AuthUser, brandId: string): void {
  if (user.role !== 'admin' && user.brandId !== brandId) throw forbidden('FORBIDDEN_BRAND', 'This belongs to another brand');
}

export function findBrand(db: Db, id: string, user: AuthUser): Brand {
  const brand = db.data.brands.find((b) => b.id === id);
  // Same answer for "does not exist" and "not yours", so ids cannot be probed.
  if (!brand || (user.role !== 'admin' && user.brandId !== id)) throw notFound('Brand');
  return brand;
}

export type PublicUser = Omit<User, 'passwordHash'>;
export function publicUser(user: User): PublicUser {
  const { passwordHash: _hidden, ...rest } = user;
  return rest;
}
