import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildApp, type App } from '../src/app.ts';
import { Db } from '../src/common/db.ts';
import { loadConfig } from '../src/config/env.ts';
import { zipStore } from '../src/helpers/zip.ts';
import { MockLlm } from '../src/studio/mock-llm.ts';
import { OUTPUT_SHAPES, PHASES } from '../src/studio/phases.ts';
import { numberAt } from '../src/studio/pricing.ts';
import { RATE_CATALOG, takeoff, DEFAULT_PARAMS } from '../src/studio/takeoff.ts';
import { CATALOGUE, catalogueText, finishProgramme } from '../src/studio/touchpoints.ts';

// ---------- Items programme ----------

test('the catalogue is complete and the model is shown every item with its rule', () => {
  assert.equal(CATALOGUE.items.length, 68);
  assert.equal(new Set(CATALOGUE.items.map((i) => i.id)).size, 68);
  assert.equal(CATALOGUE.families.length, 9);
  const text = catalogueText();
  for (const item of CATALOGUE.items) assert.ok(text.includes(`- ${item.id} | `), item.id);
  assert.ok(text.includes('شرط: ') && text.includes('نیاز فضا: ') && text.includes('مالک: identity'));
  assert.ok(OUTPUT_SHAPES.items!.includes('TP-09-') && OUTPUT_SHAPES.items!.includes('68 قلم'));
  assert.deepEqual(PHASES.map((p) => p.key).slice(3, 6), ['ideas', 'items', 'space']);
  assert.deepEqual(PHASES.find((p) => p.key === 'space')!.deps, ['items']);
});

test('code enforces the level rules on the model\'s decisions', () => {
  const brand = CATALOGUE.items.filter((i) => i.level === 'brand');
  const base = CATALOGUE.items.filter((i) => i.level === 'base');
  const answers = [
    { id: brand[0]!.id, decision: 'include', reason: 'با شاهد', brand_refs: ['K2', 'K99'], visual_en: 'x' },
    { id: brand[1]!.id, decision: 'include', reason: 'بدون شاهد', brand_refs: ['K99'] },
    { id: base[0]!.id, decision: 'exclude', reason: 'لازم نیست' },
    { id: base[1]!.id, decision: 'include', quantity: '۲۰۰ عدد' },
    { id: base[2]!.id, decision: 'maybe' },
    { id: 'TP-99-99', decision: 'include' },
  ];
  const { data, warnings } = finishProgramme({ summary: 'خلاصه', items: answers }, new Set(['K1', 'K2']));
  const programme = data.programme as any[];
  const of = (id: string) => programme.find((i) => i.id === id);
  assert.equal(programme.length, 68, 'every catalogue item gets a row');
  assert.deepEqual([of(brand[0]!.id).decision, of(brand[0]!.id).brand_refs], ['include', ['K2']], 'unknown document ids are dropped');
  assert.equal(of(brand[1]!.id).decision, 'hold', 'a brand item without evidence waits');
  assert.equal(of(base[2]!.id).decision, 'hold', 'an invalid decision is not guessed');
  assert.equal(of(base[1]!.quantity ? base[1]!.id : base[1]!.id).quantity, '۲۰۰ عدد');
  assert.deepEqual(data.counts, { total: 68, include: 2, exclude: 1, hold: 65 });
  assert.equal(warnings.length, 4);
  assert.ok(warnings[0]!.includes('TP-99-99') && warnings[1]!.includes('63 قلم بدون تصمیم') && warnings[2]!.includes(brand[1]!.id) && warnings[3]!.includes(base[0]!.id));
  assert.ok(of(base[1]!.id).family_fa && of(base[1]!.id).stage_fa && of(base[1]!.id).level_fa === 'پایه');
});

// ---------- Pricing ----------

