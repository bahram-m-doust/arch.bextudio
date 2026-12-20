/**
 * Detailed 3D scene of the booth.
 *
 * A strong model designs the scene as a list of parts (boxes, cylinders and
 * extruded outlines) with materials. This file is the judge: it normalises the
 * proposal, checks it against the booth from the brief, and turns whatever
 * passes into triangles for the viewer and for export. Nothing the model
 * writes reaches the screen without passing `validateScene`.
 *
 * Plan axes are the same as in model3d.ts: x along the width, y from the back
 * wall to the front aisle. A part's z is measured from the finished floor.
 */
import type { BoothModel, Box, ZoneRect } from './model3d.ts';

export const FLOOR = 0.1;
export const WALL = 0.1;
export const MAX_PARTS = 250;
const GRID = 0.25;

export interface Material { id: string; name: string; color: string; finish: string }
interface PartBase { id: string; label: string; zone: number; material: string; z: number; h: number; hung: boolean }
export interface BoxPart extends PartBase { type: 'box'; x: number; y: number; w: number; d: number; rot: number }
export interface CylinderPart extends PartBase { type: 'cylinder'; x: number; y: number; r: number }
export interface PrismPart extends PartBase { type: 'prism'; points: Array<[number, number]> }
export type Part = BoxPart | CylinderPart | PrismPart;
export interface Scene { materials: Material[]; parts: Part[]; notes: string }
export interface Mesh { id: string; label: string; kind: string; color: [number, number, number]; v: number[]; t: number[] }
export interface SceneGeometry { source: 'design' | 'massing'; footprint: { width: number; depth: number; height: number }; meshes: Mesh[]; labels: Array<{ text: string; x: number; y: number; z: number }> }

type Pt = [number, number];
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');

/** Plan outline of a part, as a polygon. */
export function outline(part: Part): Pt[] {
  if (part.type === 'prism') return part.points.map(([x, y]) => [x, y] as Pt);
  if (part.type === 'cylinder') {
    const n = 24;
    return Array.from({ length: n }, (_, i) => [part.x + part.r * Math.cos((i / n) * 2 * Math.PI), part.y + part.r * Math.sin((i / n) * 2 * Math.PI)] as Pt);
  }
  const cx = part.x + part.w / 2;
  const cy = part.y + part.d / 2;
  const a = (part.rot * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Pt[]).map(([sx, sy]) => {
    const [dx, dy] = [(sx * part.w) / 2, (sy * part.d) / 2];
    return [cx + dx * c - dy * s, cy + dx * s + dy * c] as Pt;
  });
}

