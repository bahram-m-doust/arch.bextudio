import { randomUUID } from 'node:crypto';
import { assertBrandAccess, currentUser, findBrand } from '../common/access.ts';
import type { Brand, Db, KnowledgeDoc } from '../common/db.ts';
import { badRequest, conflict, notFound } from '../common/errors.ts';
import type { Router } from '../common/server.ts';
import { validate } from '../common/validate.ts';
import type { AppConfig } from '../config/env.ts';
import { applyListQuery, type ListQueryOptions } from '../helpers/list-query.ts';
import { Paginated } from '../helpers/response.ts';

const BRAND_LIST: ListQueryOptions = {
  fields: { name: { type: 'string' }, slug: { type: 'string' }, createdAt: { type: 'date' }, updatedAt: { type: 'date' } },
  searchable: ['name', 'slug'],
  defaultSort: [{ field: 'name', direction: 'asc' }],
};

const KNOWLEDGE_LIST: ListQueryOptions = {
  fields: { ref: { type: 'string', filterable: false }, title: { type: 'string' }, kind: { type: 'string', operators: ['eq', 'ne', 'in', 'nin'] }, chars: { type: 'number' }, createdAt: { type: 'date' } },
  searchable: ['title', 'source'],
  defaultSort: [{ field: 'createdAt', direction: 'asc' }],
  maxLimit: 200,
  defaultLimit: 50,
};

