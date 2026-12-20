import type { Role } from '../common/roles.ts';
import { CATALOGUE, catalogueText } from './touchpoints.ts';

/**
 * The approved process: 11 phases (0-10) and 7 human gates.
 * `kind` says who produces the output: code alone, or a model whose output
 * code then validates. `requires` lists what the output must contain.
 */
export interface PhaseDef {
  key: string;
  index: number;
  title: string;
  kind: 'code' | 'ai';
  /** General skill that drives an AI phase. */
  skill: string | null;
  /** Phases that must be finished (and approved, when they have a gate) first. */
  deps: string[];
  gate: number | null;
  /** Top-level keys the model output must have. `array` must be non-empty; `list` may be empty. */
  requires: Record<string, 'string' | 'array' | 'list' | 'object'>;
  summary: string;
}

export const PHASES: PhaseDef[] = [
  { key: 'intake', index: 0, title: 'ثبت و پوشش دانش برند', kind: 'code', skill: null, deps: [], gate: null, requires: {}, summary: 'گزارش آنچه از برند در دست است' },
  { key: 'brief', index: 1, title: 'بریف و مجهولات', kind: 'ai', skill: 'brief-research', deps: ['intake'], gate: null, requires: { summary: 'string', unknowns: 'array', assumptions: 'array' }, summary: 'تبدیل بریف به مسئلهٔ طراحی' },
  { key: 'experience', index: 2, title: 'استراتژی تجربه', kind: 'ai', skill: 'experience-director', deps: ['brief'], gate: 1, requires: { audiences: 'array', journey: 'array' }, summary: 'سفر مخاطب و نقاط تماس فیزیکی، دیجیتال و فیجیتال' },
  { key: 'ideas', index: 3, title: 'ایده‌ها و نقد', kind: 'ai', skill: 'design-council', deps: ['experience'], gate: 2, requires: { ideas: 'array', critique: 'array', recommended: 'string' }, summary: 'سه ایده و نقد مستقل' },
  { key: 'items', index: 4, title: 'برنامهٔ اقلام و نقاط تماس', kind: 'ai', skill: 'touchpoint-planner', deps: ['ideas'], gate: null, requires: { items: 'array', summary: 'string' }, summary: 'کدام‌یک از ۶۸ قلم مرجع غرفه لازم است، مالک هر کدام کیست و چه فضایی می‌خواهد' },
  { key: 'space', index: 5, title: 'فضا، متره و برآورد', kind: 'ai', skill: 'spatial-designer', deps: ['items'], gate: 3, requires: { params: 'object', zones: 'array', rationale: 'string' }, summary: 'چیدمان ساخت‌یافته؛ متره و برآورد با کد' },
  { key: 'identity', index: 6, title: 'ظاهر و اتودها', kind: 'ai', skill: 'identity-spatial', deps: ['space'], gate: 4, requires: { etudes: 'array', rules_checked: 'array' }, summary: 'سه اتود ظاهری مطابق هویت برند' },
  { key: 'detail', index: 7, title: 'جزئیات تجربه و محتوا', kind: 'ai', skill: 'interaction-content', deps: ['identity'], gate: 5, requires: { content: 'array', host_scenario: 'array' }, summary: 'محتوای نقاط تماس و سناریوی میزبان' },
  { key: 'docs', index: 8, title: 'مدارک و بازبینی مستقل', kind: 'ai', skill: 'qa-reviewer', deps: ['detail'], gate: 6, requires: { rubric: 'array', blockers: 'list', verdict: 'string' }, summary: 'بازبینی با rubric، متره و برنامهٔ ساخت' },
  { key: 'build', index: 9, title: 'ساخت و نصب', kind: 'code', skill: null, deps: ['docs'], gate: 7, requires: {}, summary: 'چک‌لیست ساخت، نصب و آزمون تعامل‌ها' },
  { key: 'measure', index: 10, title: 'سنجش و آموخته‌ها', kind: 'ai', skill: 'learning-analyst', deps: ['build'], gate: null, requires: { learnings: 'array' }, summary: 'جمع‌بندی برای دانش برند' },
];

export const PHASE_BY_KEY: Record<string, PhaseDef> = Object.fromEntries(PHASES.map((p) => [p.key, p]));

export const RUN_ROLES: readonly Role[] = ['admin', 'brand_admin', 'designer'];
export const DECIDE_ROLES: readonly Role[] = ['admin', 'brand_admin', 'client'];