const bounds = (pts: Pt[]) => ({ x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])) });
const signedArea = (pts: Pt[]): number => pts.reduce((sum, p, i) => { const q = pts[(i + 1) % pts.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

function inside(pts: Pt[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Shortest distance from a point to the outline of a polygon. */
function edgeDistance(pts: Pt[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [pts[i]!, pts[(i + 1) % pts.length]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = dx * dx + dy * dy;
    const k = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len));
    best = Math.min(best, Math.hypot(x - (a[0] + k * dx), y - (a[1] + k * dy)));
  }
  return best;
}

function selfIntersects(pts: Pt[]): boolean {
  const cross = (a: Pt, b: Pt, c: Pt): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const n = pts.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
    const [a, b, c, d] = [pts[i]!, pts[(i + 1) % n]!, pts[j]!, pts[(j + 1) % n]!];
    if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
  }
  return false;
}

/** Reads the model's JSON into typed parts. Problems with the shape itself are reported per part. */
export function parseScene(raw: unknown): { scene: Scene; errors: string[] } {
  const errors: string[] = [];
  const source = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const materials: Material[] = [];
  for (const [i, item] of (Array.isArray(source.materials) ? source.materials : []).slice(0, 24).entries()) {
    const m = (item ?? {}) as Record<string, unknown>;
    const id = text(m.id, 40);
    const color = text(m.color, 9).toLowerCase();
    if (!id || materials.some((x) => x.id === id)) { errors.push(`متریال شمارهٔ ${i + 1} شناسهٔ یکتا ندارد`); continue; }
    if (!/^#[0-9a-f]{6}$/.test(color)) { errors.push(`رنگ متریال «${id}» باید به شکل #rrggbb باشد`); continue; }
    materials.push({ id, name: text(m.name, 80) || id, color, finish: text(m.finish, 40) });
  }
  if (materials.length === 0) errors.push('هیچ متریال معتبری تعریف نشده است');

  const parts: Part[] = [];
  const list = Array.isArray(source.parts) ? source.parts : [];
  if (list.length > MAX_PARTS) errors.push(`تعداد قطعه‌ها ${list.length} است؛ حداکثر ${MAX_PARTS} مجاز است`);
  for (const [i, item] of list.slice(0, MAX_PARTS).entries()) {
    const p = (item ?? {}) as Record<string, unknown>;
    const id = text(p.id, 60).replace(/[^A-Za-z0-9_-]/g, '_') || `part_${i + 1}`;
    const name = `قطعهٔ «${id}»`;
    if (parts.some((x) => x.id === id)) { errors.push(`${name}: شناسه تکراری است`); continue; }
    const [z, h] = [num(p.z) ?? 0, num(p.h)];
    if (h === null || h < 0.005) { errors.push(`${name}: ارتفاع h معتبر نیست`); continue; }
    const base = { id, label: text(p.label, 80) || id, zone: Number.isInteger(p.zone) ? (p.zone as number) : 0, material: text(p.material, 40), z: r3(z), h: r3(h), hung: p.hung === true };
    if (p.type === 'box') {
      const [x, y, w, d] = [num(p.x), num(p.y), num(p.w), num(p.d)];
      if (x === null || y === null || w === null || d === null || w < 0.005 || d < 0.005) { errors.push(`${name}: برای box مقدارهای x، y، w، d لازم است`); continue; }
      parts.push({ ...base, type: 'box', x: r3(x), y: r3(y), w: r3(w), d: r3(d), rot: r3(((num(p.rot) ?? 0) % 360 + 360) % 360) });
    } else if (p.type === 'cylinder') {
      const [x, y, r] = [num(p.x), num(p.y), num(p.r)];
      if (x === null || y === null || r === null || r < 0.005) { errors.push(`${name}: برای cylinder مقدارهای x، y، r لازم است`); continue; }
      parts.push({ ...base, type: 'cylinder', x: r3(x), y: r3(y), r: r3(r) });
    } else if (p.type === 'prism') {
      const points = (Array.isArray(p.points) ? p.points : []).map((q) => (Array.isArray(q) ? [num(q[0]), num(q[1])] : [null, null]));
      if (points.length < 3 || points.length > 32 || points.some((q) => q[0] === null || q[1] === null)) { errors.push(`${name}: برای prism بین ۳ تا ۳۲ نقطهٔ [x,y] لازم است`); continue; }
      const pts = points.map((q) => [r3(q[0] as number), r3(q[1] as number)] as Pt);
      if (Math.abs(signedArea(pts)) < 0.002) { errors.push(`${name}: مساحت مقطع prism تقریباً صفر است`); continue; }
      if (selfIntersects(pts)) { errors.push(`${name}: ضلع‌های مقطع prism همدیگر را قطع می‌کنند`); continue; }
      parts.push({ ...base, type: 'prism', points: pts });
    } else {
      errors.push(`${name}: نوع باید box، cylinder یا prism باشد`);
    }
  }
  return { scene: { materials, parts, notes: text(source.notes, 600) }, errors };
}

export interface SceneContext { width: number; depth: number; height: number; closed: { back: boolean; left: boolean; right: boolean }; zones: ZoneRect[] }

export function contextOf(model: BoothModel): SceneContext {
  const open = new Set(model.openSides);
  const hasWalls = model.boxes.some((b) => b.kind === 'wall');
  return { width: model.footprint.width, depth: model.footprint.depth, height: model.footprint.height, closed: { back: hasWalls && !open.has('back'), left: hasWalls && !open.has('left'), right: hasWalls && !open.has('right') }, zones: model.zones };
}

/** The room parts may occupy: inside the perimeter walls and under the allowed height. */
export function interior(ctx: SceneContext) {
  return { x0: ctx.closed.left ? WALL : 0, x1: ctx.width - (ctx.closed.right ? WALL : 0), y0: ctx.closed.back ? WALL : 0, y1: ctx.depth, clear: r3(ctx.height - FLOOR) };
}

/**
 * Every rule a scene must meet. Returns messages in Persian, written so they
 * can be sent back to the model as a correction list and shown to the user.
 */
export function validateScene(scene: Scene, ctx: SceneContext): string[] {
  const errors: string[] = [];
  const room = interior(ctx);
  const tol = 0.02;
  const materialIds = new Set(scene.materials.map((m) => m.id));
  const shapes = scene.parts.map((part) => { const poly = outline(part); return { part, poly, box: bounds(poly), top: part.z + part.h }; });

  const minimum = Math.max(12, ctx.zones.length * 3);
  if (scene.parts.length < minimum) errors.push(`صحنه فقط ${scene.parts.length} قطعه دارد؛ برای این غرفه دست‌کم ${minimum} قطعه لازم است تا مبلمان و سازه قابل تشخیص باشد`);

  for (const { part, box, top } of shapes) {
    const name = `قطعهٔ «${part.id}»`;
    if (!materialIds.has(part.material)) errors.push(`${name}: متریال «${part.material}» تعریف نشده است`);
    if (box.x0 < room.x0 - tol || box.x1 > room.x1 + tol || box.y0 < room.y0 - tol || box.y1 > room.y1 + tol) {
      errors.push(`${name}: از محدودهٔ داخلی غرفه بیرون زده است (x از ${room.x0} تا ${r3(room.x1)}، y از ${room.y0} تا ${r3(room.y1)}؛ این قطعه x ${r3(box.x0)}..${r3(box.x1)}، y ${r3(box.y0)}..${r3(box.y1)})`);
    }
    if (part.z < -tol) errors.push(`${name}: زیر کف قرار گرفته است (z=${part.z})`);
    if (top > room.clear + tol) errors.push(`${name}: از ارتفاع مجاز بالاتر رفته است (بالای قطعه ${r3(top)}، حداکثر ${room.clear})`);
    if (part.hung && part.z < 2.1) errors.push(`${name}: قطعهٔ آویز باید دست‌کم ۲٫۱ متر از کف فاصله داشته باشد (z=${part.z})`);
    if (part.zone < 0 || part.zone > ctx.zones.length) errors.push(`${name}: شمارهٔ زون ${part.zone} وجود ندارد`);
    else if (part.zone > 0) {
      const zone = ctx.zones[part.zone - 1]!;
      const [cx, cy] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
      if (cx < zone.x - 0.3 || cx > zone.x + zone.w + 0.3 || cy < zone.y - 0.3 || cy > zone.y + zone.d + 0.3) {
        errors.push(`${name}: برای زون ${part.zone} («${zone.name}») ثبت شده ولی بیرون آن است (زون x ${zone.x}..${r3(zone.x + zone.w)}، y ${zone.y}..${r3(zone.y + zone.d)})`);
      }
    }
  }
  ctx.zones.forEach((zone, i) => {
    if (!scene.parts.some((p) => p.zone === i + 1)) errors.push(`زون ${i + 1} («${zone.name}») هیچ قطعه‌ای ندارد`);
  });

  // Nothing floats: a part stands on the floor, hangs, is fixed to a perimeter wall, or rests on or against a part that does.
  const grounded = shapes.map(({ part, box }) => part.z <= tol || part.hung
    || (ctx.closed.back && box.y0 <= room.y0 + 0.03) || (ctx.closed.left && box.x0 <= room.x0 + 0.03) || (ctx.closed.right && box.x1 >= room.x1 - 0.03));
  for (let changed = true; changed;) {
    changed = false;
    shapes.forEach((a, i) => {
      if (grounded[i]) return;
      const held = shapes.some((b, j) => {
        if (!grounded[j] || i === j) return false;
        const overlapX = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
        const overlapY = Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0);
        const overlapZ = Math.min(a.top, b.top) - Math.max(a.part.z, b.part.z);
        const onTop = Math.abs(a.part.z - b.top) <= 0.03 && overlapX > 0.005 && overlapY > 0.005;
        const under = Math.abs(a.top - b.part.z) <= 0.03 && b.part.hung && overlapX > 0.005 && overlapY > 0.005;
        const beside = overlapZ > 0.005 && overlapX > -0.03 && overlapY > -0.03 && (overlapX > 0.005 || overlapY > 0.005);
        return onTop || under || beside;
      });
      if (held) { grounded[i] = true; changed = true; }
    });
  }
  shapes.forEach(({ part }, i) => { if (!grounded[i]) errors.push(`قطعهٔ «${part.id}»: معلق است؛ نه روی کف است، نه روی قطعهٔ دیگر، نه به دیوار یا قطعهٔ کناری چسبیده (z=${part.z})`); });

  // Solid parts must not run through each other. Only shapes whose extent is exact are compared.
  const solid = shapes.map(({ part, box, top }) => {
    if (part.z <= tol && part.h <= 0.05) return null; // a floor finish such as a rug; furniture stands on it
    if (part.type === 'box' && part.rot % 90 === 0) return { id: part.id, x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1, z0: part.z, z1: top };
    if (part.type === 'cylinder') { const k = part.r * 0.7; return { id: part.id, x0: part.x - k, x1: part.x + k, y0: part.y - k, y1: part.y + k, z0: part.z, z1: top }; }
    return null;
  });
  let clashes = 0;
  for (let i = 0; i < solid.length && clashes < 12; i++) for (let j = i + 1; j < solid.length && clashes < 12; j++) {
    const [a, b] = [solid[i], solid[j]];
    if (!a || !b) continue;
    // Overlap on every axis means the solids intersect. The allowance shrinks for thin parts, so a slab sunk into a block is caught too.
    const axes = [[a.x0, a.x1, b.x0, b.x1], [a.y0, a.y1, b.y0, b.y1], [a.z0, a.z1, b.z0, b.z1]] as const;
    const overlaps = axes.map(([a0, a1, b0, b1]) => Math.min(a1, b1) - Math.max(a0, b0));
    // Two panels crossing at a corner, or a thin leg entering a table top, overlap only along a thin line: that is how such
    // joints are drawn and is let through. A clash needs real overlap on at least two axes.
    const through = axes.every(([a0, a1, b0, b1], k) => overlaps[k]! > Math.min(0.05, 0.5 * Math.min(a1 - a0, b1 - b0)))
      && [...overlaps].sort((x, y) => x - y)[1]! > 0.15;
    const depth = Math.min(...overlaps);
    if (through) { clashes++; errors.push(`قطعه‌های «${a.id}» و «${b.id}» حدود ${Math.round(depth * 100)} سانتی‌متر در هم فرو رفته‌اند`); }
  }

  // Circulation: people must be able to walk from an open side to every zone.
  const cols = Math.ceil(ctx.width / GRID);
  const rows = Math.ceil(ctx.depth / GRID);
  const blocked = new Uint8Array(cols * rows);
  for (const { part, poly, box, top } of shapes) {
    if (part.z >= 2 || top <= 0.15) continue; // overhead parts and flat floor finishes do not block walking
    // A cell is taken when its centre is inside the part or within half a cell of its edge, so a thin partition still closes a gap.
    for (let r = Math.max(0, Math.floor((box.y0 - GRID) / GRID)); r <= Math.min(rows - 1, Math.floor((box.y1 + GRID) / GRID)); r++) {
      for (let c = Math.max(0, Math.floor((box.x0 - GRID) / GRID)); c <= Math.min(cols - 1, Math.floor((box.x1 + GRID) / GRID)); c++) {
        const [px, py] = [(c + 0.5) * GRID, (r + 0.5) * GRID];
        if (inside(poly, px, py) || edgeDistance(poly, px, py) < GRID / 2 - 0.005) blocked[r * cols + c] = 1;
      }
    }
  }
  const covered = blocked.reduce((sum, cell) => sum + cell, 0) / blocked.length;
  if (covered > 0.55) errors.push(`${Math.round(covered * 100)}٪ کف با قطعه پر شده است؛ برای حرکت بازدیدکننده حداکثر ۵۵٪ مجاز است`);
  const reached = new Uint8Array(cols * rows);
  const queue: number[] = [];
  const seed = (c: number, r: number): void => { const k = r * cols + c; if (!blocked[k] && !reached[k]) { reached[k] = 1; queue.push(k); } };
  for (let c = 0; c < cols; c++) { seed(c, rows - 1); if (!ctx.closed.back) seed(c, 0); }
  for (let r = 0; r < rows; r++) { if (!ctx.closed.left) seed(0, r); if (!ctx.closed.right) seed(cols - 1, r); }
  while (queue.length) {
    const k = queue.pop() as number;
    const [c, r] = [k % cols, Math.floor(k / cols)];
    if (c > 0) seed(c - 1, r);
    if (c < cols - 1) seed(c + 1, r);
    if (r > 0) seed(c, r - 1);
    if (r < rows - 1) seed(c, r + 1);
  }
  ctx.zones.forEach((zone, i) => {
    // An enclosed room must be reachable inside its walls; an open zone may be served from just beside it.
    const m = zone.enclosed ? -Math.min(0.3, zone.w / 2 - 0.13, zone.d / 2 - 0.13) : 0.3;
    let ok = false;
    for (let r = 0; r < rows && !ok; r++) {
      const py = (r + 0.5) * GRID;
      if (py < zone.y - m || py > zone.y + zone.d + m) continue;
      for (let c = 0; c < cols && !ok; c++) {
        const px = (c + 0.5) * GRID;
        ok = px >= zone.x - m && px <= zone.x + zone.w + m && reached[r * cols + c] === 1;
      }
    }
    if (!ok) errors.push(`زون ${i + 1} («${zone.name}») از راهرو قابل دسترسی نیست؛ ورودی آن با قطعه‌ها بسته شده است`);
  });
  return errors;
}

// ---------- Geometry ----------

/** Ear clipping for a simple polygon; returns index triples into `pts`. */
export function triangulate(pts: Pt[]): number[] {
  const order = pts.map((_, i) => i);
  if (signedArea(pts) < 0) order.reverse();
  const out: number[] = [];
  const cross = (a: Pt, b: Pt, c: Pt): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  let guard = pts.length * pts.length + 8;
  while (order.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < order.length; i++) {
      const [ia, ib, ic] = [order[(i + order.length - 1) % order.length]!, order[i]!, order[(i + 1) % order.length]!];
      const [a, b, c] = [pts[ia]!, pts[ib]!, pts[ic]!];
      if (cross(a, b, c) <= 1e-12) continue; // reflex or flat corner
      if (order.some((k) => k !== ia && k !== ib && k !== ic && inside([a, b, c], pts[k]![0], pts[k]![1]))) continue;
      out.push(ia, ib, ic);
      order.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (order.length === 3) out.push(order[0]!, order[1]!, order[2]!);
  return out;
}

const hexToRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** Extrudes a plan outline between two world heights. */
function extrude(id: string, label: string, kind: string, color: [number, number, number], poly: Pt[], z0: number, z1: number): Mesh {
  const n = poly.length;
  const v: number[] = [];
  for (const z of [z0, z1]) for (const [x, y] of poly) v.push(r3(x), r3(y), r3(z));
  const t: number[] = [];
  const cap = triangulate(poly);
  for (let i = 0; i < cap.length; i += 3) {
    t.push(cap[i]!, cap[i + 2]!, cap[i + 1]!); // bottom
    t.push(n + cap[i]!, n + cap[i + 1]!, n + cap[i + 2]!); // top
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    t.push(i, j, n + j, i, n + j, n + i);
  }
  return { id, label, kind, color, v, t };
}

const ZONE_COLORS: Array<[number, number, number]> = [[14, 143, 176], [124, 58, 237], [5, 150, 105], [217, 119, 6], [219, 39, 119], [37, 99, 235], [101, 163, 13], [220, 38, 38]];
const KIND_COLORS: Record<string, [number, number, number]> = { floor: [233, 230, 223], wall: [214, 210, 201], partition: [196, 206, 216], frame: [58, 58, 68] };
const tint = (c: [number, number, number], t: number): [number, number, number] => [Math.round(c[0] + (255 - c[0]) * t), Math.round(c[1] + (255 - c[1]) * t), Math.round(c[2] + (255 - c[2]) * t)];

function boxMesh(box: Box): Mesh {
  const index = Math.max(0, Number(box.id.split('_')[1]) - 1) % ZONE_COLORS.length;
  const color = box.kind === 'zone' ? tint(ZONE_COLORS[index]!, 0.65) : box.kind === 'furniture' ? tint(ZONE_COLORS[index]!, 0.15) : KIND_COLORS[box.kind] ?? [200, 200, 200];
  return extrude(box.id, box.label, box.kind, color, [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.d], [box.x, box.y + box.d]], box.z, box.z + box.h);
}

/** Triangles for the viewer and for export: the designed scene when there is one, the massing model otherwise. */
export function geometry(model: BoothModel, scene: Scene | null): SceneGeometry {
  const labels = model.zones.map((zone) => ({ text: zone.name, x: r3(zone.x + zone.w / 2), y: r3(zone.y + zone.d / 2), z: 0 }));
  if (!scene) {
    for (const [i, zone] of model.zones.entries()) labels[i]!.z = zone.enclosed ? Math.min(model.footprint.height, 2.7) + 0.25 : 1.4;
    return { source: 'massing', footprint: model.footprint, meshes: model.boxes.map(boxMesh), labels };
  }
  const colors = new Map(scene.materials.map((m) => [m.id, hexToRgb(m.color)]));
  const meshes = model.boxes.filter((b) => b.kind === 'floor' || b.kind === 'wall').map(boxMesh);
  for (const part of scene.parts) meshes.push(extrude(part.id, part.label, 'part', colors.get(part.material) ?? [200, 200, 200], outline(part), FLOOR + part.z, FLOOR + part.z + part.h));
  model.zones.forEach((zone, i) => {
    const tops = scene.parts.filter((p) => p.zone === i + 1 && !p.hung).map((p) => p.z + p.h);
    labels[i]!.z = r3(FLOOR + Math.min(Math.max(1.2, ...tops), model.footprint.height - FLOOR) + 0.25);
  });
  return { source: 'design', footprint: model.footprint, meshes, labels };
}

const mtlName = (color: [number, number, number]): string => `m_${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
const clean = (value: string): string => value.replace(/[\r\n]/g, ' ');

/** Wavefront OBJ (metres, Y up) with one material per colour. Faces are wound outward. */
export function toObjFile(geo: SceneGeometry, title: string, mtlFile: string): string {
  const lines = [`# ${clean(title)}`, `# Units: metres. Y is up. ${geo.source === 'design' ? 'Designed scene, checked by code.' : 'Massing model generated by code.'}`, `mtllib ${mtlFile}`, ''];
  let offset = 0;
  for (const mesh of geo.meshes) {
    lines.push(`o ${mesh.id}`, `# ${clean(mesh.label)}`, `usemtl ${mtlName(mesh.color)}`);
    const count = mesh.v.length / 3;
    // Plan (x, y, z-up) becomes (X, Y-up, Z): the front of the booth faces the default camera.
    for (let i = 0; i < count; i++) lines.push(`v ${mesh.v[i * 3]!.toFixed(3)} ${mesh.v[i * 3 + 2]!.toFixed(3)} ${mesh.v[i * 3 + 1]!.toFixed(3)}`);
    // The axis swap mirrors the winding, so each triangle is written reversed to keep normals outward.
    for (let i = 0; i < mesh.t.length; i += 3) lines.push(`f ${offset + mesh.t[i]! + 1} ${offset + mesh.t[i + 2]! + 1} ${offset + mesh.t[i + 1]! + 1}`);
    lines.push('');
    offset += count;
  }
  return lines.join('\n');
}

export function toMtlFile(geo: SceneGeometry): string {
  const seen = new Map<string, [number, number, number]>();
  for (const mesh of geo.meshes) seen.set(mtlName(mesh.color), mesh.color);
  return [...seen].map(([name, c]) => `newmtl ${name}\nKd ${(c[0] / 255).toFixed(4)} ${(c[1] / 255).toFixed(4)} ${(c[2] / 255).toFixed(4)}\nKa 0 0 0\nKs 0.04 0.04 0.04\nNs 20\nd 1\nillum 2\n`).join('\n');
}

// ---------- Prompt ----------

export const SCENE_SYSTEM = `تو طراح ارشد غرفهٔ نمایشگاهی هستی و مدل سه‌بعدی یک غرفه را به‌صورت دادهٔ دقیق می‌سازی. خروجی تو مستقیم به هندسه تبدیل و با کد کنترل می‌شود؛ هر قطعه‌ای که قاعده‌ها را رعایت نکند رد می‌شود.

قاعده‌های مختصات (همه به متر):
- x در امتداد طول غرفه، y از دیوار پشت (۰) به سمت راهروی جلو. z از روی کف تمام‌شده (۰) به بالا.
- box: x و y گوشهٔ کمینهٔ جعبه پیش از چرخش، w در امتداد x، d در امتداد y، h ارتفاع، rot چرخش حول مرکز خود جعبه به درجه (اگر لازم نیست ۰).
- cylinder: x و y مرکز، r شعاع، h ارتفاع.
- prism: points فهرست نقطه‌های [x,y] مقطع در پلان (۳ تا ۳۲ نقطه، بدون تقاطع)، h ارتفاع. برای پیشخوان منحنی، سکو با گوشهٔ پخ، قوس و سردر شکل‌دار از prism استفاده کن.

قاعده‌های طراحی:
- کف و دیوارهای پیرامونی را کد می‌سازد؛ آن‌ها را نساز. هر چیز دیگر با توست: مبلمان، پیشخوان، قفسه و طبقه، ویترین، پارتیشن و درِ اتاق بسته، سکو، سردر و سازهٔ سقف، لایت‌باکس و پنل گرافیکی، گلدان، تجهیزات.
- هر قطعه باید کامل داخل محدودهٔ داخلی و زیر ارتفاع مجاز باشد.
- هیچ قطعه‌ای معلق نباشد: یا روی کف (z=0)، یا دقیقاً روی قطعهٔ دیگر (z برابر بالای آن)، یا چسبیده به دیوار یا قطعهٔ کناری. قطعهٔ آویز از سقف hung=true می‌گیرد و باید دست‌کم ۲٫۱ متر بالای کف باشد.
- قطعه‌های توپر در هم فرو نروند؛ فقط می‌توانند مماس باشند.
- قطعه‌های هر زون داخل همان زون باشند و zone آن‌ها شمارهٔ زون باشد. سازهٔ کلی و سردر zone=0.
- مسیر حرکت باز بماند: هر زون از ضلع باز قابل دسترسی باشد، اتاق بسته درگاه دست‌کم ۰٫۹ متری داشته باشد، و بیش از نیمی از کف پر نشود.
- فرش و کف‌پوش نازک (h تا ۰٫۰۵) روی کف مجاز است و مبلمان روی آن با z=0 می‌ایستد. اگر سکو می‌سازی، هر چه روی آن است باید z برابر ارتفاع سکو داشته باشد.
- اندازه‌های واقعی: پیشخوان ۱٫۰ تا ۱٫۱، میز ۰٫۷۵، نشیمن صندلی ۰٫۴۵، میز بار ۱٫۰۵، عمق قفسه ۰٫۳ تا ۰٫۴، ضخامت پنل و پارتیشن ۰٫۰۵ تا ۰٫۱، ارتفاع پارتیشن اتاق ۲٫۴ تا ۲٫۶.
- بدنهٔ توخالی (قفسه، ویترین، اتاق) را با پنل‌های جدا بساز، نه یک جعبهٔ توپر که قطعه‌های دیگر داخلش بروند.
- مبلمان را از چند قطعه بساز تا قابل تشخیص باشد (مثلاً میز = صفحه + پایه؛ قفسه = بدنه + طبقه‌ها؛ صندلی = نشیمن + پشتی).
- رنگ و متریال را فقط از هویت بصری و دانش برند و اتود انتخاب‌شده بگیر. اگر رنگ برند مشخص است همان کد رنگ را به کار ببر.
- متن و لوگو نساز؛ جای آن‌ها یک پنل ساده با رنگ مناسب بگذار و در label بنویس چیست.

فقط یک شیء JSON برگردان، بدون هیچ متن دیگر:
{"materials":[{"id":"m1","name":"...","color":"#rrggbb","finish":"مات|براق|چوب|فلز|شیشه|پارچه"}],"parts":[{"id":"reception_counter","type":"box","label":"پیشخوان پذیرش","zone":1,"material":"m1","x":0,"y":0,"z":0,"w":2,"d":0.6,"h":1.05,"rot":0},{"id":"stool_1","type":"cylinder","label":"چهارپایه","zone":1,"material":"m1","x":1,"y":1,"z":0,"r":0.18,"h":0.45},{"id":"curved_plinth","type":"prism","label":"سکوی نمایش","zone":2,"material":"m1","z":0,"h":0.4,"points":[[3,3],[4,3],[4.3,3.6],[3,4]]}],"notes":"یک یا دو جمله دربارهٔ منطق طراحی"}
شناسهٔ هر قطعه یکتا و با حروف لاتین باشد. حداکثر ${MAX_PARTS} قطعه.`;

export function sceneBrief(ctx: SceneContext, openSides: string[]): string {
  const room = interior(ctx);
  const layout = { footprint: { width: ctx.width, depth: ctx.depth, height: ctx.height }, interior: { x: [room.x0, r3(room.x1)], y: [room.y0, r3(room.y1)], max_top_z: room.clear }, open_sides: openSides, zones: ctx.zones.map((z, i) => ({ zone: i + 1, name: z.name, x: z.x, y: z.y, w: z.w, d: z.d, enclosed: z.enclosed })) };
  return `## هندسهٔ ثابت غرفه (از فرم بریف و فاز فضا؛ تغییرش نده)\n<<<LAYOUT\n${JSON.stringify(layout)}\nLAYOUT>>>\nضلع‌های باز به راهرو: ${openSides.join('، ')}. ضلع‌های دیگر دیوار دارند. دست‌کم ${Math.max(12, ctx.zones.length * 3)} قطعه لازم است.`;
}
