import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import type { LlmRequest } from '../src/studio/llm.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { PHASES } from '../src/studio/phases.ts';

const ORIGIN = 'http://localhost:3000';
const TEXTS = ['مسیر ویلچر تنگ است', 'ضوابط ارتفاع سالن معلوم نیست', 'بار برق محاسبه نشده است'];

/** A sample model whose reviewer finds blockers. */
class ReviewerWithBlockers extends MockLlm {
  async completeJson(request: LlmRequest): Promise<Record<string, unknown>> {
    const data = await super.completeJson(request);
    return request.phase === 'docs' ? { ...data, blockers: TEXTS, verdict: 'HOLD' } : data;
  }
}

const db = new Db(null);
let app: App;
let base = '';
const tokens: Record<string, string> = {};
/** One reviewed project for most tests, in file order: running phases is rate-limited, so each test cannot make its own. */
let shared = '';

async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const login = async (email: string, password: string): Promise<string> => (await call('POST', '/auth/login', undefined, { email, password })).body.data.accessToken;
const decide = (id: string, phase: string, approve = true) => call('POST', `/projects/${id}/phases/${phase}/decision`, tokens.client, { approve, confirm: true, note: 'دلیل نمونه' });
const statuses = (project: any): string[] => project.phases.map((p: any) => p.status);
const listed = async (id: string): Promise<any> => (await call('GET', '/projects?limit=100', tokens.client)).body.data.find((p: any) => p.id === id);
const read = async (id: string): Promise<any> => (await call('GET', `/projects/${id}`, tokens.client)).body.data;
const stored = (id: string, phase: string) => db.data.outputs.find((o) => o.projectId === id && o.phase === phase)!;

/** A new project, run and approved up to and including the review, whose gate is left open. */
async function reviewedProject(): Promise<string> {
  const id = (await call('POST', '/projects', tokens.designer, { name: 'غرفهٔ نمونه', brief: 'غرفهٔ ۱۲ در ۱۰ متر.' })).body.data.id;
  for (const phase of PHASES.slice(0, 9)) {
    assert.equal((await call('POST', `/projects/${id}/phases/${phase.key}/run`, tokens.designer)).status, 200, phase.key);
    if (phase.gate !== null && phase.key !== 'docs') assert.equal((await decide(id, phase.key)).status, 200, phase.key);
  }
  return id;
}

before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN,
    SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000', THROTTLE_AUTH_LIMIT: '20',
  });
  app = await buildApp(config, { db, llm: new ReviewerWithBlockers(), log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;

  tokens.admin = await login('admin@test.local', 'admin-password-1');
  const brand = async (slug: string): Promise<string> => (await call('POST', '/brands', tokens.admin, { name: `برند ${slug}`, slug })).body.data.id;
  const [a, b] = [await brand('brand-a'), await brand('brand-b')];
  await call('POST', `/brands/${a}/knowledge/import`, tokens.admin, { pluginName: 'sample', files: [{ path: 'knowledge/truth.md', content: 'دانش نمونه' }] });
  for (const [key, role, brandId] of [['designer', 'designer', a], ['brandAdmin', 'brand_admin', a], ['client', 'client', a], ['stranger', 'designer', b]] as const) {
    assert.equal((await call('POST', '/users', tokens.admin, { email: `${key}@test.local`.toLowerCase(), name: key, password: 'user-password-1', role, brandId })).status, 201);
    tokens[key] = await login(`${key}@test.local`.toLowerCase(), 'user-password-1');
  }
  shared = await reviewedProject();
});
after(() => app.server.close());

test('closing needs a note, a condition needs an owner, and only the studio side of the same brand may do it', async () => {
  const id = shared;
  const path = `/projects/${id}/blockers/${(await read(id)).blockers[0].id}`;
  const attempt = async (token: string | undefined, body: unknown, at = path) => { const r = await call('PATCH', at, token, body); return [r.status, r.body.error?.code]; };
  assert.deepEqual(await attempt(tokens.designer, { status: 'closed' }), [400, 'REASON_REQUIRED']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'closed', note: '   ' }), [400, 'REASON_REQUIRED']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'closed', note: 'رفع شد', owner: 'venue' }), [400, 'VALIDATION_ERROR']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'condition' }), [400, 'VALIDATION_ERROR']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'condition', owner: 'someone' }), [400, 'VALIDATION_ERROR']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'open' }), [400, 'VALIDATION_ERROR']);
  assert.deepEqual(await attempt(tokens.client, { status: 'closed', note: 'رفع شد' }), [403, 'FORBIDDEN_ROLE']);
  assert.deepEqual(await attempt(tokens.stranger, { status: 'closed', note: 'رفع شد' }), [404, 'NOT_FOUND']);
  assert.deepEqual(await attempt(tokens.designer, { status: 'closed', note: 'رفع شد' }, `/projects/${id}/blockers/none`), [404, 'NOT_FOUND']);
  assert.equal((await read(id)).progress.openBlockers, 3);
});

test('a gate with open blockers can still be rejected', async () => {
  const id = shared;
  assert.equal((await decide(id, 'docs', false)).body.data.phases[8].status, 'rejected');
});

