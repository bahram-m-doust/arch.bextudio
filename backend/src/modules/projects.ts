import { zipStore } from '../helpers/zip.ts';
import { toMtlFile, toObjFile } from '../studio/scene.ts';
import { randomUUID } from 'node:crypto';
import { currentUser, findBrand } from '../common/access.ts';
import type { BlockerOwner, Db, Project } from '../common/db.ts';
import { badRequest, notFound } from '../common/errors.ts';
import type { AuthUser } from '../common/roles.ts';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Raw, type Router } from '../common/server.ts';
import { validate } from '../common/validate.ts';
import type { AppConfig } from '../config/env.ts';
import { applyListQuery, type ListQueryOptions } from '../helpers/list-query.ts';
import { Paginated } from '../helpers/response.ts';
import { DECIDE_ROLES, RUN_ROLES } from '../studio/phases.ts';
import { BLOCKER_OWNERS, openCount, withLiveBlockers } from '../studio/blockers.ts';
import { clientImpact, clientListItem, clientProject } from '../studio/client-view.ts';
import { briefCompleteness, normalizeBriefForm } from '../studio/brief-form.ts';
import type { Engine } from '../studio/engine.ts';

/**
 * What the list endpoint accepts. A field not listed here cannot be filtered
 * or sorted, so a client never reaches a column that was not exposed.
 *
 *   GET /projects?page=1&limit=20
 *       &sort=-updatedAt,name
 *       &search=expo
 *       &filter[status]=active
 *       &filter[brandId][in]=<id>,<id>
 *       &filter[createdAt][gte]=2026-01-01
 *
 * Operators: eq ne gt gte lt lte in nin contains startsWith endsWith isNull.
 * Anything else answers 400 INVALID_QUERY with one detail per problem.
 */
const PROJECT_LIST: ListQueryOptions = {
  fields: {
    name: { type: 'string' },
    brandId: { type: 'string', operators: ['eq', 'ne', 'in', 'nin'] },
    status: { type: 'string', enum: ['active', 'archived'], operators: ['eq', 'ne', 'in', 'nin'] },
    createdAt: { type: 'date' },
    updatedAt: { type: 'date' },
    createdBy: { type: 'string', filterable: false, sortable: false },
  },
  searchable: ['name', 'brief'],
  defaultSort: [{ field: 'updatedAt', direction: 'desc' }],
  defaultLimit: 20,
  maxLimit: 100,
};

