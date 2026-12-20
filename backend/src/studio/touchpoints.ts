/**
 * The booth items programme (touchpoint_program).
 *
 * The catalogue is the studio's own brand-independent list of what an
 * exhibition booth needs: 68 items in nine families, each with a level (base,
 * conditional, brand), the studio that owns it and what it needs from the
 * space. A model decides, per item, whether this project includes it; this
 * file holds the catalogue and checks every decision against its rules.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export interface CatalogueItem { id: string; family: string; item: string; name_fa: string; function_fa: string; stage: string; level: 'base' | 'conditional' | 'brand'; condition_fa: string | null; owner: string[]; space_need: Record<'floor' | 'surface' | 'storage' | 'power' | 'data' | 'water', boolean> }
interface Catalogue { version: string; limits: string[]; sources: Array<{ id: string; title: string; url?: string }>; stages: Array<{ id: string; name_fa: string; visitor_question_fa: string }>; families: Array<{ n: number; id: string; title_fa: string }>; items: CatalogueItem[]; four_tests: Array<{ id: string; name_fa: string; question_fa: string }> }

export const CATALOGUE = JSON.parse(readFileSync(resolve(HERE, 'booth-touchpoints.json'), 'utf8')) as Catalogue;
export const TOUCHPOINT_GUIDE = readFileSync(resolve(HERE, 'booth-touchpoints-guide.md'), 'utf8');
const BY_ID = new Map(CATALOGUE.items.map((item) => [item.id, item]));
const FAMILY = new Map(CATALOGUE.families.map((f) => [f.id, f.title_fa]));
const STAGE = new Map(CATALOGUE.stages.map((s) => [s.id, s.name_fa]));
const LEVEL = { base: 'پایه', conditional: 'شرطی', brand: 'برندی' } as const;
const NEEDS = ['floor', 'surface', 'storage', 'power', 'data', 'water'] as const;

/** The catalogue as the model reads it: one line per item, with everything a decision depends on. */
export function catalogueText(): string {
  const lines = CATALOGUE.families.map((family) => `### ${family.n}. ${family.title_fa}\n` + CATALOGUE.items.filter((i) => i.family === family.id).map((i) =>
    `- ${i.id} | ${LEVEL[i.level]} | مرحله: ${STAGE.get(i.stage) ?? i.stage} | مالک: ${i.owner.join('، ')} | ${i.name_fa} — ${i.function_fa}${i.condition_fa ? ` | شرط: ${i.condition_fa}` : ''}${NEEDS.some((n) => i.space_need[n]) ? ` | نیاز فضا: ${NEEDS.filter((n) => i.space_need[n]).join(',')}` : ''}`).join('\n'));
  return `## فهرست مرجع اقلام غرفه (نسخهٔ ${CATALOGUE.version}، ${CATALOGUE.items.length} قلم)\n${lines.join('\n\n')}\n\n## چهار پرسش\n${CATALOGUE.four_tests.map((t) => `- ${t.name_fa}: ${t.question_fa}`).join('\n')}\n\nقاعدهٔ سطح‌ها: قلم «پایه» با پرسش سفر و توان وارد می‌شود. قلم «شرطی» فقط وقتی شرط نوشته‌شده برقرار است. قلم «برندی» فقط با شاهد مستند از دانش همین برند (brand_refs) وارد می‌شود.`;
}

export interface ProgrammeItem extends CatalogueItem { family_fa: string; stage_fa: string; level_fa: string; decision: 'include' | 'exclude' | 'hold'; reason: string; quantity: string; brand_refs: string[]; visual_en: string; image: null | { file: string; mediaType: string; model: string; createdAt: string } }

/**
 * Turns the model's decisions into the programme. Every catalogue item ends up
 * with a decision; the level rules are enforced here, not left to the model.
 */
