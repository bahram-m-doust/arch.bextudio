import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import type { LlmClient, LlmRequest } from '../src/studio/llm.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { buildModel } from '../src/studio/model3d.ts';
import { PHASES } from '../src/studio/phases.ts';
import { contextOf, geometry, parseScene, sceneBrief, toMtlFile, toObjFile, triangulate, validateScene } from '../src/studio/scene.ts';

const booth = buildModel({ width: 9, depth: 6, height: 3.1, facades: 2, roof: false, wall: true }, [
  { name: 'پذیرش', x: 5, y: 3.5, w: 3.5, d: 2 }, { name: 'نمایش', x: 4.5, y: 0.2, w: 4, d: 2.5 }, { name: 'اتاق مذاکره', x: 0.2, y: 0.2, w: 3.5, d: 3 },
]);
const ctx = contextOf(booth);
const mock = new MockLlm();
const sample = async (): Promise<any> => mock.completeJson({ system: '', user: sceneBrief(ctx, ['جلو', 'راست']), phase: 'scene', brandName: 'x' });
const check = (raw: unknown): string[] => { const parsed = parseScene(raw); return [...parsed.errors, ...validateScene(parsed.scene, ctx)]; };
const has = (errors: string[], piece: string): boolean => errors.some((e) => e.includes(piece));

test('the layout the model is given is the checked one, with the interior inside the walls', () => {
  assert.equal(booth.source, 'model');
  assert.deepEqual(ctx.closed, { back: true, left: true, right: false });
  const brief = sceneBrief(ctx, ['جلو', 'راست']);
  assert.ok(brief.includes('"interior":{"x":[0.1,9],"y":[0.1,6],"max_top_z":3}'));
  assert.ok(brief.includes('دست‌کم 12 قطعه'));
});

test('a sound scene passes every check', async () => {
  const raw = await sample();
  assert.ok(raw.parts.length >= 12);
  assert.deepEqual(check(raw), []);
});

test('shape problems are reported per part and bad parts are left out', () => {
  const { scene, errors } = parseScene({ materials: [{ id: 'a', color: 'red' }, { id: 'b', color: '#FFFFFF' }, { id: 'b', color: '#000000' }], parts: [
    { id: 'ok', type: 'box', material: 'b', x: 1, y: 1, w: 1, d: 1, h: 1 }, { id: 'ok', type: 'box', material: 'b', x: 1, y: 1, w: 1, d: 1, h: 1 },
    { id: 'no-h', type: 'box', x: 1, y: 1, w: 1, d: 1 }, { id: 'ball', type: 'sphere', h: 1 }, { id: 'cyl', type: 'cylinder', x: 1, y: 1, h: 1 },
    { id: 'bow', type: 'prism', h: 1, points: [[0, 0], [3, 0], [3, 2], [1, -1]] }, { id: 'flat', type: 'prism', h: 1, points: [[0, 0], [1, 0], [2, 0]] }, { id: 'x y;z', type: 'cylinder', x: 1, y: 1, r: 0.2, h: 1 },
  ] });
  assert.deepEqual(scene.materials.map((m) => [m.id, m.color]), [['b', '#ffffff']]);
  assert.deepEqual(scene.parts.map((p) => p.id), ['ok', 'x_y_z']);
  assert.equal(errors.length, 8);
  assert.ok(has(errors, 'همدیگر را قطع می‌کنند') && has(errors, 'تقریباً صفر') && has(errors, 'تکراری') && has(errors, '#rrggbb'));
});

