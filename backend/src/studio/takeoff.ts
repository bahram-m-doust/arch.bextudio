/**
 * Quantity takeoff and cost estimate. Pure code: the language model never
 * produces a number that ends up here. It only proposes the parameters, which
 * `normalizeParams` clamps to allowed ranges before anything is computed.
 *
 * The formulas are a port of the V9 demo and are checked row by row against
 * 12 reference scenarios in test/takeoff.test.ts. Rates are the demo's sample
 * rates in toman; they are placeholders, not market prices.
 *
 * One deliberate difference from the demo: fabrication, installation and extra
 * hosts are measured but not priced. They are in `labor`, not in `rows`, so
 * they are in neither the total nor the base of the reserve.
 */

export interface TakeoffParams {
  width: number; depth: number; height: number;
  objective: 'export' | 'consumer';
  facades: 1 | 2 | 3 | 4;
  scenario: 'original' | 'story' | 'forum';
  roof: boolean; wall: boolean; sampling: boolean; registration: boolean;
  vip_count: number | null;
  taste_stations: number;
  extra_hosts: number;
  kit_cost: number;
  waste_pct: number;
  reserve_pct: number;
  /** Equipment to price, by key. `null` keeps the demo's default set. */
  gear: string[] | null;
}

export interface TakeoffRow { id: string; key: string; name: string; group: string; unit: string; net: number; qty: number; rate: number; amount: number }
/** Work that is measured for the build schedule but priced separately, outside this estimate. */
export interface LaborItem { id: string; key: string; name: string; unit: string; qty: number }
export interface PriceBasis {
  /** When this estimate was priced. */
  pricedAt: string;
  usd: { toman: number; source: string; at: string; ageDays: number } | null;
  totalUsd: number | null;
  /** Rates an admin entered with a source and a date. */
  verified: Array<{ key: string; name: string; rate: number; source: string; checkedAt: string; stale: boolean }>;
  /** Rates carried over from the demo; not checked against the market. */
  sample: Array<{ key: string; name: string; rate: number }>;
  verifiedAmount: number;
  sampleAmount: number;
}
export interface TakeoffResult {
  params: TakeoffParams; rows: TakeoffRow[];
  /** Absent on estimates made before labour was separated: their labour is priced in `rows`. */
  labor?: LaborItem[];
  /** Shown beside the amounts; present exactly when `labor` is. */
  laborNote?: string;
  total: number; byGroup: Record<string, number>; areaSqm: number; powerDays: number; pricing: PriceBasis;
}
export interface TakeoffPricing { usd: { toman: number; source: string; at: string } | null; rates: Record<string, { rate: number; source: string; checkedAt: string }>; maxAgeDays: number }

export const round2 = (x: number): number => Math.round(x * 100) / 100;

export const LABOR_NOTE = 'دستمزد ساخت و نصب جداگانه محاسبه و اعلام می‌شود';

const MATERIALS: Record<string, [unit: string, rate: number]> = {
  floor: ['m2', 1480000], parquet: ['m2', 2180000], mdf16: ['m2', 1680000], mdf8: ['m2', 1130000], mdf3: ['m2', 650000],
  gold: ['m', 1180000], metal: ['m', 925000], wood: ['m2', 2260000], ply: ['m2', 2900000], solid: ['m2', 5600000],
  plexi: ['m2', 1920000], glass: ['m2', 2600000], led: ['m', 430000], lock: ['set', 6100000], screen: ['set', 16700000],
  tasting: ['pcs', 12500000], transport: ['trip', 5900000], power: ['day', 4050000],
};

const GEAR: Array<[key: string, rate: number, on: boolean, name: string]> = [
  ['tv', 6200000, true, 'تلویزیون'], ['tablet', 3500000, true, 'تبلت و پایه'], ['sound', 4400000, false, 'صدا'],
  ['fridge', 5000000, false, 'یخچال'], ['seating', 4800000, true, 'میز و صندلی آماده'], ['counter', 2800000, true, 'استند آمادهٔ محصول'],
  ['avatar', 37500000, true, 'آواتار تعاملی'], ['holo', 42000000, false, 'هولوگرام'], ['interactive', 54000000, true, 'فضای تعاملی'],
  ['wall', 78000000, true, 'ویدیووال بزرگ'], ['projection', 43000000, false, 'پروجکشن'], ['ar', 23500000, false, 'واقعیت افزوده'],
  ['kinetic', 68000000, false, 'سازهٔ جنبشی'], ['transparent', 46000000, false, 'نمایشگر شفاف'],
];