export function finishProgramme(generated: Record<string, unknown>, knownRefs: Set<string>): { data: Record<string, unknown>; warnings: string[] } {
  const warnings: string[] = [];
  const answers = new Map<string, Record<string, unknown>>();
  const unknown: string[] = [];
  for (const raw of Array.isArray(generated.items) ? generated.items : []) {
    const answer = (raw ?? {}) as Record<string, unknown>;
    const id = String(answer.id ?? '').trim();
    if (BY_ID.has(id)) answers.set(id, answer); else if (id) unknown.push(id);
  }
  if (unknown.length) warnings.push(`مدل ${unknown.length} شناسهٔ خارج از فهرست مرجع داد که کنار گذاشته شد: ${unknown.slice(0, 8).join('، ')}`);

  const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const undecided: string[] = [];
  const downgraded: string[] = [];
  const programme: ProgrammeItem[] = CATALOGUE.items.map((item) => {
    const answer = answers.get(item.id);
    let decision: ProgrammeItem['decision'] = answer?.decision === 'include' || answer?.decision === 'exclude' || answer?.decision === 'hold' ? answer.decision : 'hold';
    let reason = text(answer?.reason, 400);
    const refs = (Array.isArray(answer?.brand_refs) ? answer.brand_refs : []).map((r) => String(r).trim()).filter((r) => knownRefs.has(r));
    if (!answer) { undecided.push(item.id); reason = 'مدل دربارهٔ این قلم تصمیمی نداد؛ باید انسان تعیین کند.'; }
    // A brand-level item enters only on documented evidence from this brand's knowledge.
    if (decision === 'include' && item.level === 'brand' && refs.length === 0) { decision = 'hold'; downgraded.push(item.id); reason = `${reason} (بدون شاهد از دانش برند؛ در انتظار ماند.)`.trim(); }
    return { ...item, family_fa: FAMILY.get(item.family) ?? item.family, stage_fa: STAGE.get(item.stage) ?? item.stage, level_fa: LEVEL[item.level], decision, reason, quantity: text(answer?.quantity, 80), brand_refs: refs, visual_en: text(answer?.visual_en, 300), image: null };
  });
  if (undecided.length) warnings.push(`${undecided.length} قلم بدون تصمیم ماند و «در انتظار» ثبت شد: ${undecided.slice(0, 10).join('، ')}${undecided.length > 10 ? ' …' : ''}`);
  if (downgraded.length) warnings.push(`${downgraded.length} قلم برندی بدون شاهد از دانش برند پیشنهاد شده بود و «در انتظار» ماند: ${downgraded.join('، ')}`);
  const baseOut = programme.filter((i) => i.level === 'base' && i.decision === 'exclude');
  if (baseOut.length) warnings.push(`${baseOut.length} قلم پایه حذف شده است؛ دلیل هر کدام را بررسی کنید: ${baseOut.map((i) => i.id).join('، ')}`);

  const included = programme.filter((i) => i.decision === 'include');
  const count = (list: ProgrammeItem[]): Record<string, number> => ({ include: list.filter((i) => i.decision === 'include').length, exclude: list.filter((i) => i.decision === 'exclude').length, hold: list.filter((i) => i.decision === 'hold').length });
  const byOwner: Record<string, number> = {};
  for (const item of included) for (const owner of item.owner) byOwner[owner] = (byOwner[owner] ?? 0) + 1;
  return {
    warnings,
    data: {
      summary: text(generated.summary, 600),
      counts: { total: programme.length, ...count(programme) },
      byLevel: Object.fromEntries((['base', 'conditional', 'brand'] as const).map((level) => [level, count(programme.filter((i) => i.level === level))])),
      byOwner,
      // What the layout phase must make room for.
      spaceNeeds: Object.fromEntries(NEEDS.map((need) => [need, included.filter((i) => i.space_need[need]).map((i) => i.name_fa)])),
      identityItems: included.filter((i) => i.owner.includes('identity')).map((i) => i.name_fa),
      catalogue: { version: CATALOGUE.version, limits: CATALOGUE.limits, sources: CATALOGUE.sources.map((s) => s.title) },
      programme,
    },
  };
}