test('gate 6 cannot be approved until every blocker is closed or made a condition', async () => {
  const id = shared;
  let project = await read(id);
  assert.deepEqual(project.blockers.map((b: any) => [b.text, b.status]), TEXTS.map((text) => [text, 'open']));
  assert.equal(project.progress.openBlockers, 3);
  const before = statuses(project);
  const hashes = db.data.outputs.filter((o) => o.projectId === id).map((o) => o.inputHash);

  const refused = await decide(id, 'docs');
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'OPEN_BLOCKERS']);
  assert.deepEqual(statuses(await read(id)), before);

  const path = (i: number): string => `/projects/${id}/blockers/${project.blockers[i].id}`;
  const closed = await call('PATCH', path(0), tokens.designer, { status: 'closed', note: '  مسیر به ۱۲۰ سانتی‌متر رسید ' });
  assert.equal(closed.status, 200);
  assert.deepEqual([closed.body.data.blockers[0].status, closed.body.data.blockers[0].note], ['closed', 'مسیر به ۱۲۰ سانتی‌متر رسید']);
  assert.ok(closed.body.data.blockers[0].closedBy && closed.body.data.blockers[0].closedAt);
  assert.equal((await call('PATCH', path(1), tokens.brandAdmin, { status: 'condition', owner: 'venue' })).body.data.blockers[1].owner, 'venue');
  assert.equal((await decide(id, 'docs')).body.error.code, 'OPEN_BLOCKERS', 'one is still open');
  project = (await call('PATCH', path(2), tokens.admin, { status: 'closed', note: 'محاسبه شد' })).body.data;

  assert.equal(project.progress.openBlockers, 0);
  assert.deepEqual(statuses(project), before, 'resolving a blocker changes no phase');
  assert.deepEqual(db.data.outputs.filter((o) => o.projectId === id).map((o) => o.inputHash), hashes);
  const approved = await decide(id, 'docs');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.progress.finished, 9);
});

test('a new review starts with open blockers, and a stale review cannot have its blockers resolved', async () => {
  const id = shared;
  const first = (await read(id)).blockers[0].id;
  const again = (await call('POST', `/projects/${id}/phases/docs/run`, tokens.designer)).body.data;
  assert.equal(again.progress.openBlockers, 3);
  assert.equal((await call('PATCH', `/projects/${id}/blockers/${first}`, tokens.designer, { status: 'closed', note: 'رفع شد' })).status, 404);

  await call('PATCH', `/projects/${id}`, tokens.designer, { brief: 'غرفهٔ ۹ در ۶ متر.' });
  assert.equal((await call('PATCH', `/projects/${id}/blockers/${again.blockers[0].id}`, tokens.designer, { status: 'closed', note: 'رفع شد' })).body.error.code, 'OUTPUT_STALE');

  assert.ok(db.data.blockers.some((b) => b.projectId === id));
  await call('DELETE', `/projects/${id}`, tokens.brandAdmin);
  assert.ok(!db.data.blockers.some((b) => b.projectId === id));
});

test('a project approved before this rule shows its open blockers, and nothing in it becomes stale', async () => {
  const id = await reviewedProject();
  // As an earlier version left it: gate 6 approved over open blockers, and the blockers stored inside the checklist.
  Object.assign(stored(id, 'docs'), { status: 'approved', decidedBy: 'earlier', decidedAt: '2026-01-01T00:00:00.000Z' });
  await call('POST', `/projects/${id}/phases/build/run`, tokens.designer);
  const build = stored(id, 'build').data as { checklist: Array<{ group: string; item: string }> };
  build.checklist.unshift(...TEXTS.map((item) => ({ group: 'رفع مانع‌های بازبینی', item })));
  await decide(id, 'build');
  await call('POST', `/projects/${id}/phases/measure/run`, tokens.designer);
  const snapshot = structuredClone(build.checklist);

  const project = await read(id);
  const before = statuses(project);
  assert.deepEqual([before[8], before[9], before[10]], ['approved', 'approved', 'done']);
  assert.deepEqual(project.progress, { finished: 10, total: 11, stale: 0, openBlockers: 3 });
  assert.deepEqual((await listed(id)).progress, project.progress);

  const rows = (p: any): string[][] => p.phases[9].output.data.checklist.filter((r: any) => ['رفع مانع‌های بازبینی', 'شرط پیش از ساخت'].includes(r.group)).map((r: any) => [r.group, r.item]);
  assert.deepEqual(rows(project), TEXTS.map((text) => ['رفع مانع‌های بازبینی', text]), 'each open blocker once');

  await call('PATCH', `/projects/${id}/blockers/${project.blockers[0].id}`, tokens.designer, { status: 'closed', note: 'رفع شد' });
  const after = (await call('PATCH', `/projects/${id}/blockers/${project.blockers[1].id}`, tokens.designer, { status: 'condition', owner: 'venue' })).body.data;
  assert.deepEqual(rows(after), [['رفع مانع‌های بازبینی', TEXTS[2]], ['شرط پیش از ساخت', `${TEXTS[1]} (مالک: سالن)`]], 'the closed one is gone');
  assert.equal(after.phases[9].output.data.checklist.length, snapshot.length - 1, 'the rest of the checklist is kept');
  assert.deepEqual(statuses(after), before);
  assert.deepEqual(build.checklist, snapshot, 'the stored output is not rewritten');

  const done = (await call('PATCH', `/projects/${id}/blockers/${project.blockers[2].id}`, tokens.designer, { status: 'closed', note: 'رفع شد' })).body.data;
  assert.deepEqual([done.progress.finished, done.progress.openBlockers], [11, 0]);
});
