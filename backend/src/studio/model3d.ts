/**
 * Builds the booth's 3D massing model. The model (LLM) may propose where each
 * zone sits; this code checks that proposal and, when it does not hold, lays the
 * zones out itself, so a project always gets real, measured geometry.
 *
 * Axes, in metres: x runs along the booth width, y from the back wall (0) to
 * the front, z is up. The origin is the back-left corner on the hall floor.
 */
export interface ModelInput { width: number; depth: number; height: number; facades: 1 | 2 | 3 | 4; roof: boolean; wall: boolean }
export interface ZoneInput { name?: unknown; area_sqm?: unknown; purpose?: unknown; x?: unknown; y?: unknown; w?: unknown; d?: unknown; enclosed?: unknown }
export interface ZoneRect { name: string; x: number; y: number; w: number; d: number; enclosed: boolean; areaSqm: number }
export interface Box { id: string; kind: 'floor' | 'wall' | 'zone' | 'partition' | 'furniture' | 'frame'; label: string; x: number; y: number; z: number; w: number; d: number; h: number }
export type Side = 'back' | 'front' | 'left' | 'right';
export interface BoothModel { source: 'model' | 'code'; footprint: { width: number; depth: number; height: number }; openSides: Side[]; zones: ZoneRect[]; boxes: Box[]; notes: string[] }

const r2 = (n: number): number => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ENCLOSED_HINT = /vip|انبار|آبدار|مذاکره|جلسه|کنفرانس|خصوصی/i;
const FLOOR = 0.1;
const WALL = 0.1;

/** Which sides are open to an aisle, from the number of open faces in the brief. */
export function openSides(facades: number): Side[] {
  if (facades >= 4) return ['front', 'right', 'left', 'back'];
  if (facades === 3) return ['front', 'right', 'left'];
  if (facades === 2) return ['front', 'right'];
  return ['front'];
}

function overlap(a: ZoneRect, b: ZoneRect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const d = Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y);
  return w > 0 && d > 0 ? w * d : 0;
}

/** The proposal is used only when every zone is inside the booth and none overlap. */
function fromProposal(input: ModelInput, zones: ZoneInput[]): { rects: ZoneRect[] | null; reason: string } {
  const rects: ZoneRect[] = [];
  for (const [i, zone] of zones.entries()) {
    const [x, y, w, d] = [num(zone.x), num(zone.y), num(zone.w), num(zone.d)];
    const name = String(zone.name ?? `زون ${i + 1}`);
    if (x === null || y === null || w === null || d === null) return { rects: null, reason: `برای «${name}» مختصات داده نشده بود` };
    if (w < 0.5 || d < 0.5) return { rects: null, reason: `«${name}» کوچک‌تر از نیم متر بود` };
    if (x < -0.01 || y < -0.01 || x + w > input.width + 0.01 || y + d > input.depth + 0.01) return { rects: null, reason: `«${name}» از محدودهٔ غرفه بیرون بود` };
    rects.push({ name, x: r2(Math.max(0, x)), y: r2(Math.max(0, y)), w: r2(w), d: r2(d), enclosed: zone.enclosed === true || (zone.enclosed !== false && ENCLOSED_HINT.test(name)), areaSqm: r2(w * d) });
  }
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    if (overlap(rects[i]!, rects[j]!) > 0.05) return { rects: null, reason: `«${rects[i]!.name}» و «${rects[j]!.name}» روی هم افتاده بودند` };
  }
  return { rects, reason: '' };
}

/** Deterministic layout: zones fill rows from the back wall; the front stays free for circulation. */
function autoLayout(input: ModelInput, zones: ZoneInput[]): ZoneRect[] {
  const items = zones.map((zone, i) => ({ name: String(zone.name ?? `زون ${i + 1}`), area: Math.max(1, num(zone.area_sqm) ?? 1), enclosed: zone.enclosed === true || ENCLOSED_HINT.test(String(zone.name ?? '')) }));
  if (items.length === 0) return [];
  const usable = input.width * input.depth * 0.72;
  const total = items.reduce((sum, item) => sum + item.area, 0);
  const scale = total > usable ? usable / total : 1;
  // Enclosed rooms go to the back, open zones toward the aisle.
  items.sort((a, b) => Number(b.enclosed) - Number(a.enclosed));
  const rowCount = Math.max(1, Math.min(items.length, Math.round(Math.sqrt((items.length * input.depth) / input.width))));
  const perRow = Math.ceil(items.length / rowCount);
  const gap = 0.2;
  const rects: ZoneRect[] = [];
  let y = 0;
  for (let row = 0; row < rowCount; row++) {
    const group = items.slice(row * perRow, (row + 1) * perRow);
    if (group.length === 0) break;
    const rowArea = group.reduce((sum, item) => sum + item.area * scale, 0);
    const depth = Math.max(1, rowArea / input.width);
    let x = 0;
    for (const item of group) {
      const width = (item.area * scale) / depth;
      rects.push({ name: item.name, x: r2(x + gap / 2), y: r2(y + gap / 2), w: r2(Math.max(0.5, width - gap)), d: r2(Math.max(0.5, depth - gap)), enclosed: item.enclosed, areaSqm: r2(Math.max(0.5, width - gap) * Math.max(0.5, depth - gap)) });
      x += width;
    }
    y += depth;
  }
  return rects;
}