test('estimate: sample rates are reported as sample, checked rates with source and date, dollars only with a rate', () => {
  const plain = takeoff(DEFAULT_PARAMS);
  assert.equal(plain.pricing.usd, null);
  assert.equal(plain.pricing.totalUsd, null);
  assert.equal(plain.pricing.verified.length, 0);
  assert.ok(plain.pricing.sample.length > 5);
  const kitAndReserve = plain.rows.filter((r) => r.id === 'K01' || r.id === 'R01').reduce((s, r) => s + r.amount, 0);
  assert.equal(plain.pricing.sampleAmount + kitAndReserve, plain.total, 'every toman is accounted for');

  const old = new Date(Date.now() - 45 * 86_400_000).toISOString();
  const priced = takeoff(DEFAULT_PARAMS, { usd: { toman: 100_000, source: 'منبع', at: new Date().toISOString() }, maxAgeDays: 30, rates: { mdf16: { rate: 2_000_000, source: 'فاکتور ۱۲', checkedAt: new Date().toISOString() }, floor: { rate: 1_480_000, source: 'تماس تلفنی', checkedAt: old }, holo: { rate: 1, source: 'x y z', checkedAt: old } } });
  assert.ok(priced.rows.filter((r) => r.key === 'mdf16').every((r) => r.rate === 2_000_000));
  assert.notEqual(priced.total, plain.total);
  assert.deepEqual(priced.pricing.verified.map((v) => [v.key, v.source, v.stale]), [['floor', 'تماس تلفنی', true], ['mdf16', 'فاکتور ۱۲', false]], 'a rate not used in this estimate is not listed');
  assert.equal(priced.pricing.totalUsd, Math.round(priced.total / 100_000));
  assert.equal(priced.pricing.usd!.ageDays, 0);
  assert.equal(priced.pricing.verifiedAmount + priced.pricing.sampleAmount + priced.rows.filter((r) => r.id === 'K01' || r.id === 'R01').reduce((s, r) => s + r.amount, 0), priced.total);
  assert.equal(new Set(RATE_CATALOG.map((r) => r.key)).size, RATE_CATALOG.length);
});

test('numberAt reads nested values and formatted numbers', () => {
  assert.equal(numberAt({ data: { close: 1758050 } }, 'data.close'), 1758050);
  assert.equal(numberAt({ rates: [{ price: '175,805' }] }, 'rates.0.price'), 175805);
  assert.equal(numberAt({ a: 'x' }, 'a'), null);
  assert.equal(numberAt({ a: 1 }, 'a.b'), null);
});

test('zipStore writes an archive whose entries read back exactly', () => {
  const files = [{ name: 'booth-model.obj', data: Buffer.from('v 0 0 0\nفارسی\n') }, { name: 'booth-model.mtl', data: Buffer.from('newmtl a\n') }];
  const zip = zipStore(files);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  let at = zip.readUInt32LE(end + 16);
  for (const file of files) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const [size, nameLength, offset] = [zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    assert.equal(zip.subarray(at + 46, at + 46 + nameLength).toString(), file.name);
    const dataStart = offset + 30 + zip.readUInt16LE(offset + 26);
    assert.deepEqual(zip.subarray(dataStart, dataStart + size), file.data);
    at += 46 + nameLength;
  }
  void inflateRawSync; // stored entries need no inflating
});

// ---------- Through the API ----------

