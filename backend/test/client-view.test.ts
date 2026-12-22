import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import { CLIENT_PHASES, pick } from '../src/studio/client-view.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { PHASES } from '../src/studio/phases.ts';

const ORIGIN = 'http://localhost:3000';
const MODEL = 'vendor/secret-model';
const LEAK = 'LEAKED-VALUE';
const db = new Db(null);
const llm = new MockLlm();
llm.name = MODEL;
let app: App;
let base = '';
let id = '';
const tokens: Record<string, string> = {};

async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
/** Every field name in an answer, with its value, at any depth. */
function fields(value: unknown, found: Array<[string, unknown]> = []): Array<[string, unknown]> {
  if (Array.isArray(value)) value.forEach((item) => fields(item, found));
  else if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { found.push([key, inner]); fields(inner, found); }
  return found;
}
/** Section 3.4 of docs/ux/engine.md, as field names. */
const FORBIDDEN = ['skill', 'image_prompt', 'visual_en', 'warnings', 'notes', 'errors', 'brand_refs', 'ref', 'rate', 'amount', 'verifiedAmount', 'sampleAmount', 'kit_cost', 'waste_pct', 'reserve_pct', 'inputHash', 'index', 'gate', 'blockedBy', 'kind', 'createdBy', 'closedBy', 'coverage'];
function assertClean(answer: unknown, where: string): void {
  const all = fields(answer);
  const names = new Set(all.map(([key]) => key));
  assert.deepEqual(FORBIDDEN.filter((key) => names.has(key)), [], where);
  const text = JSON.stringify(answer);
  for (const secret of [MODEL, LEAK, 'branded ', 'eye-level view']) assert.ok(!text.includes(secret), `${where}: ${secret}`);
  for (const output of db.data.outputs) assert.ok(!text.includes(output.inputHash), `${where}: hash`);
  const titles = new Set(PHASES.map((p) => p.title));
  assert.deepEqual(all.filter(([key, value]) => key === 'title' && titles.has(String(value))), [], `${where}: a phase name`);
}

before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN,
    SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000', THROTTLE_AUTH_LIMIT: '20',
  });
  app = await buildApp(config, { db, llm, imageDir: mkdtempSync(join(tmpdir(), 'bx-img-')), log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;
  const login = async (email: string, password: string): Promise<string> => (await call('POST', '/auth/login', undefined, { email, password })).body.data.accessToken;
  tokens.admin = await login('admin@test.local', 'admin-password-1');
  const brandId = (await call('POST', '/brands', tokens.admin, { name: 'برند الف', slug: 'brand-a' })).body.data.id;
  await call('POST', `/brands/${brandId}/knowledge/import`, tokens.admin, { pluginName: 'sample', files: [{ path: 'knowledge/truth.md', content: 'دانش نمونه' }] });
  for (const role of ['designer', 'brand_admin', 'client']) {
    const email = `${role.replace('_', '-')}@test.local`;
    await call('POST', '/users', tokens.admin, { email, name: role, password: 'user-password-1', role, brandId });
    tokens[role] = await login(email, 'user-password-1');
  }
  id = (await call('POST', '/projects', tokens.designer, { name: 'غرفهٔ نمونه', brief: 'غرفهٔ ۱۲ در ۱۰ متر.' })).body.data.id;
  for (const phase of PHASES) {
    assert.equal((await call('POST', `/projects/${id}/phases/${phase.key}/run`, tokens.designer)).status, 200, phase.key);
    if (phase.gate !== null) await call('POST', `/projects/${id}/phases/${phase.key}/decision`, tokens.client, { approve: true });
  }
  assert.equal((await call('POST', `/projects/${id}/etudes/0/image`, tokens.designer)).status, 200);
});
after(() => app.server.close());

const data = async (path: string, role: string): Promise<any> => (await call('GET', path, tokens[role])).body.data;
const output = (key: string) => db.data.outputs.find((o) => o.phase === key)!;

test('skills are for the platform admin only, and the model name too', async () => {
  for (const role of ['client', 'designer', 'brand_admin']) {
    const refused = await call('GET', '/skills', tokens[role]);
    assert.deepEqual([refused.status, refused.body.error.code], [403, 'FORBIDDEN_ROLE'], role);
    const system = await data('/system', role);
    assert.equal(system.llm, undefined, role);
    assert.equal(system.images, true);
    assert.ok(system.briefForm.length >= 6);
    assert.ok(!JSON.stringify(system).includes(MODEL), role);
  }
  assert.equal((await call('GET', '/skills', tokens.admin)).status, 200);
  assert.equal((await data('/system', 'admin')).llm.model, MODEL);
  assert.equal((await data('/system', 'designer')).phases.length, 11);
  assertClean({ ...(await data('/system', 'client')), briefForm: null }, '/system');
});

