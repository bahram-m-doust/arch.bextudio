import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_PARAMS, LABOR_NOTE, normalizeParams, RATE_CATALOG, takeoff, type TakeoffParams } from '../src/studio/takeoff.ts';

interface Golden { sc: Record<string, unknown>; total: number; rows: Array<{ id: string; net: number; qty: number; amount: number }>; labor: Array<{ id: string; unit: string; qty: number }> }
// The demo's reference scenarios, with one correction: the demo priced fabrication (L01), installation (L02) and
// extra hosts (L05). Here those rows are in `labor` with their quantity only, the reserve (R01) is its percentage
// of the remaining rows, and the total is the new sum. Every other row is the demo's own value.
const golden = JSON.parse(readFileSync(new URL('./fixtures/takeoff_golden.json', import.meta.url), 'utf8')) as Golden[];

function fromDemo(sc: Record<string, unknown>): TakeoffParams {
  const p: Record<string, unknown> = { ...DEFAULT_PARAMS };
  for (const key of ['objective', 'facades', 'roof', 'wall', 'sampling', 'registration']) if (key in sc) p[key] = sc[key];
  if ('selected' in sc) p.scenario = sc.selected === 0 ? 'story' : sc.selected === 2 ? 'forum' : 'original';
  if ('vipCount' in sc) p.vip_count = sc.vipCount;
  if ('tasteStations' in sc) p.taste_stations = sc.tasteStations;
  if ('learnExtra' in sc) p.extra_hosts = sc.learnExtra;
  return p as unknown as TakeoffParams;
}

for (const scenario of golden) {
  test(`takeoff matches the demo: ${String(scenario.sc.name)}`, () => {
    const result = takeoff(fromDemo(scenario.sc));
    assert.deepEqual(
      result.rows.map((r) => [r.id, r.net, r.qty, r.amount]),
      scenario.rows.map((r) => [r.id, r.net, r.qty, r.amount]),
    );
    assert.equal(result.total, scenario.total);
    assert.deepEqual(result.labor?.map((r) => ({ id: r.id, unit: r.unit, qty: r.qty })), scenario.labor);
  });
}

test('labour is measured but not priced: not in the total, the reserve, the groups or the rates', () => {
  const none = takeoff({ ...DEFAULT_PARAMS, extra_hosts: 0 });
  const hosts = takeoff({ ...DEFAULT_PARAMS, extra_hosts: 4 }, { usd: null, maxAgeDays: 30, rates: Object.fromEntries(['fabrication', 'install', 'hostExtra'].map((key) => [key, { rate: 9_000_000, source: 'نرخ ثبت‌شدهٔ قدیمی', checkedAt: new Date().toISOString() }])) });
  assert.deepEqual(hosts.labor?.map((r) => [r.key, r.name, r.unit]), [['fabrication', 'پردازش و مونتاژ', 'نفرروز'], ['install', 'اجرای محل', 'نفرروز'], ['hostExtra', 'میزبان اضافه', 'نفر']]);
  assert.equal(hosts.labor?.[2]?.qty, 4);
  assert.equal(hosts.total, none.total, 'neither extra hosts nor a rate saved earlier for labour changes the estimate');
  assert.deepEqual(hosts.byGroup, none.byGroup);
  assert.equal(hosts.pricing.verified.length, 0);
  const priced = hosts.rows.filter((r) => r.id !== 'R01').reduce((s, r) => s + r.amount, 0);
  assert.equal(hosts.rows.find((r) => r.id === 'R01')?.amount, Math.round(priced * 0.07));
  assert.ok(hosts.rows.some((r) => r.id === 'L03') && hosts.rows.some((r) => r.id === 'L04'), 'transport and power stay in the estimate');
  assert.ok(!RATE_CATALOG.some((r) => ['fabrication', 'install', 'hostExtra'].includes(r.key)));
  assert.equal(hosts.laborNote, LABOR_NOTE);
  assert.equal(LABOR_NOTE, 'دستمزد ساخت و نصب جداگانه محاسبه و اعلام می‌شود');
});

test('normalizeParams clamps a wild proposal and reports it', () => {
  const { params, notes } = normalizeParams({ width: 500, depth: 'x', facades: 9, objective: 'fun', roof: 'yes', taste_stations: 2.6 });
  assert.equal(params.width, 60);
  assert.equal(params.depth, 10);
  assert.equal(params.facades, 4);
  assert.equal(params.objective, 'export');
  assert.equal(params.roof, true);
  assert.equal(params.taste_stations, 3);
  assert.equal(notes.length, 4);
  assert.ok(takeoff(params).total > 0);
});