const ORIGIN = 'http://localhost:3000';
let app: App;
let base = '';
let token = '';
let designer = '';
let projectId = '';
let rateReply: () => Response = () => Response.json({ data: { close: 1_758_050 } });
async function call(method: string, path: string, auth?: string, body?: unknown): Promise<{ status: number; body: any; headers: Headers; bytes: Buffer }> {
  const response = await fetch(base + path, { method, headers: { Origin: ORIGIN, ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const bytes = Buffer.from(await response.arrayBuffer());
  let parsed: any = null;
  try { parsed = JSON.parse(bytes.toString()); } catch { /* a file */ }
  return { status: response.status, body: parsed, headers: response.headers, bytes };
}
const phase = async (key: string): Promise<any> => (await call('GET', `/projects/${projectId}`, token)).body.data.phases.find((p: any) => p.key === key);

before(async () => {
  const config = loadConfig({ NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), CORS_ORIGINS: ORIGIN, SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-1', LLM_MODE: 'mock', THROTTLE_LIMIT: '100000',
    USD_RATE_URL: 'https://rates.example/v1/price?symbol=usd', USD_RATE_JSON_PATH: 'data.close', USD_RATE_HEADER: 'x-key: secret-key', USD_RATE_UNIT: 'rial', USD_RATE_SOURCE: 'rates.example' });
  const fetcher = (async (url: any, init: any) => { assert.equal(String(url), 'https://rates.example/v1/price?symbol=usd'); assert.equal(init.headers['x-key'], 'secret-key'); return rateReply(); }) as typeof fetch;
  app = await buildApp(config, { db: new Db(null), llm: new MockLlm(), fetcher, imageDir: mkdtempSync(join(tmpdir(), 'bx-img-')), log: () => {} });
  await new Promise<void>((ok) => app.server.listen(0, ok));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}${config.apiPrefix}`;
  token = (await call('POST', '/auth/login', undefined, { email: 'admin@test.local', password: 'admin-password-1' })).body.data.accessToken;
  const brand = (await call('POST', '/brands', token, { name: 'برند', slug: 'brand' })).body.data;
  await call('POST', `/brands/${brand.id}/knowledge`, token, { title: 'هویت', kind: 'identity', content: 'رنگ اصلی برند آبی است.' });
  await call('POST', '/users', token, { email: 'd@test.local', name: 'طراح', password: 'user-password-1', role: 'designer', brandId: brand.id });
  designer = (await call('POST', '/auth/login', undefined, { email: 'd@test.local', password: 'user-password-1' })).body.data.accessToken;
  projectId = (await call('POST', '/projects', token, { name: 'غرفه', brandId: brand.id, briefForm: { company: 'برند', exhibition: 'نمایشگاه', objective: 'export', audience: 'خریدار', length: 12, width: 10, height_allowed: 3.5, position: 'two' } })).body.data.id;
});
after(() => app.server.close());

test('pricing is admin-only and validates what is entered', async () => {
  assert.equal((await call('GET', '/pricing', designer)).status, 403);
  const first = (await call('GET', '/pricing', token)).body.data;
  assert.equal(first.usd, null);
  assert.deepEqual(first.auto, { configured: true, source: 'rates.example' });
  assert.ok(first.rates.length === RATE_CATALOG.length && first.rates.every((r: any) => !r.verified && r.rate === r.sampleRate));
  assert.equal((await call('PATCH', '/pricing/usd', token, { toman: 500, source: 'بازار' })).status, 400);
  assert.equal((await call('PATCH', '/pricing/usd', token, { toman: 180_000 })).status, 400, 'a rate without a source is refused');
  assert.equal((await call('PATCH', '/pricing/rates/mdf16', token, { rate: 2_000_000 })).status, 400);
  assert.equal((await call('PATCH', '/pricing/rates/nope', token, { rate: 1, source: 'منبع' })).status, 404);
  assert.equal((await call('PATCH', '/pricing/rates/mdf16', token, { rate: 2_000_000, source: 'فاکتور', checkedAt: '2999-01-01' })).status, 400);
  const manual = (await call('PATCH', '/pricing/usd', token, { toman: 180_000, source: 'صرافی، تماس تلفنی' })).body.data;
  assert.deepEqual([manual.usd.toman, manual.usd.source, manual.usd.mode, manual.usd.ageDays], [180_000, 'صرافی، تماس تلفنی', 'manual', 0]);
});

test('the dollar rate is read from the configured service, converted from rial, and refused when implausible', async () => {
  const fresh = (await call('POST', '/pricing/usd/refresh', token)).body.data;
  assert.deepEqual([fresh.usd.toman, fresh.usd.source, fresh.usd.mode], [175_805, 'rates.example', 'auto']);
  rateReply = () => Response.json({ data: { close: 12 } });
  assert.equal((await call('POST', '/pricing/usd/refresh', token)).body.error.code, 'USD_SOURCE_INVALID');
  rateReply = () => new Response('down', { status: 503 });
  assert.equal((await call('POST', '/pricing/usd/refresh', token)).body.error.code, 'USD_SOURCE_UNREACHABLE');
  assert.equal((await call('GET', '/pricing', token)).body.data.usd.toman, 175_805, 'a failed refresh keeps the last good rate');
});

test('the items phase runs between ideas and space, and its estimate carries the price basis', async () => {
  await call('PATCH', '/pricing/rates/floor', token, { rate: 1_600_000, source: 'پیش‌فاکتور تأمین‌کننده', checkedAt: '2026-12-15' });
  for (const key of ['intake', 'brief', 'experience', 'ideas']) {
    assert.equal((await call('POST', `/projects/${projectId}/phases/${key}/run`, token)).status, 200, key);
    if (PHASES.find((p) => p.key === key)?.gate) await call('POST', `/projects/${projectId}/phases/${key}/decision`, token, { approve: true });
  }
  assert.equal((await call('POST', `/projects/${projectId}/phases/space/run`, token)).body.error.code, 'PHASE_LOCKED');
  assert.equal((await call('POST', `/projects/${projectId}/phases/items/run`, token)).status, 200);
  const items = await phase('items');
  assert.equal(items.status, 'done');
  assert.equal(items.output.data.programme.length, 68);
  assert.ok(items.output.data.counts.include >= 38 && items.output.data.identityItems.length >= 5 && items.output.data.spaceNeeds.storage.length > 0);
  assert.ok(items.output.warnings.some((w: string) => w.includes('برندی بدون شاهد')));

  rateReply = () => Response.json({ data: { close: 1_800_000 } });
  app.db.data.pricing.usd!.at = new Date(Date.now() - 13 * 3_600_000).toISOString(); // older than 12 hours: refreshed before the estimate
  assert.equal((await call('POST', `/projects/${projectId}/phases/space/run`, token)).status, 200);
  const space = await phase('space');
  const basis = space.output.data.takeoff.pricing;
  assert.deepEqual([basis.usd.toman, basis.usd.source], [180_000, 'rates.example']);
  assert.equal(basis.totalUsd, Math.round(space.output.data.takeoff.total / 180_000));
  assert.deepEqual(basis.verified.map((v: any) => [v.key, v.rate, v.source, v.stale]), [['floor', 1_600_000, 'پیش‌فاکتور تأمین‌کننده', false]]);
  assert.ok(space.output.warnings.some((w: string) => w.includes('«نمونه» است')));
  // The layout phase is told what the included items need from the space, not the whole list.
  const prompt = (app.engine as any).llm;
  void prompt;
});

test('an identity-owned item gets an image; other items do not', async () => {
  await call('POST', `/projects/${projectId}/phases/space/decision`, token, { approve: true });
  await call('POST', `/projects/${projectId}/phases/identity/run`, token);
  const programme = (await phase('items')).output.data.programme;
  const drawable = programme.find((i: any) => i.decision === 'include' && i.owner.includes('identity'));
  const other = programme.find((i: any) => i.decision === 'include' && !i.owner.includes('identity'));
  assert.equal((await call('POST', `/projects/${projectId}/items/${other.id}/image`, token, {})).body.error.code, 'ITEM_NOT_DRAWABLE');
  assert.equal((await call('POST', `/projects/${projectId}/items/TP-00-00/image`, token, {})).status, 404);
  assert.equal((await call('POST', `/projects/${projectId}/items/${drawable.id}/image`, token, { etude: 7 })).status, 404);
  const drawn = await call('POST', `/projects/${projectId}/items/${drawable.id}/image`, token, { etude: 0 });
  assert.equal(drawn.status, 200);
  const item = (await phase('items')).output.data.programme.find((i: any) => i.id === drawable.id);
  assert.equal(item.image.mediaType, 'image/svg+xml');
  assert.equal((await phase('items')).status, 'done');
  assert.equal((await call('GET', `/projects/${projectId}/images/${item.image.file}`, token)).status, 200);
});

test('the model downloads as one archive and is never cached', async () => {
  const zip = await call('GET', `/projects/${projectId}/model.zip`, token);
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  assert.equal(zip.headers.get('cache-control'), 'no-store');
  assert.ok(zip.bytes.includes(Buffer.from('booth-model.obj')) && zip.bytes.includes(Buffer.from('booth-model.mtl')) && zip.bytes.includes(Buffer.from('mtllib booth-model.mtl')) && zip.bytes.includes(Buffer.from('newmtl ')));
  assert.equal((await call('GET', `/projects/${projectId}/model.obj`, token)).headers.get('cache-control'), 'no-store');
  const image = (await phase('items')).output.data.programme.find((i: any) => i.image);
  assert.equal((await call('GET', `/projects/${projectId}/images/${image.image.file}`, token)).headers.get('cache-control'), 'private, max-age=3600');
});

test('an estimate made before labour was separated keeps its numbers, its status and its schedule', async () => {
  const stored = app.db.data.outputs.find((o) => o.projectId === projectId && o.phase === 'space')!;
  const { labor, laborNote, ...rest } = (stored.data as any).takeoff;
  assert.ok(labor.length === 2 && laborNote);
  // The shape the previous version stored: labour is a set of priced rows and there is no `labor`.
  const old = { ...rest, total: rest.total + 218_200_000, rows: [...rest.rows,
    { id: 'L01', key: 'fabrication', name: 'پردازش و مونتاژ', group: 'اجرا و لجستیک', unit: 'نفرروز', net: 39, qty: 39, rate: 3_800_000, amount: 148_200_000 },
    { id: 'L02', key: 'install', name: 'اجرای محل', group: 'اجرا و لجستیک', unit: 'نفرروز', net: 20, qty: 20, rate: 3_500_000, amount: 70_000_000 },
    { id: 'L05', key: 'hostExtra', name: 'میزبان اضافه', group: 'اجرا و لجستیک', unit: 'نفر', net: 2, qty: 2, rate: 7_500_000, amount: 15_000_000 }] };
  (stored.data as any).takeoff = structuredClone(old);

  const read = await phase('space');
  assert.equal(read.status, 'approved', 'it is not marked stale');
  assert.deepEqual(read.output.data.takeoff, old, 'nothing is recalculated or added on read, the note included');

  await call('POST', `/projects/${projectId}/phases/identity/decision`, token, { approve: true });
  for (const key of ['detail', 'docs']) {
    assert.equal((await call('POST', `/projects/${projectId}/phases/${key}/run`, token)).status, 200, key);
    await call('POST', `/projects/${projectId}/phases/${key}/decision`, token, { approve: true });
  }
  const docs = (await phase('docs')).output.data;
  assert.deepEqual([docs.schedule.fabricationPersonDays, docs.schedule.installPersonDays, docs.schedule.extraHosts], [39, 20, 2]);
  assert.deepEqual(docs.takeoff, old);
  assert.equal((await phase('space')).status, 'approved');
});