const NAMES: Record<string, string> = {
  'C01:floor': 'سکو', 'C02:mdf8': 'سردر', 'C03:gold': 'ستون‌ها', 'C04:gold': 'قاب ورودی الف', 'C05:gold': 'قاب ورودی ب',
  'C06:wood': 'پیشخوان پذیرایی · نما', 'C06:ply': 'پیشخوان پذیرایی · صفحه', 'C06:mdf16': 'پیشخوان پذیرایی · بدنه و تیغه‌ها',
  'C06:led': 'پیشخوان پذیرایی · نور خطی', 'C07:mdf8': 'پنل', 'C08:mdf16': 'دیوار محصول · قفسه', 'C08:led': 'دیوار محصول · نور قفسه‌ها',
  'C09:plexi': 'ویترین', 'C10:mdf16': 'اتاق جلسه', 'C11:mdf16': 'انبار قفل‌دار · بدنه', 'C11:lock': 'انبار قفل‌دار · یراق',
  'C12:mdf8': 'دیوارهای ضلع بسته', 'S01:screen': 'زیرساخت ایستگاه ثبت', 'S02:tasting': 'ایستگاه مستقل تجربهٔ محصول',
  'L01:fabrication': 'پردازش و مونتاژ', 'L02:install': 'اجرای محل', 'L03:transport': 'حمل', 'L04:power': 'برق و نور',
  'L05:hostExtra': 'میزبان اضافه',
};
const RATE_NAMES: Record<string, string> = {
  floor: 'کف‌سازی و سکو', parquet: 'پارکت', mdf16: 'MDF شانزده میلی‌متر', mdf8: 'MDF هشت میلی‌متر', mdf3: 'MDF سه میلی‌متر', gold: 'پروفیل و قاب طلایی', metal: 'پروفیل فلزی',
  wood: 'نمای چوب', ply: 'تختهٔ چندلا', solid: 'چوب توپر', plexi: 'پلکسی', glass: 'شیشه', led: 'نور خطی LED', lock: 'یراق و قفل', screen: 'زیرساخت ایستگاه ثبت',
  tasting: 'ایستگاه تجربهٔ محصول', transport: 'حمل', power: 'برق و نور',
};
const UNITS: Record<string, string> = { m2: 'مترمربع', m: 'متر طول', set: 'بسته', day: 'نفرروز', trip: 'سرویس', unit: 'واحد', pct: 'درصد', pcs: 'عدد', person: 'نفر' };
const groupOf = (id: string): string => (id.startsWith('L') ? 'اجرا و لجستیک' : id.startsWith('K') ? 'اقلام و محتوا' : id.startsWith('R') ? 'ذخیرهٔ برآورد' : 'پوسته و تجهیزات');

export const DEFAULT_PARAMS: TakeoffParams = {
  width: 12, depth: 10, height: 3, objective: 'export', facades: 2, scenario: 'original',
  roof: true, wall: true, sampling: true, registration: true, vip_count: null,
  taste_stations: 3, extra_hosts: 0, kit_cost: 0, waste_pct: 10, reserve_pct: 7, gear: null,
};

/** Clamps anything (a model's proposal, a form) into a valid parameter set and reports what it changed. */
export function normalizeParams(input: unknown): { params: TakeoffParams; notes: string[] } {
  const raw = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const notes: string[] = [];
  const num = (key: keyof TakeoffParams, min: number, max: number, integer = false): number => {
    const fallback = DEFAULT_PARAMS[key] as number;
    const value = raw[key];
    if (value === undefined || value === null) return fallback;
    let n = Number(value);
    if (!Number.isFinite(n)) { notes.push(`${key}: مقدار نامعتبر بود و پیش‌فرض ${fallback} گذاشته شد`); return fallback; }
    if (integer) n = Math.round(n);
    const clamped = Math.min(max, Math.max(min, n));
    if (clamped !== n) notes.push(`${key}: مقدار ${n} به بازهٔ مجاز ${min} تا ${max} برده شد`);
    return clamped;
  };
  const bool = (key: keyof TakeoffParams): boolean => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : (DEFAULT_PARAMS[key] as boolean));
  const pick = <T extends string>(key: keyof TakeoffParams, allowed: readonly T[]): T => {
    const value = raw[key];
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    if (value !== undefined && value !== null) notes.push(`${key}: مقدار «${String(value)}» مجاز نبود و پیش‌فرض گذاشته شد`);
    return DEFAULT_PARAMS[key] as T;
  };
  const params: TakeoffParams = {
    width: num('width', 3, 60), depth: num('depth', 3, 60), height: num('height', 2.4, 8),
    objective: pick('objective', ['export', 'consumer'] as const),
    facades: num('facades', 1, 4, true) as 1 | 2 | 3 | 4,
    scenario: pick('scenario', ['original', 'story', 'forum'] as const),
    roof: bool('roof'), wall: bool('wall'), sampling: bool('sampling'), registration: bool('registration'),
    vip_count: raw.vip_count === undefined || raw.vip_count === null ? null : Math.max(0, Math.round(Number(raw.vip_count)) || 0),
    taste_stations: num('taste_stations', 0, 6, true), extra_hosts: num('extra_hosts', 0, 20, true),
    kit_cost: num('kit_cost', 0, 1e11, true), waste_pct: num('waste_pct', 0, 30), reserve_pct: num('reserve_pct', 0, 25),
    gear: Array.isArray(raw.gear) ? raw.gear.filter((g): g is string => typeof g === 'string' && GEAR.some(([key]) => key === g)) : null,
  };
  return { params, notes };
}