const TEXT_EXTENSIONS: Record<string, string> = { md: 'markdown', markdown: 'markdown', txt: 'text', json: 'json', csv: 'csv', yaml: 'yaml', yml: 'yaml', html: 'html', htm: 'html' };
const MAX_DOC_CHARS = 400_000;
const HEX = /^#[0-9a-fA-F]{6}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function registerBrands(router: Router, db: Db, config: AppConfig): void {
  const P = config.apiPrefix;

  const nextRef = (brandId: string): string => {
    const used = db.data.knowledge.filter((d) => d.brandId === brandId).map((d) => Number(d.ref.slice(1)) || 0);
    return `K${Math.max(0, ...used) + 1}`;
  };
  const addDoc = (brandId: string, title: string, kind: string, source: string, content: string): KnowledgeDoc => {
    const doc: KnowledgeDoc = { id: randomUUID(), brandId, ref: nextRef(brandId), title, kind, source, content, chars: content.length, createdAt: new Date().toISOString() };
    db.data.knowledge.push(doc);
    return doc;
  };
  const summary = (brand: Brand) => {
    const docs = db.data.knowledge.filter((d) => d.brandId === brand.id);
    return { ...brand, knowledgeDocs: docs.length, knowledgeChars: docs.reduce((s, d) => s + d.chars, 0), projects: db.data.projects.filter((p) => p.brandId === brand.id).length };
  };
  const listItem = ({ content: _content, ...rest }: KnowledgeDoc) => rest;

  router.get(`${P}/brands`, { auth: 'user' }, (ctx) => {
    const user = currentUser(ctx);
    const query = ctx.listQuery(BRAND_LIST);
    const visible = db.data.brands.filter((b) => user.role === 'admin' || b.id === user.brandId);
    const page = applyListQuery(visible, query, BRAND_LIST);
    return new Paginated(page.items.map(summary), query, page.totalItems);
  });

  router.post(`${P}/brands`, { auth: ['admin'] }, (ctx) => {
    const body = validate<{ name: string; slug: string; primary?: string; logoText?: string; instructions?: string; pluginName?: string }>(ctx.body, {
      name: { type: 'string', required: true, min: 2, max: 80 },
      slug: { type: 'string', required: true, min: 2, max: 60, pattern: SLUG, lower: true },
      primary: { type: 'string', pattern: HEX },
      logoText: { type: 'string', max: 40 },
      instructions: { type: 'string', max: 20_000 },
      pluginName: { type: 'string', max: 120 },
    });
    if (db.data.brands.some((b) => b.slug === body.slug)) throw conflict('SLUG_TAKEN', 'This brand address is already in use');
    const now = new Date().toISOString();
    const brand: Brand = { id: randomUUID(), slug: body.slug, name: body.name, theme: { primary: body.primary ?? '#0891b2', logoText: body.logoText ?? body.name }, instructions: body.instructions ?? '', pluginName: body.pluginName ?? '', createdAt: now, updatedAt: now };
    db.data.brands.push(brand);
    db.save();
    ctx.status(201, 'Brand created');
    return summary(brand);
  });

  router.get(`${P}/brands/:id`, { auth: 'user' }, (ctx) => summary(findBrand(db, ctx.params.id ?? '', currentUser(ctx))));

  router.patch(`${P}/brands/:id`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const body = validate<{ name?: string; primary?: string; logoText?: string; instructions?: string; pluginName?: string }>(ctx.body, {
      name: { type: 'string', min: 2, max: 80 },
      primary: { type: 'string', pattern: HEX },
      logoText: { type: 'string', max: 40 },
      instructions: { type: 'string', max: 20_000 },
      pluginName: { type: 'string', max: 120 },
    });
    const raw = ctx.body as Record<string, unknown>;
    if (body.name) brand.name = body.name;
    if (body.primary) brand.theme.primary = body.primary;
    if (body.logoText) brand.theme.logoText = body.logoText;
    // Empty text is a valid value for these two: it clears them.
    if (typeof raw.instructions === 'string') brand.instructions = raw.instructions.trim();
    if (typeof raw.pluginName === 'string') brand.pluginName = raw.pluginName.trim();
    brand.updatedAt = new Date().toISOString();
    db.save();
    return summary(brand);
  });

  router.delete(`${P}/brands/:id`, { auth: ['admin'] }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const projectIds = new Set(db.data.projects.filter((p) => p.brandId === brand.id).map((p) => p.id));
    db.data.outputs = db.data.outputs.filter((o) => !projectIds.has(o.projectId));
    db.data.blockers = db.data.blockers.filter((b) => !projectIds.has(b.projectId));
    db.data.projects = db.data.projects.filter((p) => p.brandId !== brand.id);
    db.data.knowledge = db.data.knowledge.filter((d) => d.brandId !== brand.id);
    db.data.users = db.data.users.filter((u) => u.brandId !== brand.id);
    db.data.brands = db.data.brands.filter((b) => b.id !== brand.id);
    db.save();
    return null;
  });

  // ----- Brand knowledge ---------------------------------------------------

  router.get(`${P}/brands/:id/knowledge`, { auth: 'user' }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const query = ctx.listQuery(KNOWLEDGE_LIST);
    const page = applyListQuery(db.data.knowledge.filter((d) => d.brandId === brand.id), query, KNOWLEDGE_LIST);
    return new Paginated(page.items.map(listItem), query, page.totalItems);
  });

  router.get(`${P}/brands/:id/knowledge/:docId`, { auth: 'user' }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const doc = db.data.knowledge.find((d) => d.id === ctx.params.docId && d.brandId === brand.id);
    if (!doc) throw notFound('Knowledge document');
    return doc;
  });

  router.post(`${P}/brands/:id/knowledge`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const body = validate<{ title: string; kind?: string; source?: string; content: string }>(ctx.body, {
      title: { type: 'string', required: true, min: 1, max: 200 },
      kind: { type: 'string', max: 40 },
      source: { type: 'string', max: 300 },
      content: { type: 'string', required: true, min: 1, max: MAX_DOC_CHARS },
    });
    const doc = addDoc(brand.id, body.title, body.kind ?? 'text', body.source ?? '', body.content);
    db.save();
    ctx.status(201, 'Knowledge added');
    return listItem(doc);
  });

  /**
   * Imports a folder of text files: a brand plugin's folder, or exported brand
   * documents. Every readable text file becomes one knowledge document. Files
   * of other types (PDF, images, archives) are reported as skipped, not guessed at.
   */
  router.post(`${P}/brands/:id/knowledge/import`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const body = validate<{ files: unknown[]; pluginName?: string }>(ctx.body, {
      files: { type: 'array', required: true, maxItems: 500 },
      pluginName: { type: 'string', max: 120 },
    });
    const imported: Array<{ ref: string; title: string; chars: number }> = [];
    const skipped: Array<{ path: string; reason: string }> = [];
    const existing = new Set(db.data.knowledge.filter((d) => d.brandId === brand.id).map((d) => d.source));
    for (const entry of body.files) {
      const file = entry as { path?: unknown; content?: unknown };
      const path = typeof file.path === 'string' ? file.path.slice(0, 300) : '';
      if (!path) throw badRequest('Each file needs a path', [{ field: 'files', message: 'Missing path' }]);
      const extension = path.includes('.') ? (path.split('.').pop() ?? '').toLowerCase() : '';
      const kind = TEXT_EXTENSIONS[extension];
      if (!kind) { skipped.push({ path, reason: 'نوع فایل متنی نیست' }); continue; }
      if (typeof file.content !== 'string' || file.content.trim() === '') { skipped.push({ path, reason: 'فایل خالی است' }); continue; }
      if (file.content.length > MAX_DOC_CHARS) { skipped.push({ path, reason: `بزرگ‌تر از ${MAX_DOC_CHARS} نویسه` }); continue; }
      if (existing.has(path)) { skipped.push({ path, reason: 'قبلاً وارد شده است' }); continue; }
      const doc = addDoc(brand.id, path, kind, path, file.content);
      existing.add(path);
      imported.push({ ref: doc.ref, title: doc.title, chars: doc.chars });
    }
    if (body.pluginName) brand.pluginName = body.pluginName;
    brand.updatedAt = new Date().toISOString();
    db.save();
    ctx.status(201, `${imported.length} imported, ${skipped.length} skipped`);
    return { imported, skipped };
  });

  router.patch(`${P}/brands/:id/knowledge/:docId`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const brand = findBrand(db, ctx.params.id ?? '', currentUser(ctx));
    const doc = db.data.knowledge.find((d) => d.id === ctx.params.docId && d.brandId === brand.id);
    if (!doc) throw notFound('Knowledge document');
    const body = validate<{ title?: string; kind?: string; source?: string; content?: string }>(ctx.body, {
      title: { type: 'string', min: 1, max: 200 }, kind: { type: 'string', max: 40 }, source: { type: 'string', max: 300 }, content: { type: 'string', min: 1, max: MAX_DOC_CHARS },
    });
    Object.assign(doc, body);
    doc.chars = doc.content.length;
    db.save();
    return listItem(doc);
  });

  router.delete(`${P}/brands/:id/knowledge/:docId`, { auth: ['admin', 'brand_admin'] }, (ctx) => {
    const user = currentUser(ctx);
    const brand = findBrand(db, ctx.params.id ?? '', user);
    assertBrandAccess(user, brand.id);
    const before = db.data.knowledge.length;
    db.data.knowledge = db.data.knowledge.filter((d) => !(d.id === ctx.params.docId && d.brandId === brand.id));
    if (db.data.knowledge.length === before) throw notFound('Knowledge document');
    db.save();
    return null;
  });
}