test('each rule refuses the scene that breaks it, and names the part', async () => {
  const base = await sample();
  const withPart = (part: Record<string, unknown>): string[] => check({ ...base, parts: [...base.parts, { zone: 0, material: 'wood', z: 0, ...part }] });
  const change = (id: string, patch: Record<string, unknown>): string[] => check({ ...base, parts: base.parts.map((p: any) => (p.id === id ? { ...p, ...patch } : p)) });

  assert.ok(has(withPart({ id: 'out', type: 'box', x: 8.5, y: 5, w: 1, d: 0.5, h: 1 }), '«out»: از محدودهٔ داخلی غرفه بیرون'));
  assert.ok(has(withPart({ id: 'in_wall', type: 'box', x: 0, y: 4, w: 0.5, d: 0.5, h: 1 }), '«in_wall»: از محدودهٔ داخلی'), 'the perimeter wall thickness is not usable');
  assert.ok(has(withPart({ id: 'tall', type: 'cylinder', x: 4, y: 5, r: 0.1, h: 3.2 }), '«tall»: از ارتفاع مجاز بالاتر'));
  assert.ok(has(withPart({ id: 'air', type: 'box', x: 4, y: 5, z: 1, w: 0.4, d: 0.4, h: 0.2 }), '«air»: معلق است'));
  assert.ok(has(withPart({ id: 'low_sign', type: 'box', hung: true, x: 4, y: 5, z: 1.5, w: 1, d: 0.1, h: 0.4 }), 'دست‌کم ۲٫۱ متر'));
  assert.deepEqual(withPart({ id: 'sign', type: 'box', hung: true, x: 4, y: 5, z: 2.4, w: 1, d: 0.1, h: 0.5 }), [], 'a hung part above head height is fine');
  assert.deepEqual(withPart({ id: 'wall_shelf', type: 'box', x: 4, y: 0.1, z: 1.4, w: 0.4, d: 0.3, h: 0.04 }), [], 'a part fixed to the back wall is supported');
  assert.ok(has(withPart({ id: 'no_mat', type: 'box', material: 'gold', x: 4, y: 5, w: 0.3, d: 0.3, h: 0.3 }), 'متریال «gold» تعریف نشده'));
  assert.ok(has(withPart({ id: 'stray', type: 'box', zone: 3, x: 6, y: 4, w: 0.3, d: 0.3, h: 0.3 }), '«stray»: برای زون 3'));
  assert.ok(has(withPart({ id: 'ghost', type: 'box', zone: 9, x: 4, y: 5, w: 0.3, d: 0.3, h: 0.3 }), 'شمارهٔ زون 9 وجود ندارد'));
  assert.ok(has(change('z1_counter_top', { z: 0.5 }), 'در هم فرو رفته‌اند'));
  assert.ok(has(withPart({ id: 'chair_in_counter', type: 'box', x: 6.2, y: 4.3, w: 0.5, d: 0.5, h: 0.8 }), 'در هم فرو رفته‌اند'));
  // Panels that cross at a corner and a thin leg that enters a top are normal joints, not clashes.
  assert.deepEqual(withPart({ id: 'cross_panel', type: 'box', zone: 3, x: 0.2, y: 1, w: 0.5, d: 0.08, h: 2.5 }), []);
  assert.ok(has(check({ ...base, parts: base.parts.filter((p: any) => p.zone !== 2) }), 'زون 2 («نمایش») هیچ قطعه‌ای ندارد'));
  assert.ok(has(check({ ...base, parts: base.parts.slice(0, 5) }), 'دست‌کم 12 قطعه لازم است'));
  // Closing the doorway of the enclosed room cuts it off from the aisle.
  assert.ok(has(change('z3_wall_front', { x: 0.25, w: 3.4 }), 'زون 3 («اتاق مذاکره») از راهرو قابل دسترسی نیست'));
  assert.ok(has(withPart({ id: 'slab', type: 'box', x: 0.2, y: 3.4, w: 8.7, d: 2.5, h: 0.5 }), 'کف با قطعه پر شده است'));
  // A rug is flat and an overhead beam is above head height: neither blocks walking.
  assert.deepEqual(withPart({ id: 'rug', type: 'box', x: 0.2, y: 3.4, w: 8.7, d: 2.5, h: 0.02 }), []);
});