function boxesFor(input: ModelInput, open: Side[], zones: ZoneRect[]): Box[] {
  const { width: W, depth: D, height: H } = input;
  const boxes: Box[] = [{ id: 'floor', kind: 'floor', label: 'کف', x: 0, y: 0, z: 0, w: W, d: D, h: FLOOR }];
  if (input.wall) {
    if (!open.includes('back')) boxes.push({ id: 'wall_back', kind: 'wall', label: 'دیوار پشت', x: 0, y: 0, z: FLOOR, w: W, d: WALL, h: H - FLOOR });
    if (!open.includes('left')) boxes.push({ id: 'wall_left', kind: 'wall', label: 'دیوار چپ', x: 0, y: 0, z: FLOOR, w: WALL, d: D, h: H - FLOOR });
    if (!open.includes('right')) boxes.push({ id: 'wall_right', kind: 'wall', label: 'دیوار راست', x: W - WALL, y: 0, z: FLOOR, w: WALL, d: D, h: H - FLOOR });
  }
  if (input.roof) {
    const col = 0.15;
    const beam = 0.35;
    for (const [i, [x, y]] of [[0, 0], [W - col, 0], [0, D - col], [W - col, D - col]].entries()) boxes.push({ id: `column_${i + 1}`, kind: 'frame', label: 'ستون', x: x!, y: y!, z: FLOOR, w: col, d: col, h: H - FLOOR });
    boxes.push({ id: 'header_front', kind: 'frame', label: 'سردر جلو', x: 0, y: D - col, z: H - beam, w: W, d: col, h: beam });
    if (open.includes('right')) boxes.push({ id: 'header_right', kind: 'frame', label: 'سردر راست', x: W - col, y: 0, z: H - beam, w: col, d: D, h: beam });
    if (open.includes('left')) boxes.push({ id: 'header_left', kind: 'frame', label: 'سردر چپ', x: 0, y: 0, z: H - beam, w: col, d: D, h: beam });
    if (open.includes('back')) boxes.push({ id: 'header_back', kind: 'frame', label: 'سردر پشت', x: 0, y: 0, z: H - beam, w: W, d: col, h: beam });
  }
  zones.forEach((zone, i) => {
    const id = `zone_${i + 1}`;
    boxes.push({ id, kind: 'zone', label: zone.name, x: zone.x, y: zone.y, z: FLOOR, w: zone.w, d: zone.d, h: 0.03 });
    if (zone.enclosed) {
      const h = Math.min(H - FLOOR, 2.6);
      const t = 0.08;
      const door = Math.min(1, zone.w * 0.4);
      boxes.push({ id: `${id}_back`, kind: 'partition', label: zone.name, x: zone.x, y: zone.y, z: FLOOR, w: zone.w, d: t, h });
      boxes.push({ id: `${id}_left`, kind: 'partition', label: zone.name, x: zone.x, y: zone.y, z: FLOOR, w: t, d: zone.d, h });
      boxes.push({ id: `${id}_right`, kind: 'partition', label: zone.name, x: zone.x + zone.w - t, y: zone.y, z: FLOOR, w: t, d: zone.d, h });
      // The front partition leaves a door opening.
      boxes.push({ id: `${id}_front`, kind: 'partition', label: zone.name, x: zone.x + door, y: zone.y + zone.d - t, z: FLOOR, w: zone.w - door, d: t, h });
    } else {
      // A counter-height block marks what stands in an open zone.
      const w = Math.max(0.6, zone.w * 0.5);
      const d = Math.max(0.5, Math.min(0.9, zone.d * 0.3));
      boxes.push({ id: `${id}_unit`, kind: 'furniture', label: zone.name, x: zone.x + (zone.w - w) / 2, y: zone.y + Math.max(0, (zone.d - d) / 2), z: FLOOR + 0.03, w, d: Math.min(d, zone.d), h: 1 });
    }
  });
  return boxes.map((b) => ({ ...b, x: r2(b.x), y: r2(b.y), z: r2(b.z), w: r2(b.w), d: r2(b.d), h: r2(b.h) }));
}

export function buildModel(input: ModelInput, zones: ZoneInput[]): BoothModel {
  const notes: string[] = [];
  const proposal = fromProposal(input, zones);
  const rects = proposal.rects ?? autoLayout(input, zones);
  if (!proposal.rects && zones.length) notes.push(`جای زون‌ها را کد چید، چون در پیشنهاد مدل ${proposal.reason}.`);
  const open = openSides(input.facades);
  return { source: proposal.rects ? 'model' : 'code', footprint: { width: input.width, depth: input.depth, height: input.height }, openSides: open, zones: rects, boxes: boxesFor(input, open, rects), notes };
}

/** Wavefront OBJ, Y up, metres. Opens in SketchUp, Blender, 3ds Max and Rhino. */
export function toObj(model: BoothModel, title: string): string {
  const lines = [`# ${title.replace(/[\r\n]/g, ' ')}`, '# Units: metres. Y is up. Massing model generated by code.', ''];
  let offset = 0;
  for (const box of model.boxes) {
    lines.push(`o ${box.id}`, `# ${box.label.replace(/[\r\n]/g, ' ')}`);
    const xs = [box.x, box.x + box.w];
    const ys = [box.y, box.y + box.d];
    const zs = [box.z, box.z + box.h];
    // OBJ is Y-up: plan y becomes +Z, so the front of the booth faces the default camera.
    for (const z of zs) for (const y of ys) for (const x of xs) lines.push(`v ${x.toFixed(3)} ${z.toFixed(3)} ${y.toFixed(3)}`);
    const f = (a: number, b: number, c: number, d: number): string => `f ${offset + a} ${offset + b} ${offset + c} ${offset + d}`;
    lines.push(f(1, 2, 4, 3), f(5, 7, 8, 6), f(1, 5, 6, 2), f(3, 4, 8, 7), f(1, 3, 7, 5), f(2, 6, 8, 4), '');
    offset += 8;
  }
  return lines.join('\n');
}
