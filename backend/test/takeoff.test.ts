import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_PARAMS, normalizeParams, takeoff, type TakeoffParams } from '../src/studio/takeoff.ts';

interface Golden { sc: Record<string, unknown>; total: number; rows: Array<{ id: string; net: number; qty: number; amount: number }> }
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
  });
}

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