/** JSON shape shown to the model for each AI phase. Kept next to `requires` so they cannot drift far. */
export const OUTPUT_SHAPES: Record<string, string> = {
  items: `{"items":[{"id":"TP-01-01","decision":"include|exclude|hold","reason":"یک جمله","quantity":"مثلاً ۵۰۰ عدد","brand_refs":["K1"],"visual_en":"..."}],"summary":"..."}\nبرای هر یک از ${CATALOGUE.items.length} قلم فهرست مرجع دقیقاً یک آیتم با همان id برگردان (این آرایه استثنای سقف ۸ آیتم است). include یعنی لازم است؛ exclude یعنی برای این پروژه لازم نیست؛ hold یعنی دادهٔ لازم برای تصمیم نیست. reason حداکثر یک جملهٔ کوتاه. quantity فقط برای include. brand_refs فقط شناسهٔ سندهایی که واقعاً شاهد این قلم‌اند. visual_en فقط برای اقلامی که مالکشان identity است و include شده‌اند: توصیف کوتاه انگلیسیِ خودِ شیء (جنس، شکل، رنگ برند) برای ساخت تصویر، بدون متن و لوگو.\n\n${catalogueText()}`,
  brief: `{"summary":"...","unknowns":[{"question":"...","why":"...","assumption":"..."}],"assumptions":["..."],"brand_refs":["K1"]}`,
  experience: `{"audiences":[{"name":"...","need":"..."}],"journey":[{"stage":"pre|during|post","step":"...","touchpoints":[{"name":"...","layer":"physical|digital|phygital","purpose":"...","fallback":"..."}]}],"brand_refs":["K1"]}`,
  ideas: `{"ideas":[{"title":"...","concept":"...","experience":"...","risks":"...","brand_refs":["K1"]}],"critique":[{"idea":"...","strengths":"...","weaknesses":"...","score":7}],"recommended":"..."}`,
  space: `{"params":{"width":12,"depth":10,"height":3,"objective":"export|consumer","facades":2,"scenario":"original|story|forum","roof":true,"wall":true,"sampling":true,"registration":true,"vip_count":null,"taste_stations":3,"extra_hosts":0},"zones":[{"name":"...","area_sqm":12,"purpose":"...","x":0,"y":0,"w":4,"d":3,"enclosed":false}],"rationale":"..."}\nمختصات هر زون به متر است: مبدأ گوشهٔ عقب-چپ غرفه، x در امتداد طول، y از دیوار پشت به سمت راهروی جلو. زون‌ها باید داخل ابعاد بریف باشند، روی هم نیفتند و مسیر حرکت خالی بماند. enclosed فقط برای اتاق بسته true است.`,
  identity: `{"etudes":[{"title":"...","mood":"...","materials":"...","colors":"...","lighting":"...","image_prompt":"..."}],"rules_checked":[{"rule":"...","status":"respected|at_risk","note":"...","brand_refs":["K1"]}]}`,
  detail: `{"content":[{"touchpoint":"...","copy":"..."}],"host_scenario":[{"moment":"...","action":"...","line":"..."}],"equipment_notes":"..."}`,
  docs: `{"rubric":[{"criterion":"...","score":4,"finding":"..."}],"blockers":["..."],"verdict":"..."}`,
  measure: `{"learnings":[{"insight":"...","evidence":"...","proposed_brand_row":"..."}]}`,
};

/** Checks a model output against `requires`. Returns the problems found. */
export function validateOutput(phase: PhaseDef, data: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [key, type] of Object.entries(phase.requires)) {
    const value = data[key];
    const ok = type === 'array' ? Array.isArray(value) && value.length > 0
      : type === 'list' ? Array.isArray(value)
      : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
      : typeof value === 'string' && value.trim() !== '';
    if (!ok) problems.push(type === 'list' ? `"${key}" must be an array` : `"${key}" must be a non-empty ${type}`);
  }
  if (phase.key === 'ideas' && Array.isArray(data.ideas) && data.ideas.length !== 3) problems.push('"ideas" must contain exactly 3 ideas');
  if (phase.key === 'identity' && Array.isArray(data.etudes) && data.etudes.length !== 3) problems.push('"etudes" must contain exactly 3 etudes');
  return problems;
}

/** Coverage of three times x three layers in an experience output. */
export function experienceCoverage(data: Record<string, unknown>): { stages: string[]; layers: string[]; missing: string[] } {
  const stages = new Set<string>();
  const layers = new Set<string>();
  for (const step of Array.isArray(data.journey) ? data.journey : []) {
    const s = step as { stage?: unknown; touchpoints?: unknown };
    if (typeof s.stage === 'string') stages.add(s.stage);
    for (const tp of Array.isArray(s.touchpoints) ? s.touchpoints : []) {
      const layer = (tp as { layer?: unknown }).layer;
      if (typeof layer === 'string') layers.add(layer);
    }
  }
  const missing = [
    ...['pre', 'during', 'post'].filter((s) => !stages.has(s)).map((s) => `زمان ${s}`),
    ...['physical', 'digital', 'phygital'].filter((l) => !layers.has(l)).map((l) => `لایهٔ ${l}`),
  ];
  return { stages: [...stages], layers: [...layers], missing };
}

/** Collects every `brand_refs` id anywhere in an output. */
export function collectBrandRefs(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => collectBrandRefs(item, found));
  else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'brand_refs' && Array.isArray(inner)) inner.forEach((ref) => typeof ref === 'string' && found.add(ref));
      else collectBrandRefs(inner, found);
    }
  }
  return found;
}
