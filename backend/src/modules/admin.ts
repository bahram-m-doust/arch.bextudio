import { randomUUID } from 'node:crypto';
import { currentUser, publicUser } from '../common/access.ts';
import type { Db, User } from '../common/db.ts';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.ts';
import { ROLES, type Role } from '../common/roles.ts';
import type { Router } from '../common/server.ts';
import { validate } from '../common/validate.ts';
import type { AppConfig } from '../config/env.ts';
import { applyListQuery, type ListQueryOptions } from '../helpers/list-query.ts';
import { hashPassword } from '../helpers/password.ts';
import { Paginated } from '../helpers/response.ts';
import { BRIEF_FORM } from '../studio/brief-form.ts';
import { PHASES } from '../studio/phases.ts';
import { defaultSkills } from '../studio/skills.ts';

const USER_LIST: ListQueryOptions = {
  fields: {
    email: { type: 'string' }, name: { type: 'string' },
    role: { type: 'string', enum: ROLES, operators: ['eq', 'ne', 'in', 'nin'] },
    brandId: { type: 'string', operators: ['eq', 'ne', 'in', 'nin', 'isNull'] },
    isActive: { type: 'boolean' }, createdAt: { type: 'date' },
  },
  searchable: ['email', 'name'],
  defaultSort: [{ field: 'createdAt', direction: 'desc' }],
};

/** Users, general skills and system information. */
export function registerAdmin(router: Router, db: Db, config: AppConfig, llmName: string, imageModel: string | null): void {
  const P = config.apiPrefix;

  router.get(`${P}/health`, { auth: 'public' }, () => ({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) }));

  // The model's name and mode are for the platform admin; the studio's phases are not for a client. Everyone may know whether pictures can be made.
  router.get(`${P}/system`, { auth: 'user' }, (ctx) => {
    const { role } = currentUser(ctx);
    return {
      images: imageModel !== null,
      briefForm: BRIEF_FORM,
      ...(role === 'client' ? {} : { phases: PHASES.map(({ key, index, title, kind, gate, skill, summary }) => ({ key, index, title, kind, gate, skill, summary })) }),
      ...(role === 'admin' ? { llm: { mode: config.llm.mode, model: llmName, imageModel, maxContextChars: config.llm.maxContextChars } } : {}),
    };
  });

  // ----- Users -------------------------------------------------------------

  router.get(`${P}/users`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const me = currentUser(ctx);
    const query = ctx.listQuery(USER_LIST);
    const visible = db.data.users.filter((u) => me.role === 'admin' || u.brandId === me.brandId).map(publicUser);
    const page = applyListQuery(visible, query, USER_LIST);
    return new Paginated(page.items, query, page.totalItems);
  });

  router.post(`${P}/users`, { auth: ['admin', 'brand_admin'] }, async (ctx) => {
    const me = currentUser(ctx);
    const body = validate<{ email: string; name: string; password: string; role: Role; brandId?: string }>(ctx.body, {
      email: { type: 'string', required: true, max: 254, lower: true, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
      name: { type: 'string', required: true, min: 2, max: 80 },
      password: { type: 'string', required: true, min: 10, max: 128, trim: false },
      role: { type: 'string', required: true, enum: ROLES },
      brandId: { type: 'string', max: 60 },
    });
    // A brand admin creates users only inside their own brand and never a platform admin.
    const brandId = me.role === 'admin' ? body.brandId ?? null : me.brandId;
    if (me.role !== 'admin' && body.role === 'admin') throw forbidden('FORBIDDEN_ROLE');
    if (body.role === 'admin' && brandId) throw badRequest('A platform admin does not belong to a brand', [{ field: 'brandId', message: 'Leave empty for role admin' }]);
    if (body.role !== 'admin' && !brandId) throw badRequest('This role needs a brand', [{ field: 'brandId', message: 'Required for this role' }]);
    if (brandId && !db.data.brands.some((b) => b.id === brandId)) throw notFound('Brand');
    if (db.data.users.some((u) => u.email === body.email)) throw conflict('EMAIL_TAKEN', 'Email is already in use');
    const user: User = { id: randomUUID(), email: body.email, name: body.name, role: body.role, brandId, passwordHash: await hashPassword(body.password), isActive: true, createdAt: new Date().toISOString() };
    db.data.users.push(user);
    db.save();
    ctx.status(201, 'User created');
    return publicUser(user);
  });

  router.patch(`${P}/users/:id`, { auth: ['admin', 'brand_admin'] }, async (ctx) => {
    const me = currentUser(ctx);
    const user = db.data.users.find((u) => u.id === ctx.params.id && (me.role === 'admin' || u.brandId === me.brandId));
    if (!user) throw notFound('User');
    const body = validate<{ name?: string; isActive?: boolean; password?: string }>(ctx.body, {
      name: { type: 'string', min: 2, max: 80 }, isActive: { type: 'boolean' }, password: { type: 'string', min: 10, max: 128, trim: false },
    });
    if (body.isActive === false && user.id === me.id) throw conflict('CANNOT_DISABLE_SELF', 'You cannot disable your own account');
    if (body.name) user.name = body.name;
    if (body.isActive !== undefined) user.isActive = body.isActive;
    if (body.password) user.passwordHash = await hashPassword(body.password);
    if (body.isActive === false || body.password) db.data.sessions = db.data.sessions.filter((s) => s.userId !== user.id);
    db.save();
    return publicUser(user);
  });

  // ----- General skills: defined once, active for every brand ----------------

  router.get(`${P}/skills`, { auth: ['admin'] }, () => [...db.data.skills].sort((a, b) => a.phase.localeCompare(b.phase)));

  router.patch(`${P}/skills/:id`, { auth: ['admin'] }, (ctx) => {
    const skill = db.data.skills.find((s) => s.id === ctx.params.id);
    if (!skill) throw notFound('Skill');
    const body = validate<{ name?: string; description?: string; instructions?: string; enabled?: boolean }>(ctx.body, {
      name: { type: 'string', min: 2, max: 80 }, description: { type: 'string', max: 300 },
      instructions: { type: 'string', min: 20, max: 400_000 }, enabled: { type: 'boolean' },
    });
    Object.assign(skill, body);
    // A new version makes every output produced with the old text stale.
    skill.version += 1;
    skill.updatedAt = new Date().toISOString();
    db.save();
    return skill;
  });

  router.post(`${P}/skills/:id/reset`, { auth: ['admin'] }, (ctx) => {
    const skill = db.data.skills.find((s) => s.id === ctx.params.id);
    const original = defaultSkills(new Date().toISOString()).find((s) => s.id === ctx.params.id);
    if (!skill || !original) throw notFound('Skill');
    Object.assign(skill, original, { version: skill.version + 1 });
    db.save();
    return skill;
  });
}
