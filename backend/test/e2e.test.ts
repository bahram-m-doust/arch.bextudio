import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { PHASES } from '../src/studio/phases.ts';

const ORIGIN = 'http://localhost:3000';
let app: App;
let base = '';
const llm = new MockLlm();

interface Reply { status: number; body: any; headers: Headers }
async function call(method: string, path: string, options: { token?: string; body?: unknown; cookie?: string; origin?: string } = {}): Promise<Reply> {
  const headers: Record<string, string> = { Origin: options.origin ?? ORIGIN };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.cookie) headers.Cookie = options.cookie;
  const response = await fetch(base + path, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}
const cookieOf = (reply: Reply): string => (reply.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
async function login(email: string, password: string, brandSlug?: string): Promise<Reply> {
  return call('POST', '/auth/login', { body: { email, password, ...(brandSlug ? { brandSlug } : {}) } });
}

let admin = '';
let brandA = '';
let brandB = '';
let designerA = '';
let clientA = '';
let projectId = '';

before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN,
    SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000', THROTTLE_AUTH_LIMIT: '8',
  });
  app = await buildApp(config, { db: new Db(null), llm, imageDir: mkdtempSync(join(tmpdir(), 'bx-img-')), log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;
});
after(() => app.server.close());

test('health is public and uses the envelope', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body), ['success', 'statusCode', 'message', 'data', 'error', 'meta']);
  assert.equal(r.body.success, true);
  assert.equal(r.body.meta.pagination, null);
  assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(r.headers.get('x-request-id'), r.body.meta.requestId);
});

test('errors share the envelope: missing token, unknown route, wrong method', async () => {
  const noToken = await call('GET', '/projects');
  assert.equal(noToken.status, 401);
  assert.deepEqual(Object.keys(noToken.body), ['success', 'statusCode', 'message', 'data', 'error', 'meta']);
  assert.equal(noToken.body.error.code, 'TOKEN_MISSING');
  assert.equal(noToken.body.data, null);
  assert.equal((await call('GET', '/nope')).body.error.code, 'NOT_FOUND');
  assert.equal((await call('DELETE', '/health')).status, 405);
  assert.equal((await call('GET', '/projects', { token: 'x.y.z' })).body.error.code, 'TOKEN_INVALID');
});

test('CORS refuses an origin that is not listed', async () => {
  const r = await call('GET', '/health', { origin: 'https://evil.example' });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});

test('admin signs in; a wrong password and an unknown email look the same', async () => {
  const ok = await login('admin@test.local', 'admin-password-1');
  assert.equal(ok.status, 200);
  admin = ok.body.data.accessToken;
  assert.equal(ok.body.data.user.passwordHash, undefined);
  assert.match(ok.headers.getSetCookie()[0] ?? '', /HttpOnly/);
  const wrong = await login('admin@test.local', 'wrong-password');
  const unknown = await login('nobody@test.local', 'wrong-password');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.message, unknown.body.message);
  assert.equal(wrong.body.error.code, unknown.body.error.code);
});