test('no answer about a project gives a client a field of section 3.4', async () => {
  // The sample has them to begin with, so their absence below means something.
  const studio = new Set(fields(await data(`/projects/${id}`, 'designer')).map(([key]) => key));
  for (const key of ['image_prompt', 'visual_en', 'warnings', 'brand_refs', 'ref', 'rate', 'amount', 'inputHash', 'index', 'gate', 'skill']) assert.ok(studio.has(key), key);
  Object.assign(output('space').data as object, { sceneJob: { status: 'failed', model: MODEL, errors: ['خطای کد'], attempts: 3, parts: 0 } });

  assertClean(await data(`/projects/${id}`, 'client'), 'project');
  assertClean((await call('GET', '/projects', tokens.client)).body.data, 'list');
  assertClean(await data(`/projects/${id}/phases/space/decision/impact`, 'client'), 'impact');
  const rejected = await call('POST', `/projects/${id}/phases/space/decision`, tokens.client, { approve: false, note: 'مبلغ بالاست', confirm: true });
  assert.equal(rejected.status, 200);
  assertClean(rejected.body.data, 'decision');
  const undone = await call('POST', `/projects/${id}/phases/space/decision/undo`, tokens.client);
  assert.equal(undone.status, 200);
  assertClean(undone.body.data, 'undo');
});

test('a new field, anywhere in a record or an output, does not reach a client', async () => {
  const mark = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(mark);
    else if (value !== null && typeof value === 'object') { Object.values(value).forEach(mark); Object.assign(value, { added_later: LEAK, nested_later: { text: LEAK } }); }
  };
  const project = db.data.projects[0]!;
  const saved = structuredClone([db.data.outputs, project]) as [typeof db.data.outputs, typeof project];
  db.data.outputs.forEach((o) => { mark(o.data); Object.assign(o, { added_later: LEAK }); });
  Object.assign(project, { added_later: LEAK });
  // A known field that turns from text into an object is not passed through either.
  Object.assign((output('brief').data as { unknowns: object[] }).unknowns[0]!, { question: { text: LEAK } });

  assert.ok(JSON.stringify(await data(`/projects/${id}`, 'designer')).includes(LEAK));
  const seen = await data(`/projects/${id}`, 'client');
  assert.equal(seen.phases.length, 11);
  assertClean(seen, 'project');
  assertClean((await call('GET', '/projects', tokens.client)).body.data, 'list');

  db.data.outputs = saved[0];
  db.data.projects[0] = saved[1];
});

test('a client still gets what the page needs, and the studio roles lose nothing', async () => {
  const project = await data(`/projects/${id}`, 'client');
  const studio = await data(`/projects/${id}`, 'designer');
  assert.deepEqual(project.phases.map((p: any) => [p.key, p.status, p.decision]), studio.phases.map((p: any) => [p.key, p.status, p.gate !== null]));
  assert.ok(project.phases.every((p: any) => p.title && Object.keys(p.output.data).length > 0));
  assert.deepEqual([project.name, project.brief, project.progress], [studio.name, studio.brief, studio.progress]);
  const of = (from: any, key: string): any => from.phases.find((p: any) => p.key === key).output.data;

  const [takeoff, full] = [of(project, 'space').takeoff, of(studio, 'space').takeoff];
  assert.deepEqual([takeoff.total, takeoff.laborNote, takeoff.byGroup, takeoff.rows.length], [full.total, full.laborNote, full.byGroup, full.rows.length]);
  assert.deepEqual([takeoff.pricing.verifiedCount, takeoff.pricing.sampleCount], [full.pricing.verified.length, full.pricing.sample.length]);
  assert.deepEqual(Object.keys(takeoff.rows[0]), ['id', 'name', 'group', 'unit', 'net', 'qty']);
  assert.equal(of(project, 'ideas').ideas.length, 3);
  assert.deepEqual(of(project, 'build').checklist, of(studio, 'build').checklist);

  const { file } = of(project, 'identity').etudes[0].image;
  assert.deepEqual(of(project, 'identity').etudes[0].image, { file });
  const picture = await fetch(`${base}/projects/${id}/images/${file}`, { headers: { Authorization: `Bearer ${tokens.client}` } });
  assert.equal(picture.status, 200);
});

test('every phase has a client view, and pick lets through only the named kind of value', () => {
  assert.deepEqual(Object.keys(CLIENT_PHASES), PHASES.map((p) => p.key));
  assert.deepEqual(pick({ a: 1, b: 2, c: { x: 1, y: 2 }, d: [{ x: 1, y: 2 }, 'text', null] }, { a: 'text', c: { x: 'text' }, d: { x: 'text' }, e: 'text' }), { a: 1, c: { x: 1 }, d: [{ x: 1 }] });
  assert.equal(pick({ secret: 1 }, 'text'), undefined);
  assert.equal(pick(['a', { secret: 1 }], 'text'), undefined);
  assert.deepEqual(pick({ a: 1, b: 'text', c: { d: 1 } }, 'numbers'), { a: 1 });
  assert.equal(pick(null, { a: 'text' }), null);
});