test('ear clipping covers a concave outline exactly', () => {
  const pts: Array<[number, number]> = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]];
  for (const poly of [pts, [...pts].reverse()]) {
    const t = triangulate(poly);
    assert.equal(t.length, (poly.length - 2) * 3);
    let area = 0;
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [poly[t[i]!]!, poly[t[i + 1]!]!, poly[t[i + 2]!]!];
      const tri = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      assert.ok(tri > 0, 'every triangle keeps the same winding');
      area += tri;
    }
    assert.ok(Math.abs(area - 6) < 1e-9);
  }
});

test('geometry and export: valid triangles, outward faces, exact size, one material per colour', async () => {
  const { scene } = parseScene(await sample());
  for (const geo of [geometry(booth, scene), geometry(booth, null)]) {
    assert.equal(geo.source, geo === undefined ? '' : geo.meshes.some((m) => m.kind === 'part') ? 'design' : 'massing');
    for (const mesh of geo.meshes) assert.ok(mesh.t.every((i) => Number.isInteger(i) && i >= 0 && i < mesh.v.length / 3), mesh.id);
    const obj = toObjFile(geo, 'نام\nپروژه', 'booth-model.mtl').split('\n');
    assert.equal(obj[0], '# نام پروژه');
    assert.equal(obj[2], 'mtllib booth-model.mtl');
    const v = obj.filter((l) => l.startsWith('v ')).map((l) => l.split(' ').slice(1).map(Number));
    // Y is up in the file: width on X, height on Y, depth on Z.
    assert.deepEqual([0, 1, 2].map((k) => [Math.min(...v.map((p) => p[k]!)), Math.max(...v.map((p) => p[k]!))]), [[0, 9], [0, 3.1], [0, 6]]);
    // Signed volume of every object is positive only if its faces are wound outward.
    let volume = 0;
    let objects = 0;
    for (const line of obj) {
      if (line.startsWith('o ')) { if (objects) assert.ok(volume > 0, `object before "${line}" is inside out`); volume = 0; objects++; }
      if (!line.startsWith('f ')) continue;
      const [a, b, c] = line.split(' ').slice(1).map((i) => v[Number(i) - 1]!);
      volume += (a![0]! * (b![1]! * c![2]! - b![2]! * c![1]!) - a![1]! * (b![0]! * c![2]! - b![2]! * c![0]!) + a![2]! * (b![0]! * c![1]! - b![1]! * c![0]!)) / 6;
    }
    assert.ok(volume > 0);
    assert.equal(objects, geo.meshes.length);
    const mtl = toMtlFile(geo);
    const used = new Set(obj.filter((l) => l.startsWith('usemtl ')).map((l) => l.slice(7)));
    assert.deepEqual([...used].sort(), [...mtl.matchAll(/^newmtl (.+)$/gm)].map((m) => m[1]).sort());
  }
  const design = geometry(booth, scene);
  assert.ok(!design.meshes.some((m) => m.kind === 'zone' || m.kind === 'furniture' || m.kind === 'partition'), 'the designed scene replaces the massing blocks');
  assert.ok(design.meshes.some((m) => m.id === 'floor') && design.meshes.some((m) => m.id === 'wall_back'));
});

// ---------- The job, end to end ----------

const ORIGIN = 'http://localhost:3000';
let app: App;
let base = '';
class Designer implements LlmClient {
  name = 'test/designer';
  calls: LlmRequest[] = [];
  replies: Array<(request: LlmRequest) => Promise<Record<string, unknown>>> = [];
  async completeJson(request: LlmRequest): Promise<Record<string, unknown>> {
    this.calls.push(request);
    const next = this.replies.shift();
    return next ? next(request) : new MockLlm().completeJson(request);
  }
}
const designer = new Designer();
async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(base + path, { method, headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* a file, not JSON */ }
  return { status: response.status, body: parsed, text };
}
let token = '';
let projectId = '';
const spaceData = async (): Promise<any> => (await call('GET', `/projects/${projectId}`, token)).body.data.phases[5].output.data;