/** Every unit rate the estimate can use, with the sample value it falls back to. */
export const RATE_CATALOG: Array<{ key: string; name: string; unit: string; sampleRate: number }> = [
  ...Object.entries(MATERIALS).map(([key, [unit, rate]]) => ({ key, name: RATE_NAMES[key] ?? key, unit: UNITS[unit] ?? unit, sampleRate: rate })),
  ...GEAR.map(([key, rate, , name]) => ({ key, name, unit: UNITS.unit as string, sampleRate: rate })),
];

export function takeoff(p: TakeoffParams, pricing: TakeoffPricing | null = null): TakeoffResult {
  const rateOf = (key: string, sample: number): number => pricing?.rates[key]?.rate ?? sample;
  const { width: w, depth: d, height: h } = p;
  const consumer = p.objective === 'consumer';
  const q = {
    counter: round2(0.7 * w), counterHeight: 1.05, counterDepth: round2(Math.min(0.6, d * 0.19)),
    radius: round2(Math.min(0.6, w * 0.15)), wall: round2((w * 5.5) / 12), wallHeight: round2(Math.min(2.32, h * 0.82)),
    gateA: round2(Math.min(2.5, w * 0.31)), gateB: round2(Math.min(2.5, d * 0.31)), gateHeight: round2(Math.min(2.5, h * 0.86)),
    band: round2(Math.min(0.5, h * 0.2)), caseLength: round2(Math.min(2.2, w * 0.2)), room: round2(Math.min(5.6, d * 0.56)),
    store: round2(Math.min(4, d * 0.4)), columns: 3, panel: 0.6,
  };
  const openLen = [0, w, w + d, w + 2 * d, 2 * (w + d)][p.facades] as number;

  const removed = new Set<string>();
  if (!p.roof) removed.add('C02');
  if (p.facades === 1) removed.add('C05');
  if (consumer || !p.sampling) { removed.add('C06'); removed.add('C07'); }
  if (p.scenario !== 'original') removed.add('C07');
  if (!p.wall) removed.add('C08');
  if (consumer || p.vip_count === 0) removed.add('C10');
  if (p.facades === 4) removed.add('C12');

  const rows: TakeoffRow[] = [];
  const add = (id: string, key: string, base: number): void => {
    if (removed.has(id)) return;
    const [unit, sample] = MATERIALS[key] as [string, number];
    const rate = rateOf(key, sample);
    const net = round2(base);
    const waste = unit === 'm2' || unit === 'm' ? p.waste_pct : 0;
    const qty = round2(net * (1 + waste / 100));
    rows.push({ id, key, name: NAMES[`${id}:${key}`] ?? key, group: groupOf(id), unit: UNITS[unit] ?? unit, net, qty, rate, amount: Math.round(qty * rate) });
  };

  const C = p.scenario === 'story' ? q.counter * 0.66
    : p.scenario === 'forum' ? q.counter * 0.87
    : q.counter - (2 - Math.PI / 2) * Math.min(q.radius, q.counter / 2);

  add('C01', 'floor', w * d);
  add('C02', 'mdf8', openLen * q.band);
  add('C03', 'gold', h * q.columns);
  add('C04', 'gold', 2 * q.gateHeight + q.gateA);
  add('C05', 'gold', 2 * q.gateHeight + q.gateB);
  add('C06', 'wood', C * q.counterHeight);
  add('C06', 'ply', C * q.counterDepth);
  add('C06', 'mdf16', C * (q.counterHeight + q.counterDepth) * 1.25);
  add('C06', 'led', C);
  add('C07', 'mdf8', q.panel * 1.2);
  const split = consumer && p.scenario === 'forum';
  const wl = split ? q.wall * 0.92 : q.wall;
  const wh = split ? q.wallHeight * 0.66 : q.wallHeight;
  add('C08', 'mdf16', wl * wh * 2);
  add('C08', 'mdf16', wl * 0.19 * 6);
  add('C08', 'led', wl * 6);
  add('C09', 'plexi', q.caseLength * 1.3 + 0.4);
  add('C10', 'mdf16', q.room * q.wallHeight * 2);
  add('C11', 'mdf16', Math.max(0.1, q.store * h - 1.8) * 2);
  add('C11', 'lock', 1);
  add('C12', 'mdf8', (2 * (w + d) - openLen) * h);
  if (p.registration) add('S01', 'screen', 1);
  const stations = consumer && p.sampling ? Math.min(6, Math.max(0, Math.round(p.taste_stations))) : 0;
  if (stations) add('S02', 'tasting', stations);

  const m2 = UNITS.m2;
  const areaSqm = round2(rows.filter((r) => r.unit === m2).reduce((s, r) => s + r.net, 0));
  const area = rows.filter((r) => r.unit === m2).reduce((s, r) => s + r.net, 0);
  const ledLen = rows.filter((r) => r.key === 'led').reduce((s, r) => s + r.net, 0);
  const powerDays = Math.ceil((ledLen + w + d) / 15);
  const labor: LaborItem[] = [];
  const measure = (id: string, key: string, unit: string, qty: number): void => { labor.push({ id, key, name: NAMES[`${id}:${key}`] ?? key, unit: UNITS[unit] ?? unit, qty }); };
  measure('L01', 'fabrication', 'day', Math.ceil(area / 8));
  measure('L02', 'install', 'day', Math.ceil((w * d) / 6));
  add('L03', 'transport', 2 * Math.ceil((w * d) / 60));
  add('L04', 'power', powerDays);
  if (p.extra_hosts) measure('L05', 'hostExtra', 'person', p.extra_hosts);

  GEAR.forEach(([key, sample, on, name], i) => {
    const rate = rateOf(key, sample);
    if (!(p.gear ? p.gear.includes(key) : on)) return;
    const id = i < 6 ? `EQ${String(i + 1).padStart(2, '0')}` : `NM${String(i - 5).padStart(2, '0')}`;
    rows.push({ id, key, name, group: groupOf(id), unit: UNITS.unit as string, net: 1, qty: 1, rate, amount: rate });
  });
  rows.push({ id: 'K01', key: 'kit', name: 'بستهٔ نمایشگاه', group: groupOf('K01'), unit: UNITS.set as string, net: 1, qty: 1, rate: p.kit_cost, amount: p.kit_cost });
  const base = rows.reduce((s, r) => s + r.amount, 0);
  rows.push({ id: 'R01', key: 'reserve', name: 'ذخیرهٔ تغییرات', group: groupOf('R01'), unit: UNITS.pct as string, net: p.reserve_pct, qty: p.reserve_pct, rate: base / 100, amount: Math.round((base * p.reserve_pct) / 100) });

  const byGroup: Record<string, number> = {};
  for (const row of rows) byGroup[row.group] = (byGroup[row.group] ?? 0) + row.amount;
  const total = rows.reduce((s, r) => s + r.amount, 0);
  // Which money in this estimate rests on a checked rate, and which on a sample one.
  const now = Date.now();
  const age = (iso: string): number => Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  const basis: PriceBasis = { pricedAt: new Date(now).toISOString(), usd: null, totalUsd: null, verified: [], sample: [], verifiedAmount: 0, sampleAmount: 0 };
  for (const entry of RATE_CATALOG) {
    const used = rows.filter((r) => r.key === entry.key && r.id !== 'K01' && r.id !== 'R01');
    if (used.length === 0) continue;
    const amount = used.reduce((s, r) => s + r.amount, 0);
    const checked = pricing?.rates[entry.key];
    if (checked) { basis.verified.push({ key: entry.key, name: entry.name, rate: checked.rate, source: checked.source, checkedAt: checked.checkedAt, stale: age(checked.checkedAt) > (pricing?.maxAgeDays ?? 30) }); basis.verifiedAmount += amount; }
    else { basis.sample.push({ key: entry.key, name: entry.name, rate: entry.sampleRate }); basis.sampleAmount += amount; }
  }
  if (pricing?.usd) {
    basis.usd = { ...pricing.usd, ageDays: age(pricing.usd.at) };
    basis.totalUsd = Math.round(total / pricing.usd.toman);
  }
  return { params: p, rows, labor, laborNote: LABOR_NOTE, total, byGroup, areaSqm, powerDays, pricing: basis };
}
