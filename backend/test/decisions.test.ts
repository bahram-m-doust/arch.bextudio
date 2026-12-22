import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { PHASES } from '../src/studio/phases.ts';

const ORIGIN = 'http://localhost:3000';
const db = new Db(null);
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
const decide = (phase: string, body: object, token = tokens.client) => call('POST', `/projects/${id}/phases/${phase}/decision`, token, body);
const undo = (phase: string, token = tokens.client) => call('POST', `/projects/${id}/phases/${phase}/decision/undo`, token);
const impact = (phase: string, token = tokens.client) => call('GET', `/projects/${id}/phases/${phase}/decision/impact`, token);
const failure = (reply: { status: number; body: any }): unknown[] => [reply.status, reply.body.error?.code];
const statuses = async (): Promise<string[]> => (await call('GET', `/projects/${id}`, tokens.client)).body.data.phases.map((p: any) => p.status);
const stored = (phase: string) => db.data.outputs.find((o) => o.projectId === id && o.phase === phase)!;
const FINISHED = PHASES.map((p) => (p.gate === null ? 'done' : 'approved'));

before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN,
    SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000', THROTTLE_AUTH_LIMIT: '20',
  });
  app = await buildApp(config, { db, llm: new MockLlm(), log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;
  const login = async (email: string, password: string): Promise<string> => (await call('POST', '/auth/login', undefined, { email, password })).body.data.accessToken;
  tokens.admin = await login('admin@test.local', 'admin-password-1');
  const brand = async (slug: string): Promise<string> => (await call('POST', '/brands', tokens.admin, { name: `برند ${slug}`, slug })).body.data.id;
  const [a, b] = [await brand('brand-a'), await brand('brand-b')];
  await call('POST', `/brands/${a}/knowledge/import`, tokens.admin, { pluginName: 'sample', files: [{ path: 'knowledge/truth.md', content: 'دانش نمونه' }] });
  for (const [key, role, brandId] of [['designer', 'designer', a], ['manager', 'brand_admin', a], ['client', 'client', a], ['stranger', 'client', b]] as const) {
    await call('POST', '/users', tokens.admin, { email: `${key}@test.local`, name: key, password: 'user-password-1', role, brandId });
    tokens[key] = await login(`${key}@test.local`, 'user-password-1');
  }
  id = (await call('POST', '/projects', tokens.designer, { name: 'غرفهٔ نمونه', brief: 'غرفهٔ ۱۲ در ۱۰ متر.' })).body.data.id;
});
after(() => app.server.close());

test('a rejection needs a reason; a first approval does not', async () => {
  for (const phase of PHASES.slice(0, 3)) await call('POST', `/projects/${id}/phases/${phase.key}/run`, tokens.designer);
  assert.deepEqual(failure(await decide('experience', { approve: false })), [400, 'REASON_REQUIRED']);
  assert.deepEqual(failure(await decide('experience', { approve: false, note: '   ' })), [400, 'REASON_REQUIRED']);
  assert.equal(stored('experience').status, 'done');
  const rejected = await decide('experience', { approve: false, note: 'لایهٔ دیجیتال کم است' });
  assert.deepEqual([rejected.status, rejected.body.data.phases[2].status, rejected.body.data.phases[2].output.decisionNote], [200, 'rejected', 'لایهٔ دیجیتال کم است']);

  // Undoing the first decision leaves the gate undecided again.
  const undone = (await undo('experience')).body.data.phases[2];
  assert.deepEqual([undone.status, undone.output.decidedBy, undone.output.decidedAt, undone.output.decisionNote], ['done', null, null, '']);
  assert.deepEqual(failure(await undo('experience')), [409, 'NOTHING_TO_UNDO']);
  assert.equal((await decide('experience', { approve: true })).status, 200);
});

