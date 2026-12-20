import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildModel, openSides, toObj } from '../src/studio/model3d.ts';

const booth = { width: 9, depth: 6, height: 4, facades: 2 as const, roof: true, wall: true };
const inside = (m: ReturnType<typeof buildModel>) => m.zones.every((z) => z.x >= 0 && z.y >= 0 && z.x + z.w <= m.footprint.width + 0.01 && z.y + z.d <= m.footprint.depth + 0.01);
const noOverlap = (m: ReturnType<typeof buildModel>) => m.zones.every((a, i) => m.zones.every((b, j) => i >= j || Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) <= 0.01 || Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y) <= 0.01));

test('open sides follow the booth position', () => {
  assert.deepEqual(openSides(1), ['front']);
  assert.deepEqual(openSides(2), ['front', 'right']);
  assert.equal(openSides(4).length, 4);
});

test('a valid proposal from the model is used as given', () => {
  const m = buildModel(booth, [{ name: 'پذیرش', x: 0, y: 3, w: 4, d: 3 }, { name: 'VIP', x: 5, y: 0, w: 4, d: 3 }]);
  assert.equal(m.source, 'model');
  assert.deepEqual(m.notes, []);
  assert.equal(m.zones[1]!.enclosed, true);
  assert.ok(m.boxes.some((b) => b.id === 'zone_2_front' && b.kind === 'partition'));
  // Two open sides: back and left walls only.
  assert.deepEqual(m.boxes.filter((b) => b.kind === 'wall').map((b) => b.id), ['wall_back', 'wall_left']);
});

test('overlapping, outside or missing coordinates fall back to a layout made by code', () => {
  for (const zones of [
    [{ name: 'a', area_sqm: 18, x: 0, y: 0, w: 4, d: 3 }, { name: 'b', area_sqm: 20, x: 2, y: 1, w: 4, d: 3 }],
    [{ name: 'a', area_sqm: 18, x: 7, y: 0, w: 4, d: 3 }],
    [{ name: 'a', area_sqm: 18 }, { name: 'b', area_sqm: 42 }, { name: 'مذاکره', area_sqm: 24 }, { name: 'd', area_sqm: 90 }],
  ]) {
    const m = buildModel(booth, zones);
    assert.equal(m.source, 'code');
    assert.equal(m.notes.length, 1);
    assert.equal(m.zones.length, zones.length);
    assert.ok(inside(m), 'zones stay inside the booth');
    assert.ok(noOverlap(m), 'zones do not overlap');
  }
});

test('an island booth has no perimeter walls and no zones still gives a model', () => {
  const m = buildModel({ ...booth, facades: 4 }, []);
  assert.equal(m.boxes.filter((b) => b.kind === 'wall').length, 0);
  assert.ok(m.boxes.some((b) => b.id === 'floor'));
});

test('OBJ export has eight vertices and six faces per box, with valid indices', () => {
  const m = buildModel(booth, [{ name: 'پذیرش', area_sqm: 12 }]);
  const lines = toObj(m, 'test\nname').split('\n');
  const v = lines.filter((l) => l.startsWith('v ')).length;
  const faces = lines.filter((l) => l.startsWith('f '));
  assert.equal(v, m.boxes.length * 8);
  assert.equal(faces.length, m.boxes.length * 6);
  assert.ok(faces.every((f) => f.split(' ').slice(1).every((i) => Number(i) >= 1 && Number(i) <= v)));
  assert.equal(lines[0], '# test name');
});