export function registerProjects(router: Router, db: Db, config: AppConfig, engine: Engine, imageDir: string | null): void {
  const P = config.apiPrefix;

  const find = (id: string, user: AuthUser): Project => {
    const project = db.data.projects.find((p) => p.id === id);
    if (!project || (user.role !== 'admin' && project.brandId !== user.brandId)) throw notFound('Project');
    return project;
  };
  const progress = (project: Project) => {
    const states = engine.states(project);
    const openBlockers = openCount(engine.blockers(project));
    // A review with open blockers is not finished, even when its gate was approved before this rule existed.
    const finished = states.filter((s) => (s.status === 'approved' && !(s.key === 'docs' && openBlockers)) || (s.gate === null && s.status === 'done')).length;
    return { finished, total: states.length, stale: states.filter((s) => s.status === 'stale').length, openBlockers };
  };
  /** Every project answer goes through here, so a client's always passes the allow-list. */
  const detail = (project: Project, user: AuthUser) => {
    const brand = db.data.brands.find((b) => b.id === project.brandId);
    const briefForm = normalizeBriefForm(project.briefForm);
    const blockers = engine.blockers(project);
    const phases = engine.states(project).map((state) => {
      const data = state.output?.data as { checklist?: unknown } | undefined;
      if (state.key !== 'build' || !state.output || !Array.isArray(data?.checklist)) return state;
      return { ...state, output: { ...state.output, data: { ...data, checklist: withLiveBlockers(data.checklist, blockers) } } };
    });
    const full = { ...project, briefForm, briefCompleteness: briefCompleteness(briefForm), brand: brand ? { id: brand.id, name: brand.name, slug: brand.slug } : null, progress: progress(project), blockers, phases };
    return user.role === 'client' ? clientProject(full) : full;
  };

  router.get(`${P}/projects`, { auth: 'user' }, (ctx) => {
    const user = currentUser(ctx);
    const query = ctx.listQuery(PROJECT_LIST);
    // Brand scope first, client filters second.
    const visible = db.data.projects.filter((p) => user.role === 'admin' || p.brandId === user.brandId);
    const page = applyListQuery(visible, query, PROJECT_LIST);
    const brandName = new Map(db.data.brands.map((b) => [b.id, b.name]));
    const items = page.items.map((p) => ({ ...p, brandName: brandName.get(p.brandId) ?? '', progress: progress(p) }));
    return new Paginated(user.role === 'client' ? items.map(clientListItem) : items, query, page.totalItems);
  });

  router.post(`${P}/projects`, { auth: RUN_ROLES }, (ctx) => {
    const user = currentUser(ctx);
    const body = validate<{ name: string; brief?: string; brandId?: string; briefForm?: object }>(ctx.body, {
      name: { type: 'string', required: true, min: 2, max: 120 },
      brief: { type: 'string', max: 30_000 },
      briefForm: { type: 'object' },
      brandId: { type: 'string', max: 60 },
    });
    const brandId = user.role === 'admin' ? body.brandId : user.brandId;
    if (!brandId) throw badRequest('Choose a brand', [{ field: 'brandId', message: 'Required' }]);
    findBrand(db, brandId, user);
    const now = new Date().toISOString();
    const project: Project = { id: randomUUID(), brandId, name: body.name, status: 'active', briefForm: normalizeBriefForm(body.briefForm), brief: body.brief ?? '', answers: '', metrics: '', createdBy: user.id, createdAt: now, updatedAt: now };
    db.data.projects.push(project);
    db.save();
    ctx.status(201, 'Project created');
    return detail(project, currentUser(ctx));
  });

  router.get(`${P}/projects/:id`, { auth: 'user' }, (ctx) => detail(find(ctx.params.id ?? '', currentUser(ctx)), currentUser(ctx)));

  router.patch(`${P}/projects/:id`, { auth: RUN_ROLES }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    validate(ctx.body, {
      name: { type: 'string', min: 2, max: 120 }, status: { type: 'string', enum: ['active', 'archived'] },
      brief: { type: 'string', max: 30_000 }, answers: { type: 'string', max: 30_000 }, metrics: { type: 'string', max: 30_000 },
      briefForm: { type: 'object' },
    });
    const raw = ctx.body as Record<string, unknown>;
    if (typeof raw.name === 'string' && raw.name.trim().length >= 2) project.name = raw.name.trim();
    if (raw.status === 'active' || raw.status === 'archived') project.status = raw.status;
    // Empty text is allowed for these: clearing a field is a real edit, and it makes dependent outputs stale.
    for (const key of ['brief', 'answers', 'metrics'] as const) if (typeof raw[key] === 'string') project[key] = (raw[key] as string).trim();
    if (raw.briefForm !== undefined) project.briefForm = normalizeBriefForm(raw.briefForm);
    project.updatedAt = new Date().toISOString();
    db.save();
    return detail(project, currentUser(ctx));
  });

  router.delete(`${P}/projects/:id`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    db.data.outputs = db.data.outputs.filter((o) => o.projectId !== project.id);
    db.data.blockers = db.data.blockers.filter((b) => b.projectId !== project.id);
    db.data.projects = db.data.projects.filter((p) => p.id !== project.id);
    db.save();
    return null;
  });

  // Running a phase may call the model, so it has its own tighter rate limit.
  router.post(`${P}/projects/:id/phases/:phase/run`, { auth: RUN_ROLES, limit: 30 }, async (ctx) => {
    const user = currentUser(ctx);
    const project = find(ctx.params.id ?? '', user);
    await engine.run(project, ctx.params.phase ?? '', user);
    project.updatedAt = new Date().toISOString();
    db.save();
    ctx.status(200, 'Phase finished');
    return detail(project, currentUser(ctx));
  });

  // Draws one visual etude. Costs an image-model call, so it is limited like a phase run.
  router.post(`${P}/projects/:id/etudes/:index/image`, { auth: RUN_ROLES, limit: 30 }, async (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    const index = Number(ctx.params.index);
    if (!Number.isInteger(index) || index < 0 || index > 9) throw badRequest('Invalid etude number');
    await engine.renderEtude(project, index);
    ctx.status(200, 'Image created');
    return detail(project, currentUser(ctx));
  });

  router.get(`${P}/projects/:id/images/:file`, { auth: 'user' }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    const file = ctx.params.file ?? '';
    // The file must belong to an etude or a programme item of this project: no path can be smuggled in.
    type Pictured = { image?: { file?: string; mediaType?: string } | null };
    const of = (phase: string): Record<string, unknown> => (db.data.outputs.find((o) => o.projectId === project.id && o.phase === phase)?.data ?? {}) as Record<string, unknown>;
    const pictured = [...((of('identity').etudes ?? []) as Pictured[]), ...((of('items').programme ?? []) as Pictured[])];
    const image = pictured.map((e) => e.image).find((i) => i?.file === file);
    if (!image || !imageDir || !/^[A-Za-z0-9.-]+$/.test(file)) throw notFound('Image');
    const path = resolve(imageDir, file);
    if (!existsSync(path)) throw notFound('Image');
    return new Raw(readFileSync(path), image.mediaType ?? 'image/png');
  });

  // ----- 3D model -----
  router.post(`${P}/projects/:id/scene`, { auth: RUN_ROLES, limit: 20 }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    const etude = (ctx.body as { etude?: unknown } | null)?.etude;
    if (etude !== undefined && etude !== null && (!Number.isInteger(etude) || (etude as number) < 0 || (etude as number) > 9)) throw badRequest('Invalid etude number');
    engine.startScene(project, typeof etude === 'number' ? etude : null, currentUser(ctx));
    ctx.status(202, '3D design started');
    return detail(project, currentUser(ctx));
  });

  router.get(`${P}/projects/:id/scene3d`, { auth: 'user' }, (ctx) => engine.sceneGeometry(find(ctx.params.id ?? '', currentUser(ctx))));

  router.get(`${P}/projects/:id/model.obj`, { auth: 'user' }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    return new Raw(Buffer.from(toObjFile(engine.sceneGeometry(project), project.name, 'booth-model.mtl'), 'utf8'), 'text/plain; charset=utf-8', 'no-store');
  });

  // One file for the browser: the model and its materials together, never cached.
  router.get(`${P}/projects/:id/model.zip`, { auth: 'user' }, (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    const geo = engine.sceneGeometry(project);
    return new Raw(zipStore([
      { name: 'booth-model.obj', data: Buffer.from(toObjFile(geo, project.name, 'booth-model.mtl'), 'utf8') },
      { name: 'booth-model.mtl', data: Buffer.from(toMtlFile(geo), 'utf8') },
    ]), 'application/zip', 'no-store');
  });

  router.post(`${P}/projects/:id/items/:item/image`, { auth: RUN_ROLES, limit: 60 }, async (ctx) => {
    const project = find(ctx.params.id ?? '', currentUser(ctx));
    const etude = (ctx.body as { etude?: unknown } | null)?.etude;
    if (etude !== undefined && etude !== null && (!Number.isInteger(etude) || (etude as number) < 0 || (etude as number) > 9)) throw badRequest('Invalid etude number');
    await engine.renderItem(project, ctx.params.item ?? '', typeof etude === 'number' ? etude : null);
    return detail(project, currentUser(ctx));
  });

  router.get(`${P}/projects/:id/model.mtl`, { auth: 'user' }, (ctx) => new Raw(Buffer.from(toMtlFile(engine.sceneGeometry(find(ctx.params.id ?? '', currentUser(ctx)))), 'utf8'), 'text/plain; charset=utf-8'));

  router.patch(`${P}/projects/:id/blockers/:blockerId`, { auth: RUN_ROLES }, (ctx) => {
    const user = currentUser(ctx);
    const project = find(ctx.params.id ?? '', user);
    const body = validate<{ status: 'closed' | 'condition'; owner?: BlockerOwner; note?: string }>(ctx.body, {
      status: { type: 'string', required: true, enum: ['closed', 'condition'] },
      owner: { type: 'string', enum: Object.keys(BLOCKER_OWNERS) },
      note: { type: 'string', max: 2000 },
    });
    if (body.status === 'closed' && !body.note) throw badRequest('Say how the blocker was resolved', [{ field: 'note', message: 'Required' }], 'REASON_REQUIRED');
    if (body.status === 'closed' && body.owner) throw badRequest('Only a condition has an owner', [{ field: 'owner', message: 'Only for a condition' }]);
    if (body.status === 'condition' && !body.owner) throw badRequest('Choose who settles this condition', [{ field: 'owner', message: 'Required' }]);
    engine.resolveBlocker(project, ctx.params.blockerId ?? '', { status: body.status, owner: body.owner ?? null, note: body.note ?? '' }, user);
    project.updatedAt = new Date().toISOString();
    db.save();
    return detail(project, currentUser(ctx));
  });

  router.post(`${P}/projects/:id/phases/:phase/decision`, { auth: DECIDE_ROLES }, (ctx) => {
    const user = currentUser(ctx);
    const project = find(ctx.params.id ?? '', user);
    const body = validate<{ approve: boolean; note?: string; confirm?: boolean }>(ctx.body, { approve: { type: 'boolean', required: true }, note: { type: 'string', max: 2000 }, confirm: { type: 'boolean' } });
    engine.decide(project, ctx.params.phase ?? '', { approve: body.approve, note: body.note ?? '', confirm: body.confirm === true }, user);
    project.updatedAt = new Date().toISOString();
    db.save();
    ctx.status(200, body.approve ? 'Approved' : 'Rejected');
    return detail(project, currentUser(ctx));
  });

  // What rejecting this output, or changing its decision, would make stale. Read before the question is asked.
  router.get(`${P}/projects/:id/phases/:phase/decision/impact`, { auth: DECIDE_ROLES }, (ctx) => {
    const user = currentUser(ctx);
    const impact = engine.decisionImpact(find(ctx.params.id ?? '', user), ctx.params.phase ?? '');
    return user.role === 'client' ? clientImpact(impact) : impact;
  });

  router.post(`${P}/projects/:id/phases/:phase/decision/undo`, { auth: DECIDE_ROLES }, (ctx) => {
    const user = currentUser(ctx);
    const project = find(ctx.params.id ?? '', user);
    engine.undoDecision(project, ctx.params.phase ?? '', user);
    project.updatedAt = new Date().toISOString();
    db.save();
    ctx.status(200, 'Decision undone');
    return detail(project, currentUser(ctx));
  });
}