test('changing a decision needs confirmation and a reason, and the effect is known beforehand', async () => {
  for (const phase of PHASES.slice(3)) {
    await call('POST', `/projects/${id}/phases/${phase.key}/run`, tokens.designer);
    if (phase.gate !== null) assert.equal((await decide(phase.key, { approve: true })).status, 200, phase.key);
  }
  assert.deepEqual(await statuses(), FINISHED);

  assert.deepEqual(failure(await decide('space', { approve: false })), [409, 'CONFIRM_REQUIRED']);
  assert.deepEqual(failure(await decide('space', { approve: false, note: 'گران است' })), [409, 'CONFIRM_REQUIRED']);
  assert.deepEqual(failure(await decide('space', { approve: false, confirm: true })), [400, 'REASON_REQUIRED']);
  assert.deepEqual(failure(await decide('space', { approve: true, note: 'باز هم', confirm: true })), [409, 'ALREADY_DECIDED']);
  assert.deepEqual(await statuses(), FINISHED, 'a refused decision changes nothing');

  const expected = await impact('space');
  assert.equal(expected.status, 200);
  assert.equal(expected.body.data.approve, false);
  assert.deepEqual(expected.body.data.stale.map((s: any) => s.key), ['identity', 'detail', 'docs', 'build', 'measure']);
  assert.ok(expected.body.data.stale.every((s: any) => s.title));
  assert.deepEqual(await statuses(), FINISHED, 'asking changes nothing');

  await decide('space', { approve: false, note: 'گران است', confirm: true });
  const after = await statuses();
  assert.equal(after[5], 'rejected');
  assert.deepEqual(PHASES.filter((_, i) => after[i] === 'stale').map((p) => p.key), expected.body.data.stale.map((s: any) => s.key), 'the preview told the truth');
});

test('undo restores the earlier decision, and the later outputs are valid again', async () => {
  const hashes = db.data.outputs.map((o) => o.inputHash);
  const undone = await undo('space');
  assert.equal(undone.status, 200);
  assert.deepEqual(await statuses(), FINISHED);
  assert.deepEqual(db.data.outputs.map((o) => o.inputHash), hashes);
  // The approval itself now carries later work: it can be changed with a reason, not silently taken back.
  assert.deepEqual(failure(await undo('space')), [409, 'UNDO_EXPIRED']);
  assert.deepEqual(await statuses(), FINISHED);
});

test('a decision recorded by an earlier version comes back after an undo', async () => {
  const output = stored('space');
  delete output.previousDecisions;
  Object.assign(output, { decidedBy: 'earlier-user', decidedAt: '2026-01-01T00:00:00.000Z', decisionNote: 'قبلی' });
  assert.deepEqual(failure(await undo('space')), [409, 'NOTHING_TO_UNDO']);
  await decide('space', { approve: false, note: 'اشتباهی', confirm: true });
  await undo('space');
  assert.deepEqual([output.status, output.decidedBy, output.decidedAt, output.decisionNote], ['approved', 'earlier-user', '2026-01-01T00:00:00.000Z', 'قبلی']);
  assert.deepEqual(await statuses(), FINISHED);
});

test('only the person who decided can undo; others change the decision with a reason', async () => {
  await decide('space', { approve: false, note: 'گران است', confirm: true });
  assert.deepEqual(failure(await undo('space', tokens.manager)), [403, 'NOT_YOUR_DECISION']);
  assert.deepEqual(failure(await undo('space', tokens.designer)), [403, 'FORBIDDEN_ROLE']);
  assert.deepEqual(failure(await undo('space', tokens.stranger)), [404, 'NOT_FOUND']);
  assert.deepEqual(failure(await impact('space', tokens.stranger)), [404, 'NOT_FOUND']);
  assert.deepEqual((await impact('space')).body.data, { approve: true, stale: [] });
  assert.deepEqual(failure(await decide('space', { approve: true }, tokens.manager)), [409, 'CONFIRM_REQUIRED']);
  assert.equal((await decide('space', { approve: true, note: 'با کارفرما هماهنگ شد', confirm: true }, tokens.manager)).status, 200);
  assert.deepEqual(await statuses(), FINISHED);
});

test('a decision on a stale output cannot be undone', async () => {
  await decide('space', { approve: false, note: 'گران است', confirm: true });
  await call('PATCH', `/projects/${id}`, tokens.designer, { brief: 'غرفهٔ ۹ در ۶ متر.' });
  assert.deepEqual(failure(await undo('space')), [409, 'OUTPUT_STALE']);
  assert.deepEqual(failure(await impact('space')), [409, 'OUTPUT_STALE']);
});