before(async () => {
  const config = loadConfig({ NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN, SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000' });
  app = await buildApp(config, { db: new Db(null), llm: new MockLlm(), designer, log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;
  token = (await call('POST', '/auth/login', undefined, { email: 'admin@test.local', password: 'admin-password-1' })).body.data.accessToken;
  const brand = (await call('POST', '/brands', token, { name: 'برند', slug: 'brand' })).body.data;
  await call('POST', `/brands/${brand.id}/knowledge`, token, { title: 'هویت', kind: 'identity', content: 'رنگ اصلی برند آبی است.' });
  projectId = (await call('POST', '/projects', token, { name: 'غرفه', brandId: brand.id, briefForm: { company: 'برند', exhibition: 'نمایشگاه', objective: 'export', audience: 'خریدار', length: 12, width: 10, height_allowed: 3.5, position: 'two' } })).body.data.id;
});
after(() => app.server.close());

test('3D design cannot start before the space phase', async () => {
  const r = await call('POST', `/projects/${projectId}/scene`, token, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'MODEL_MISSING');
  assert.equal((await call('GET', `/projects/${projectId}/scene3d`, token)).status, 404);
});

test('the job runs in the background, uses the designer model with the full brand knowledge, and replaces the massing blocks', async () => {
  for (const phase of ['intake', 'brief', 'experience', 'ideas', 'items', 'space', 'identity']) {
    const run = await call('POST', `/projects/${projectId}/phases/${phase}/run`, token);
    assert.equal(run.status, 200, `${phase}: ${JSON.stringify(run.body?.error)}`);
    if (PHASES.find((p) => p.key === phase)?.gate) await call('POST', `/projects/${projectId}/phases/${phase}/decision`, token, { approve: true });
  }
  assert.equal((await call('GET', `/projects/${projectId}/scene3d`, token)).body.data.source, 'massing');

  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => { release = ok; });
  designer.replies.push(async (request) => { await gate; return new MockLlm().completeJson(request); });
  const started = await call('POST', `/projects/${projectId}/scene`, token, { etude: 1 });
  assert.equal(started.status, 202);
  assert.equal(started.body.data.phases[5].output.data.sceneJob.status, 'running');
  assert.equal((await call('POST', `/projects/${projectId}/scene`, token, {})).body.error.code, 'SCENE_RUNNING');
  release();
  await app.engine.sceneWork;

  const data = await spaceData();
  assert.deepEqual([data.sceneJob.status, data.sceneJob.attempts, data.sceneJob.model, data.sceneJob.etude, data.sceneJob.errors], ['done', 1, 'test/designer', 'پرانرژی', []]);
  assert.ok(data.scene.parts.length >= 12 && data.sceneJob.parts === data.scene.parts.length);
  const prompt = designer.calls[0]!;
  assert.ok(prompt.system.includes('فقط یک شیء JSON') && prompt.user.includes('رنگ اصلی برند آبی است.') && prompt.user.includes('<<<LAYOUT') && prompt.user.includes('اتود ظاهری انتخاب‌شده') && prompt.user.includes('- طول: 12 متر'));
  // Later phases are not marked stale by the design, and do not carry the geometry in their prompts.
  const phases = (await call('GET', `/projects/${projectId}`, token)).body.data.phases;
  assert.equal(phases[6].status, 'approved');

  const geo = (await call('GET', `/projects/${projectId}/scene3d`, token)).body.data;
  assert.equal(geo.source, 'design');
  assert.deepEqual(geo.footprint, { width: 12, depth: 10, height: 3.5 });
  assert.equal(geo.labels.length, data.model.zones.length);
  const obj = await call('GET', `/projects/${projectId}/model.obj`, token);
  const mtl = await call('GET', `/projects/${projectId}/model.mtl`, token);
  assert.ok(obj.status === 200 && obj.text.includes('mtllib booth-model.mtl') && obj.text.includes('o z1_'));
  assert.ok(mtl.status === 200 && mtl.text.includes('newmtl m_0e8fb0'));
  assert.equal((await call('GET', `/projects/${projectId}/model.obj`)).status, 401);
});

test('a refused scene is sent back with the exact errors; the corrected one is accepted', async () => {
  const bad = async (request: LlmRequest): Promise<Record<string, unknown>> => {
    const scene: any = await new MockLlm().completeJson(request);
    scene.parts.push({ id: 'floating_box', type: 'box', zone: 0, material: 'wood', x: 5, y: 8, z: 1.2, w: 0.4, d: 0.4, h: 0.3 });
    return scene;
  };
  const before = designer.calls.length;
  designer.replies.push(bad);
  await call('POST', `/projects/${projectId}/scene`, token, {});
  await app.engine.sceneWork;
  const data = await spaceData();
  assert.deepEqual([data.sceneJob.status, data.sceneJob.attempts, data.sceneJob.etude], ['done', 2, null]);
  assert.ok(!data.scene.parts.some((p: any) => p.id === 'floating_box'));
  const retry = designer.calls[before + 1]!.user;
  assert.ok(retry.includes('## اصلاح (تلاش 2)') && retry.includes('قطعهٔ «floating_box»: معلق است') && retry.includes('"id":"floating_box"'));
});

test('three refused attempts leave the last good scene in place and report why', async () => {
  const good = (await spaceData()).scene;
  designer.replies.push(async () => ({ materials: [], parts: [] }), async () => ({ parts: 'x' }), async () => ({ materials: [{ id: 'm', color: '#112233' }], parts: [{ id: 'a', type: 'box', material: 'm', x: 50, y: 1, w: 1, d: 1, h: 1 }] }));
  await call('POST', `/projects/${projectId}/scene`, token, {});
  await app.engine.sceneWork;
  const data = await spaceData();
  assert.deepEqual([data.sceneJob.status, data.sceneJob.attempts], ['failed', 3]);
  assert.ok(data.sceneJob.errors.some((e: string) => e.includes('«a»: از محدودهٔ داخلی غرفه بیرون')));
  assert.deepEqual(data.scene, good);
});

test('a model failure ends the job as failed, and a restart closes a job left running', async () => {
  designer.replies.push(async () => { throw Object.assign(new Error('x'), {}); });
  await call('POST', `/projects/${projectId}/scene`, token, {});
  await app.engine.sceneWork;
  let data = await spaceData();
  assert.equal(data.sceneJob.status, 'failed');
  assert.equal(data.sceneJob.errors.length, 1);

  const output = app.db.data.outputs.find((o) => o.projectId === projectId && o.phase === 'space')!;
  (output.data as any).sceneJob.status = 'running';
  app.engine.closeInterruptedScenes();
  data = await spaceData();
  assert.equal(data.sceneJob.status, 'failed');
  assert.ok(data.sceneJob.errors[0].includes('دوباره راه‌اندازی شد'));
});

test('running the space phase again drops the scene of the old layout', async () => {
  await call('POST', `/projects/${projectId}/phases/space/run`, token);
  const data = await spaceData();
  assert.equal(data.scene, undefined);
  assert.equal((await call('GET', `/projects/${projectId}/scene3d`, token)).body.data.source, 'massing');
});

test('phase 0 is not "ready" when brand knowledge plus the largest skill is above the limit', async () => {
  const before = (await call('POST', `/projects/${projectId}/phases/intake/run`, token)).body.data.phases[0].output;
  assert.equal(before.data.ready, true);
  assert.equal(before.data.knowledge.promptChars, before.data.knowledge.totalChars + before.data.knowledge.largestSkillChars + 6000);
  const limit = app.engine.maxContextChars;
  app.engine.maxContextChars = before.data.knowledge.promptChars - 1;
  const tight = (await call('POST', `/projects/${projectId}/phases/intake/run`, token)).body.data.phases[0].output;
  app.engine.maxContextChars = limit;
  assert.equal(tight.data.ready, false);
  assert.equal(tight.data.knowledge.fits, false);
  assert.ok(tight.warnings.some((w: string) => w.includes('بزرگ‌ترین Skill')));
});