test('validation lists every problem and rejects unknown fields', async () => {
  const r = await call('POST', '/brands', { token: admin, body: { name: 'x', slug: 'Bad Slug', primary: 'red', extra: 1 } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(r.body.error.details.map((d: any) => d.field).sort(), ['extra', 'name', 'primary', 'slug']);
});

test('admin creates two brands, users and brand knowledge', async () => {
  const a = await call('POST', '/brands', { token: admin, body: { name: 'برند الف', slug: 'brand-a', primary: '#7c3aed', instructions: 'همیشه رسمی بنویس.' } });
  const b = await call('POST', '/brands', { token: admin, body: { name: 'Brand B', slug: 'brand-b' } });
  assert.equal(a.status, 201);
  brandA = a.body.data.id;
  brandB = b.body.data.id;
  assert.equal((await call('POST', '/brands', { token: admin, body: { name: 'Again', slug: 'brand-a' } })).body.error.code, 'SLUG_TAKEN');

  for (const [email, role] of [['designer@a.local', 'designer'], ['client@a.local', 'client']] as const) {
    const u = await call('POST', '/users', { token: admin, body: { email, name: `User ${role}`, password: 'user-password-1', role, brandId: brandA } });
    assert.equal(u.status, 201);
  }
  assert.equal((await call('POST', '/users', { token: admin, body: { email: 'x@a.local', name: 'No brand', password: 'user-password-1', role: 'designer' } })).status, 400);

  const imported = await call('POST', `/brands/${brandA}/knowledge/import`, { token: admin, body: { pluginName: 'brand-a-studio', files: [
    { path: 'knowledge/truth.md', content: '# حقیقت برند\nبرند الف تولیدکنندهٔ بسته‌بندی است.' },
    { path: 'knowledge/identity.json', content: '{"primary":"#7c3aed"}' },
    { path: 'assets/logo.png', content: 'binary' },
    { path: 'brand-book.pdf', content: '%PDF' },
    { path: 'empty.md', content: '  ' },
  ] } });
  assert.equal(imported.status, 201);
  assert.deepEqual(imported.body.data.imported.map((d: any) => d.ref), ['K1', 'K2']);
  assert.equal(imported.body.data.skipped.length, 3);
});

test('brand sign-in page: public theme, and only that brand may sign in there', async () => {
  const pub = await call('GET', '/public/brands/brand-a');
  assert.deepEqual(pub.body.data, { slug: 'brand-a', name: 'برند الف', theme: { primary: '#7c3aed', logoText: 'برند الف' } });
  assert.equal((await call('GET', '/public/brands/none')).status, 404);

  const d = await login('designer@a.local', 'user-password-1', 'brand-a');
  assert.equal(d.status, 200);
  assert.equal(d.body.data.brand.slug, 'brand-a');
  designerA = d.body.data.accessToken;
  clientA = (await login('client@a.local', 'user-password-1', 'brand-a')).body.data.accessToken;
  assert.equal((await login('designer@a.local', 'user-password-1', 'brand-b')).body.error.code, 'INVALID_CREDENTIALS');
  assert.equal((await login('admin@test.local', 'admin-password-1', 'brand-b')).status, 200);
});

test('brand isolation and role guard', async () => {
  const brands = await call('GET', '/brands', { token: designerA });
  assert.deepEqual(brands.body.data.map((b: any) => b.slug), ['brand-a']);
  assert.equal((await call('GET', `/brands/${brandB}`, { token: designerA })).status, 404);
  assert.equal((await call('GET', `/brands/${brandB}/knowledge`, { token: designerA })).status, 404);
  assert.equal((await call('POST', '/brands', { token: designerA, body: { name: 'Mine', slug: 'mine' } })).body.error.code, 'FORBIDDEN_ROLE');
  assert.equal((await call('GET', '/users', { token: designerA })).status, 403);
  assert.equal((await call('PATCH', '/skills/brief-research', { token: designerA, body: { enabled: false } })).status, 403);
  assert.equal((await call('POST', '/projects', { token: clientA, body: { name: 'Client project' } })).status, 403);
});

test('list query: pagination meta, sort, filter, search and precise errors', async () => {
  const list = await call('GET', `/brands/${brandA}/knowledge?limit=1&page=2&sort=-chars&filter[kind][in]=markdown,json`, { token: designerA });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.meta.pagination, { page: 2, limit: 1, totalItems: 2, totalPages: 2, hasNextPage: false, hasPreviousPage: true });
  assert.deepEqual(list.body.meta.sort, [{ field: 'chars', direction: 'desc' }]);
  assert.equal(list.body.meta.filters[0].operator, 'in');
  assert.equal(list.body.data[0].content, undefined);
  assert.equal((await call('GET', '/brands?search=الف', { token: admin })).body.data.length, 1);
  const bad = await call('GET', '/brands?sort=secret&limit=1000&foo=1', { token: admin });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_QUERY');
  assert.deepEqual(bad.body.error.details.map((d: any) => d.field).sort(), ['foo', 'limit', 'sort']);
});

test('the whole process: 11 phases, 7 gates, every skill reads all brand knowledge', async () => {
  const created = await call('POST', '/projects', { token: designerA, body: { name: 'غرفهٔ نمایشگاه', brief: 'غرفهٔ ۱۲ در ۱۰ متر برای جذب خریدار تجاری.' } });
  assert.equal(created.status, 201);
  projectId = created.body.data.id;
  assert.deepEqual(created.body.data.phases.map((p: any) => p.status), ['ready', ...Array(10).fill('locked')]);

  assert.equal((await call('POST', `/projects/${projectId}/phases/ideas/run`, { token: designerA })).body.error.code, 'PHASE_LOCKED');

  let gates = 0;
  for (const phase of PHASES) {
    const run = await call('POST', `/projects/${projectId}/phases/${phase.key}/run`, { token: designerA });
    assert.equal(run.status, 200, `${phase.key}: ${JSON.stringify(run.body.error)}`);
    const state = run.body.data.phases.find((p: any) => p.key === phase.key);
    assert.equal(state.status, 'done');
    if (phase.gate !== null) {
      // The next phase stays locked until the gate is approved, and a designer cannot approve.
      const next = run.body.data.phases[phase.index + 1];
      if (next) assert.equal(next.status, 'locked');
      assert.equal((await call('POST', `/projects/${projectId}/phases/${phase.key}/decision`, { token: designerA, body: { approve: true } })).status, 403);
      const decided = await call('POST', `/projects/${projectId}/phases/${phase.key}/decision`, { token: clientA, body: { approve: true, note: 'تأیید' } });
      assert.equal(decided.status, 200);
      assert.equal(decided.body.data.phases[phase.index].status, 'approved');
      gates += 1;
    }
  }
  assert.equal(gates, 7);

  // Each AI phase received the complete brand knowledge and the brand's instructions.
  assert.equal(llm.calls.length, 9);
  for (const request of llm.calls) {
    assert.ok(request.user.includes('[K1] knowledge/truth.md') && request.user.includes('برند الف تولیدکنندهٔ بسته‌بندی است.'), request.phase);
    assert.ok(request.user.includes('[K2] knowledge/identity.json') && request.user.includes('{"primary":"#7c3aed"}'), request.phase);
    assert.ok(request.user.includes('همیشه رسمی بنویس.'), request.phase);
  }

  const project = (await call('GET', `/projects/${projectId}`, { token: designerA })).body.data;
  const space = project.phases[5].output.data;
  // Code computed it, and it matches the reference scenario. It was 1105820818 with 32 rows while fabrication and
  // installation were priced: 218200000 of labour and the 7% reserve on it (15274000) are no longer in the total.
  assert.equal(space.takeoff.total, 872346818);
  assert.equal(space.takeoff.rows.length, 30);
  assert.deepEqual(project.phases[8].output.data.schedule, { fabricationPersonDays: 39, installPersonDays: 20, transportTrips: 4, extraHosts: 0 });
  assert.deepEqual(project.phases[2].output.data.coverage.missing, []);
  assert.ok(project.phases[9].output.data.checklist.length > 5);
});

test('structured brief: stored clean, drives the takeoff, and visual etudes get images', async () => {
  const created = await call('POST', '/projects', { token: designerA, body: { name: 'فرم بریف', briefForm: {
    company: 'برند الف', exhibition: 'نمایشگاه صنایع غذایی', objective: 'export', audience: 'خریداران عمده',
    length: '۹', width: 6, height_allowed: 4, position: 'island', info_desks: 0, vip: 'none', equipment: ['LCD', 'not-an-option'], hacker: 'x',
  } } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.deepEqual(created.body.data.briefForm, { company: 'برند الف', exhibition: 'نمایشگاه صنایع غذایی', objective: 'export', audience: 'خریداران عمده', length: 9, width: 6, height_allowed: 4, position: 'island', vip: 'none', info_desks: 0, equipment: ['LCD'] });
  assert.deepEqual(created.body.data.briefCompleteness.missingRequired, []);

  const system = await call('GET', '/system', { token: designerA });
  assert.ok(system.body.data.briefForm.length >= 6);
  assert.equal(system.body.data.images, true);
  assert.equal((await call('GET', '/system', { token: admin })).body.data.llm.imageModel, 'mock');

  const before = llm.calls.length;
  for (const phase of ['intake', 'brief', 'experience', 'ideas', 'items', 'space', 'identity']) {
    const run = await call('POST', `/projects/${id}/phases/${phase}/run`, { token: designerA });
    assert.equal(run.status, 200, `${phase}: ${JSON.stringify(run.body.error)}`);
    if (PHASES.find((p) => p.key === phase)?.gate) await call('POST', `/projects/${id}/phases/${phase}/decision`, { token: clientA, body: { approve: true } });
  }
  assert.ok(llm.calls[before]?.user.includes('- طول: 9 متر') && llm.calls[before]?.user.includes('- ارتفاع مجاز: 4 متر'));
  assert.ok(llm.calls[before]?.user.includes('- سالن: مشخص نشده'));

  const project = (await call('GET', `/projects/${id}`, { token: designerA })).body.data;
  assert.equal(project.phases[0].output.data.ready, true);
  const space = project.phases[5].output;
  // The mock model proposed 12 x 10 with two open sides; the brief says 9 x 6, island, 4 m.
  assert.deepEqual([space.data.params.width, space.data.params.depth, space.data.params.height, space.data.params.facades], [9, 6, 4, 4]);
  assert.deepEqual(space.data.params.gear, ['tv']);
  assert.equal(space.data.params.registration, false);
  assert.ok(space.warnings.some((w: string) => w.includes('از فرم بریف گرفته شد')));
  const ids = space.data.takeoff.rows.map((r: any) => r.id);
  assert.ok(ids.includes('EQ01') && !ids.includes('NM01') && !ids.includes('NM04') && !ids.includes('S01') && !ids.includes('C10') && !ids.includes('C12'));

  const drawn = await call('POST', `/projects/${id}/etudes/1/image`, { token: designerA });
  assert.equal(drawn.status, 200);
  const etudes = drawn.body.data.phases[6].output.data.etudes;
  assert.equal(etudes[0].image, null);
  assert.equal(etudes[1].image.mediaType, 'image/svg+xml');
  assert.equal(drawn.body.data.phases[6].status, 'approved'); // drawing a picture does not reopen the gate
  const file = await fetch(`${base}/projects/${id}/images/${etudes[1].image.file}`, { headers: { Authorization: `Bearer ${designerA}` } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/svg+xml');
  assert.match(await file.text(), /^<svg/);
  assert.equal((await call('GET', `/projects/${id}/images/..%2Fdb.json`, { token: designerA })).status, 404);
  assert.equal((await call('GET', `/projects/${id}/images/${etudes[1].image.file}`)).status, 401);
  assert.equal((await call('POST', `/projects/${id}/etudes/1/image`, { token: clientA })).status, 403);
  llm.calls.length = before;
});

test('a change upstream makes downstream outputs stale, and a stale output cannot be approved', async () => {
  const edited = await call('PATCH', `/projects/${projectId}`, { token: designerA, body: { brief: 'غرفهٔ ۹ در ۶ متر.' } });
  const statuses = edited.body.data.phases.map((p: any) => p.status);
  assert.equal(statuses[0], 'stale');
  assert.ok(statuses.slice(1).every((s: string) => s === 'stale'));
  assert.equal((await call('POST', `/projects/${projectId}/phases/experience/decision`, { token: clientA, body: { approve: true } })).body.error.code, 'OUTPUT_STALE');

  // Editing a general skill does the same for the phase that uses it.
  await call('PATCH', `/projects/${projectId}`, { token: designerA, body: { brief: 'غرفهٔ ۱۲ در ۱۰ متر برای جذب خریدار تجاری.' } });
  assert.equal((await call('GET', `/projects/${projectId}`, { token: designerA })).body.data.phases[1].status, 'done');
  const skill = await call('PATCH', '/skills/brief-research', { token: admin, body: { description: 'ویرایش‌شده' } });
  assert.equal(skill.body.data.version, 2);
  assert.equal((await call('GET', `/projects/${projectId}`, { token: designerA })).body.data.phases[1].status, 'stale');
});

test('a brand without knowledge cannot run an AI phase', async () => {
  const p = await call('POST', '/projects', { token: admin, body: { name: 'Empty brand project', brief: 'x', brandId: brandB } });
  const id = p.body.data.id;
  const intake = await call('POST', `/projects/${id}/phases/intake/run`, { token: admin });
  assert.ok(intake.body.data.phases[0].output.warnings.length >= 1);
  const brief = await call('POST', `/projects/${id}/phases/brief/run`, { token: admin });
  assert.equal(brief.status, 409);
  assert.equal(brief.body.error.code, 'BRAND_KNOWLEDGE_EMPTY');
});

test('refresh rotates the token; replaying the old one ends every session', async () => {
  const first = await login('designer@a.local', 'user-password-1');
  const cookie1 = cookieOf(first);
  const refreshed = await call('POST', '/auth/refresh', { cookie: cookie1 });
  assert.equal(refreshed.status, 200);
  const cookie2 = cookieOf(refreshed);
  assert.notEqual(cookie1, cookie2);
  const replay = await call('POST', '/auth/refresh', { cookie: cookie1 });
  assert.equal(replay.body.error.code, 'REFRESH_TOKEN_REVOKED');
  assert.equal((await call('POST', '/auth/refresh', { cookie: cookie2 })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { cookie: cookie2, origin: 'https://evil.example' })).body.error.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal((await call('POST', '/auth/refresh')).body.error.code, 'REFRESH_TOKEN_MISSING');
});

test('login is rate limited per IP', async () => {
  let limited = 0;
  for (let i = 0; i < 12; i++) if ((await login('nobody@test.local', 'wrong-password')).status === 429) limited += 1;
  assert.ok(limited >= 1);
});
