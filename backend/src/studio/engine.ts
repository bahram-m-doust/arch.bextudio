import { blockersOf, openCount } from './blockers.ts';
import type { BlockerView } from './blockers.ts';
import { buildModel } from './model3d.ts';
import type { PricingService } from './pricing.ts';
import { finishProgramme } from './touchpoints.ts';
import type { ProgrammeItem } from './touchpoints.ts';
import type { BoothModel, ZoneInput } from './model3d.ts';
import { contextOf, geometry, parseScene, sceneBrief, SCENE_SYSTEM, validateScene } from './scene.ts';
import type { Scene, SceneGeometry } from './scene.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Blocker, Brand, Db, KnowledgeDoc, PhaseOutput, Project } from '../common/db.ts';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../common/errors.ts';
import type { AuthUser } from '../common/roles.ts';
import type { ImageClient, LlmClient } from './llm.ts';
import { collectBrandRefs, experienceCoverage, OUTPUT_SHAPES, PHASE_BY_KEY, PHASES, validateOutput, type PhaseDef } from './phases.ts';
import { briefCompleteness, briefFormToText, normalizeBriefForm, takeoffFromBrief } from './brief-form.ts';
import { normalizeParams, takeoff, type TakeoffResult } from './takeoff.ts';

export type PhaseStatus = 'locked' | 'ready' | 'stale' | 'done' | 'approved' | 'rejected';

export interface PhaseState {
  key: string; index: number; title: string; kind: 'code' | 'ai'; gate: number | null; summary: string; skill: string | null;
  status: PhaseStatus;
  /** Why a locked phase cannot run yet. */
  blockedBy: string[];
  output: PhaseOutput | null;
}

/** "What if this output had that status?", for showing the effect of a decision before it is made. */
interface Assumed { id: string; status: PhaseOutput['status'] }

export interface DecisionImpact {
  /** The decision this describes: rejecting, or for a rejected output approving it again. */
  approve: boolean;
  /** Outputs that are valid now and would become stale. */
  stale: Array<{ key: string; title: string }>;
}

/** The brief every skill reads: the structured form, then any free text. */
export function fullBrief(project: Project): string {
  const form = briefFormToText(normalizeBriefForm(project.briefForm));
  return [form, project.brief.trim() ? `#### توضیحات تکمیلی\n${project.brief.trim()}` : ''].filter(Boolean).join('\n\n');
}

/**
 * Earlier outputs as later phases need them: without computed tables, images
 * and bookkeeping, and with very long strings shortened. This is working
 * context, not brand knowledge, so trimming it is allowed.
 */
export function compactOutput(value: unknown, cap = 500): unknown {
  if (typeof value === 'string') return value.length > cap ? `${value.slice(0, cap)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => compactOutput(item, cap));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'image' || key === 'coverage' || key === 'checklist' || key === 'documents' || key === 'model' || key === 'scene' || key === 'sceneJob' || key === 'programme' || key === 'catalogue') continue;
      if (key === 'takeoff' && inner && typeof inner === 'object') {
        const t = inner as { total?: number; areaSqm?: number; laborNote?: string };
        out.takeoff = { total: t.total, areaSqm: t.areaSqm, ...(t.laborNote ? { laborNote: t.laborNote } : {}) };
        continue;
      }
      out[key] = compactOutput(inner, cap);
    }
    return out;
  }
  return value;
}

/** Which earlier phases each phase builds on. */
const RELEVANT: Record<string, string[]> = {
  experience: ['brief'], ideas: ['brief', 'experience'], items: ['brief', 'experience', 'ideas'], space: ['experience', 'ideas', 'items'], identity: ['ideas', 'items', 'space'],
  detail: ['experience', 'ideas', 'items', 'space', 'identity'], docs: ['brief', 'experience', 'ideas', 'items', 'space', 'identity', 'detail'], measure: ['experience', 'docs'],
};

const OUTPUT_RULES = [
  'فقط یک شیء JSON با همین کلیدها برگردان، بدون هیچ متن دیگری.',
  'هر مقدار متنی کوتاه و خوانا باشد: حداکثر دو جمله و ۲۵۰ نویسه. اگر مطلب بیشتری هست، آن را به آیتم‌های جدا در آرایه بشکن، نه یک پاراگراف بلند.',
  'شناسهٔ سندها (مثل K1) را داخل متن ننویس؛ فقط در فیلد brand_refs بیاور.',
  'هر آرایه حداکثر ۸ آیتم داشته باشد، مگر جایی که تعداد دقیق خواسته شده است.',
  'به زبان فارسی روان بنویس، نه تلگرافی و نه فهرست‌وار داخل یک جمله.',
].join('\n- ');

export interface SceneJob { status: 'running' | 'done' | 'failed'; startedAt: string; finishedAt: string | null; model: string; attempts: number; errors: string[]; etude: string | null; startedBy: string; parts: number }
interface SpaceData { model: BoothModel; scene?: Scene | null; sceneJob?: SceneJob; rationale?: unknown; zones?: unknown }

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/**
 * Runs the process. It is an incremental build: every output remembers the
 * hash of what it was made from, so a change upstream (brief, brand knowledge,
 * a skill, an earlier phase) marks everything downstream as stale instead of
 * leaving an outdated result looking valid.
 */
export class Engine {
  db: Db;
  llm: LlmClient;
  maxContextChars: number;
  images: ImageClient | null;
  imageDir: string | null;

  /** Source of the dollar rate and the checked unit rates; without it estimates use sample rates only. */
  pricing: PricingService | null = null;

  /** Model used for the detailed 3D scene; the main model unless OPENROUTER_3D_MODEL names another. */
  designer: LlmClient | null = null;

  constructor(db: Db, llm: LlmClient, maxContextChars: number, images: ImageClient | null = null, imageDir: string | null = null) {
    this.db = db;
    this.llm = llm;
    this.maxContextChars = maxContextChars;
    this.images = images;
    this.imageDir = imageDir;
  }

  knowledge(brandId: string): KnowledgeDoc[] {
    return this.db.data.knowledge.filter((doc) => doc.brandId === brandId).sort((a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1)));
  }

  private output(projectId: string, phase: string): PhaseOutput | null {
    return this.db.data.outputs.find((o) => o.projectId === projectId && o.phase === phase) ?? null;
  }

  private brand(project: Project): Brand {
    const brand = this.db.data.brands.find((b) => b.id === project.brandId);
    if (!brand) throw notFound('Brand');
    return brand;
  }

  /** Hash of everything a phase's output depends on. */
  inputHash(project: Project, phase: PhaseDef, assumed?: Assumed): string {
    const brand = this.brand(project);
    const skill = phase.skill ? this.db.data.skills.find((s) => s.id === phase.skill) : null;
    return sha({
      phase: phase.key,
      brief: fullBrief(project),
      answers: phase.index >= 2 ? project.answers : '',
      metrics: phase.key === 'measure' ? project.metrics : '',
      knowledge: this.knowledge(project.brandId).map((d) => [d.ref, d.title, d.content]),
      brandInstructions: brand.instructions,
      skill: skill ? [skill.version, skill.instructions, skill.enabled] : null,
      deps: phase.deps.map((dep) => {
        const out = this.output(project.id, dep);
        return out ? [out.id, out.id === assumed?.id ? assumed.status : out.status] : null;
      }),
    });
  }

  states(project: Project, assumed?: Assumed): PhaseState[] {
    const states: PhaseState[] = [];
    const satisfied = new Map<string, boolean>();
    for (const phase of PHASES) {
      const output = this.output(project.id, phase.key);
      const blockedBy = phase.deps.filter((dep) => !satisfied.get(dep)).map((dep) => PHASE_BY_KEY[dep]?.title ?? dep);
      let status: PhaseStatus;
      if (blockedBy.length) status = output ? 'stale' : 'locked';
      else if (!output) status = 'ready';
      else if (output.inputHash !== this.inputHash(project, phase, assumed)) status = 'stale';
      else status = output.id === assumed?.id ? assumed.status : output.status;
      // A gated phase unlocks the next one only once approved; an ungated one as soon as it is done.
      satisfied.set(phase.key, phase.gate === null ? status === 'done' || status === 'approved' : status === 'approved');
      states.push({ key: phase.key, index: phase.index, title: phase.title, kind: phase.kind, gate: phase.gate, summary: phase.summary, skill: phase.skill, status, blockedBy, output });
    }
    return states;
  }

  private buildPrompt(project: Project, phase: PhaseDef, brand: Brand, docs: KnowledgeDoc[]): { system: string; user: string } {
    const skill = this.db.data.skills.find((s) => s.id === phase.skill);
    if (!skill || !skill.enabled) throw conflict('SKILL_DISABLED', `The skill for "${phase.title}" is disabled or missing. Enable it in the admin panel.`);

    const parts: string[] = [`# برند: ${brand.name}`];
    if (brand.instructions.trim()) parts.push(`## دستورالعمل اختصاصی برند\n${brand.instructions.trim()}`);
    // The whole brand knowledge is sent, every time: a skill that needs brand data reads all of it.
    parts.push(`## دانش برند (کامل، ${docs.length} سند)\n` + docs.map((d) => `### [${d.ref}] ${d.title}\nنوع: ${d.kind} · منبع: ${d.source || 'نامشخص'}\n\n${d.content}`).join('\n\n---\n\n'));
    parts.push(`## پروژه: ${project.name}\n### بریف\n${fullBrief(project) || '(خالی)'}`);
    if (project.answers.trim() && phase.index >= 2) parts.push(`### پاسخ به مجهولات\n${project.answers.trim()}`);
    if (phase.key === 'measure') parts.push(`### سنجه‌ها و مشاهدات ثبت‌شده\n${project.metrics.trim() || '(هیچ سنجه‌ای ثبت نشده است)'}`);

    const tail = `## قالب خروجی\n- ${OUTPUT_RULES}\n- شناسه‌های brand_refs فقط از میان این‌ها باشد: ${docs.map((d) => d.ref).join('، ')}.\n\n${OUTPUT_SHAPES[phase.key] ?? '{}'}`;

    // Earlier outputs: only the phases this one builds on, shortened further if the budget is tight.
    const earlier = (RELEVANT[phase.key] ?? []).map((key) => ({ p: PHASE_BY_KEY[key] as PhaseDef, out: this.output(project.id, key) })).filter((entry) => entry.out);
    if (earlier.length) {
      const used = skill.instructions.length + parts.join('\n\n').length + tail.length + 200;
      let block = '';
      for (const cap of [500, 250, 120]) {
        block = '## خروجی‌های مراحل قبل (خلاصه)\n' + earlier.map(({ p, out }) => `### ${p.title}\n\`\`\`json\n${JSON.stringify(compactOutput(out?.data, cap))}\n\`\`\``).join('\n\n');
        if (used + block.length <= this.maxContextChars) break;
      }
      parts.push(block);
    }
    parts.push(tail);

    const user = parts.join('\n\n');
    const size = skill.instructions.length + user.length;
    if (size > this.maxContextChars) {
      throw new HttpError(413, 'CONTEXT_TOO_LARGE', `Brand knowledge and prompt are ${size} characters, above the limit of ${this.maxContextChars} (LLM_MAX_CONTEXT_CHARS). Nothing was sent, because cutting brand knowledge silently would break the rule that skills read all of it. Remove or shorten knowledge documents, or raise the limit for a model with a larger context.`);
    }
    return { system: skill.instructions, user };
  }

  private spaceTakeoff(project: Project): TakeoffResult | null {
    const data = this.output(project.id, 'space')?.data as { takeoff?: TakeoffResult } | undefined;
    return data?.takeoff ?? null;
  }

  private async runAi(project: Project, phase: PhaseDef, warnings: string[]): Promise<Record<string, unknown>> {
    const brand = this.brand(project);
    const docs = this.knowledge(project.brandId);
    if (docs.length === 0) throw conflict('BRAND_KNOWLEDGE_EMPTY', 'This brand has no knowledge yet. Add brand knowledge before running a phase that needs it.');
    if (!fullBrief(project)) throw conflict('BRIEF_EMPTY', 'Write the project brief first.');

    const prompt = this.buildPrompt(project, phase, brand, docs);
    let data = await this.llm.completeJson({ ...prompt, phase: phase.key, brandName: brand.name });
    let problems = validateOutput(phase, data);
    if (problems.length) {
      // One repair attempt, telling the model exactly what was wrong.
      data = await this.llm.completeJson({ system: prompt.system, user: `${prompt.user}\n\n## اصلاح\nخروجی قبلی این مشکل‌ها را داشت: ${problems.join('; ')}. دوباره فقط JSON کامل و درست را برگردان.`, phase: phase.key, brandName: brand.name });
      problems = validateOutput(phase, data);
      if (problems.length) throw new HttpError(502, 'LLM_INVALID_OUTPUT', `The model output did not match the required shape: ${problems.join('; ')}`);
    }

    // Every brand reference must point at a real knowledge document.
    const valid = new Set(docs.map((d) => d.ref));
    const refs = [...collectBrandRefs(data)];
    const unknown = refs.filter((ref) => !valid.has(ref));
    if (unknown.length) warnings.push(`ارجاع به سند ناموجود دانش برند: ${unknown.join('، ')}`);
    if (refs.length === 0 && phase.key !== 'space' && phase.key !== 'docs' && phase.key !== 'detail' && phase.key !== 'measure') warnings.push('این خروجی به هیچ سند دانش برند ارجاع نداده است');
    return data;
  }

  async run(project: Project, phaseKey: string, user: AuthUser): Promise<PhaseOutput> {
    const phase = PHASE_BY_KEY[phaseKey];
    if (!phase) throw notFound('Phase');
    const state = this.states(project).find((s) => s.key === phaseKey);
    if (!state || state.blockedBy.length) throw conflict('PHASE_LOCKED', `Finish these first: ${state?.blockedBy.join('، ') ?? ''}`);

    const warnings: string[] = [];
    let data: unknown;
    let model = 'code';

    if (phase.key === 'intake') {
      const docs = this.knowledge(project.brandId);
      const brand = this.brand(project);
      const form = normalizeBriefForm(project.briefForm);
      const completeness = briefCompleteness(form);
      if (docs.length === 0) warnings.push('برای این برند هیچ سند دانشی ثبت نشده است؛ مراحل بعدی اجرا نمی‌شوند');
      if (!fullBrief(project)) warnings.push('بریف پروژه خالی است');
      else if (completeness.missingRequired.length) warnings.push(`این موارد ضروری در فرم بریف خالی است: ${completeness.missingRequired.join('، ')}`);
      if (!brand.instructions.trim()) warnings.push('دستورالعمل اختصاصی برند خالی است');
      const totalChars = docs.reduce((sum, d) => sum + d.chars, 0);
      // What a phase really sends is the brand knowledge plus its skill; the largest skill decides whether every phase fits.
      const largestSkill = Math.max(0, ...this.db.data.skills.filter((s) => s.enabled).map((s) => s.instructions.length));
      const promptChars = totalChars + largestSkill + 6000;
      if (promptChars > this.maxContextChars) warnings.push(`دانش برند (${totalChars} نویسه) به‌اضافهٔ بزرگ‌ترین Skill (${largestSkill} نویسه) از سقف ${this.maxContextChars} نویسه بیشتر است؛ مراحل هوش مصنوعی اجرا نمی‌شوند. سقف LLM_MAX_CONTEXT_CHARS را بالا ببرید یا سندی را کوتاه کنید.`);
      data = {
        brand: brand.name,
        knowledge: { documents: docs.length, totalChars, largestSkillChars: largestSkill, promptChars, contextLimit: this.maxContextChars, fits: promptChars <= this.maxContextChars },
        brief: { ...completeness, hasFreeText: project.brief.trim() !== '' },
        ready: docs.length > 0 && fullBrief(project) !== '' && completeness.missingRequired.length === 0 && promptChars <= this.maxContextChars,
        documents: docs.map((d) => ({ ref: d.ref, title: d.title, kind: d.kind, chars: d.chars })),
      };
    } else if (phase.key === 'build') {
      const result = this.spaceTakeoff(project);
      const experience = this.output(project.id, 'experience')?.data as Record<string, unknown> | undefined;
      const touchpoints = (Array.isArray(experience?.journey) ? experience.journey : []).flatMap((step) => {
        const s = step as { touchpoints?: Array<{ name?: string; layer?: string; fallback?: string }> };
        return (s.touchpoints ?? []).map((tp) => ({ name: tp.name ?? '', layer: tp.layer ?? '', fallback: tp.fallback ?? '' }));
      });
      data = {
        // Blockers and conditions are added when the project is read (withLiveBlockers), so the list never shows a closed one.
        checklist: [
          ...[...new Set((result?.rows ?? []).filter((r) => r.id.startsWith('C')).map((r) => r.name.split(' · ')[0] ?? r.name))].map((name) => ({ group: 'ساخت', item: `ساخت و کنترل ابعاد: ${name}` })),
          ...(result?.rows ?? []).filter((r) => /^(EQ|NM|S)/.test(r.id)).map((r) => ({ group: 'تجهیزات', item: `تحویل و آزمون: ${r.name}` })),
          { group: 'نصب', item: 'نصب در محل، برق و نور، تحویل به برگزارکننده' },
          ...touchpoints.filter((tp) => tp.layer !== 'physical').map((tp) => ({ group: 'آزمون تعامل', item: `آزمون «${tp.name}» و جایگزین آن: ${tp.fallback || 'جایگزین تعریف نشده'}` })),
        ],
      };
      if (touchpoints.some((tp) => tp.layer !== 'physical' && !tp.fallback)) warnings.push('دست‌کم یک نقطهٔ تماس دیجیتال یا فیجیتال جایگزین ندارد');
    } else {
      model = this.llm.name;
      const generated = await this.runAi(project, phase, warnings);
      if (phase.key === 'experience') {
        const coverage = experienceCoverage(generated);
        if (coverage.missing.length) warnings.push(`پوشش ناقص: ${coverage.missing.join('، ')}`);
        data = { ...generated, coverage };
      } else if (phase.key === 'items') {
        const done = finishProgramme(generated, new Set(this.knowledge(project.brandId).map((d) => d.ref)));
        warnings.push(...done.warnings);
        data = done.data;
      } else if (phase.key === 'space') {
        // The model proposes; code clamps, measures and prices.
        const fromBrief = takeoffFromBrief(normalizeBriefForm(project.briefForm));
        const proposed = (generated.params !== null && typeof generated.params === 'object' ? generated.params : {}) as Record<string, unknown>;
        const { params, notes } = normalizeParams({ ...proposed, ...fromBrief.params });
        warnings.push(...notes, ...fromBrief.notes);
        const overridden = Object.entries(fromBrief.params).filter(([key, value]) => key !== 'gear' && proposed[key] !== undefined && proposed[key] !== value).map(([key]) => key);
        if (overridden.length) warnings.push(`این پارامترها از فرم بریف گرفته شد، نه از پیشنهاد مدل: ${overridden.join('، ')}`);
        const booth = buildModel(params, Array.isArray(generated.zones) ? (generated.zones as ZoneInput[]) : []);
        warnings.push(...booth.notes);
        const usdNote = await this.pricing?.ensureFresh();
        if (usdNote) warnings.push(usdNote);
        const priced = takeoff(params, this.pricing?.current() ?? null);
        if (priced.pricing.sample.length) warnings.push(`${priced.pricing.sample.length} نرخ از ${priced.pricing.sample.length + priced.pricing.verified.length} نرخِ این برآورد «نمونه» است و با بازار سنجیده نشده؛ ادمین می‌تواند در صفحهٔ «قیمت‌ها» نرخ روز را با منبع ثبت کند.`);
        const old = priced.pricing.verified.filter((r) => r.stale);
        if (old.length) warnings.push(`تاریخ بررسی ${old.length} نرخ قدیمی است: ${old.map((r) => r.name).join('، ')}`);
        if (!priced.pricing.usd) warnings.push('نرخ دلار ثبت نشده است؛ معادل دلاری برآورد محاسبه نشد.');
        else if (priced.pricing.usd.ageDays > 2) warnings.push(`نرخ دلار ${priced.pricing.usd.ageDays} روز پیش ثبت شده است.`);
        data = { ...generated, params, fixedByBrief: Object.keys(fromBrief.params), takeoff: priced, model: booth };
      } else if (phase.key === 'docs') {
        const result = this.spaceTakeoff(project);
        // Labour is in its own list; an estimate made before that change still has it among the priced rows.
        const qty = (id: string): number => (result?.labor?.find((r) => r.id === id) ?? result?.rows.find((r) => r.id === id))?.qty ?? 0;
        data = { review: generated, takeoff: result, schedule: { fabricationPersonDays: qty('L01'), installPersonDays: qty('L02'), transportTrips: qty('L03'), extraHosts: qty('L05') } };
        if (Array.isArray(generated.blockers) && generated.blockers.length) warnings.push(`بازبین ${generated.blockers.length} مانع ثبت کرده است`);
      } else if (phase.key === 'identity') {
        data = { ...generated, etudes: (generated.etudes as unknown[]).map((etude) => ({ ...(etude as object), image: null })) };
      } else {
        data = generated;
      }
    }

    const output: PhaseOutput = {
      id: randomUUID(), projectId: project.id, phase: phase.key, status: 'done',
      inputHash: this.inputHash(project, phase), data, warnings, model,
      createdAt: new Date().toISOString(), createdBy: user.id, decidedBy: null, decidedAt: null, decisionNote: '',
    };
    this.db.data.outputs = this.db.data.outputs.filter((o) => !(o.projectId === project.id && o.phase === phase.key));
    this.db.data.outputs.push(output);
    this.db.save();
    return output;
  }

  /**
   * Renders one etude of the identity phase as an image. The image is an
   * illustration of the approved text, so it does not change the output's
   * hash or its gate status.
   */
  async renderEtude(project: Project, index: number): Promise<PhaseOutput> {
    if (!this.images) throw conflict('IMAGES_DISABLED', 'Image generation is not configured. Set OPENROUTER_IMAGE_MODEL.');
    const output = this.output(project.id, 'identity');
    const etudes = (output?.data as { etudes?: Array<Record<string, unknown>> } | undefined)?.etudes;
    const etude = etudes?.[index];
    if (!output || !etude) throw notFound('Etude');
    const brand = this.brand(project);
    const prompt = [
      `Photorealistic interior view of an exhibition booth for the brand "${brand.name}", eye level, wide angle, no people, no readable text or logos.`,
      typeof etude.image_prompt === 'string' ? etude.image_prompt : '',
      typeof etude.materials === 'string' ? `Materials: ${etude.materials}.` : '',
      typeof etude.colors === 'string' ? `Colours: ${etude.colors}.` : '',
      typeof etude.lighting === 'string' ? `Lighting: ${etude.lighting}.` : '',
    ].filter(Boolean).join(' ').slice(0, 3000);
    etude.image = await this.draw(prompt, `${output.id}-${index}`);
    this.db.save();
    return output;
  }

  private async draw(prompt: string, prefix: string): Promise<{ file: string; mediaType: string; model: string; createdAt: string }> {
    if (!this.images) throw conflict('IMAGES_DISABLED', 'Image generation is not configured. Set OPENROUTER_IMAGE_MODEL.');
    const image = await this.images.generate(prompt);
    const extension = image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType === 'image/webp' ? 'webp' : image.mediaType === 'image/svg+xml' ? 'svg' : 'png';
    const file = `${prefix}-${randomUUID().slice(0, 8)}.${extension}`;
    if (this.imageDir) {
      mkdirSync(this.imageDir, { recursive: true });
      writeFileSync(resolve(this.imageDir, file), image.bytes);
    }
    return { file, mediaType: image.mediaType, model: this.images.name, createdAt: new Date().toISOString() };
  }

  /**
   * Draws one identity-owned item of the programme (a gift, a uniform, a cup...).
   * The look comes from the chosen etude when there is one. Like an etude image,
   * it does not change the phase's status.
   */
  async renderItem(project: Project, itemId: string, etudeIndex: number | null): Promise<PhaseOutput> {
    if (!this.images) throw conflict('IMAGES_DISABLED', 'Image generation is not configured. Set OPENROUTER_IMAGE_MODEL.');
    const output = this.output(project.id, 'items');
    const item = (output?.data as { programme?: ProgrammeItem[] } | undefined)?.programme?.find((i) => i.id === itemId);
    if (!output || !item) throw notFound('Item');
    if (item.decision !== 'include' || !item.owner.includes('identity')) throw conflict('ITEM_NOT_DRAWABLE', 'Only included items owned by the identity studio are drawn.');
    const etudes = (this.output(project.id, 'identity')?.data as { etudes?: Array<Record<string, unknown>> } | undefined)?.etudes ?? [];
    const etude = etudeIndex === null ? null : etudes[etudeIndex];
    if (etudeIndex !== null && !etude) throw notFound('Etude');
    const brand = this.brand(project);
    const prompt = [
      `Product design visualisation for the brand "${brand.name}": ${item.visual_en || item.item.replace(/_/g, ' ')}.`,
      'Single object or matching set, studio product photograph on a plain neutral background, soft even light, realistic materials.',
      'No readable text and no invented logo; leave a clean blank area where the official logo will be placed.',
      etude && typeof etude.materials === 'string' ? `Materials language of the booth: ${etude.materials}.` : '',
      etude && typeof etude.colors === 'string' ? `Brand colours to use: ${etude.colors}.` : '',
    ].filter(Boolean).join(' ').slice(0, 3000);
    item.image = await this.draw(prompt, `${output.id}-${item.id}`);
    this.db.save();
    return output;
  }

  /** The booth model and designed scene stored on the space output, if any. */
  private spaceModel(project: Project): { output: PhaseOutput; data: SpaceData } | null {
    const output = this.output(project.id, 'space');
    const data = output?.data as SpaceData | undefined;
    return output && data?.model ? { output, data } : null;
  }

  /** Triangles for the viewer and for export. */
  sceneGeometry(project: Project): SceneGeometry {
    const space = this.spaceModel(project);
    if (!space) throw notFound('Model');
    return geometry(space.data.model, space.data.scene ?? null);
  }

  /**
   * Starts the detailed 3D design in the background and returns at once: a
   * strong model can take minutes, longer than a web request should stay open.
   * The page polls the project; `sceneJob` on the space output carries the state.
   */
  startScene(project: Project, etudeIndex: number | null, user: AuthUser): void {
    const space = this.spaceModel(project);
    if (!space) throw conflict('MODEL_MISSING', 'Run the space phase first; the 3D design is built on its layout.');
    if (space.data.sceneJob?.status === 'running') throw conflict('SCENE_RUNNING', 'The 3D design is already being made.');
    const brand = this.brand(project);
    const docs = this.knowledge(project.brandId);
    if (docs.length === 0) throw conflict('BRAND_KNOWLEDGE_EMPTY', 'This brand has no knowledge yet.');
    const designer = this.designer ?? this.llm;
    const ctx = contextOf(space.data.model);

    const parts: string[] = [`# برند: ${brand.name}`];
    if (brand.instructions.trim()) parts.push(`## دستورالعمل اختصاصی برند\n${brand.instructions.trim()}`);
    parts.push(`## دانش برند (کامل، ${docs.length} سند)\n` + docs.map((d) => `### [${d.ref}] ${d.title}\nنوع: ${d.kind}\n\n${d.content}`).join('\n\n---\n\n'));
    parts.push(`## پروژه: ${project.name}\n### بریف\n${fullBrief(project) || '(خالی)'}`);
    for (const key of ['experience', 'ideas']) {
      const out = this.output(project.id, key);
      if (out) parts.push(`### ${PHASE_BY_KEY[key]?.title}\n\`\`\`json\n${JSON.stringify(compactOutput(out.data, 250))}\n\`\`\``);
    }
    parts.push(`### منطق چیدمان\n${typeof space.data.rationale === 'string' ? space.data.rationale : ''}\n\n### کاربری زون‌ها\n${(Array.isArray(space.data.zones) ? space.data.zones : []).map((z, i) => `${i + 1}. ${String((z as { name?: unknown }).name ?? '')}: ${String((z as { purpose?: unknown }).purpose ?? '')}`).join('\n')}`);
    const etudes = (this.output(project.id, 'identity')?.data as { etudes?: Array<Record<string, unknown>> } | undefined)?.etudes ?? [];
    const etude = etudeIndex === null ? null : etudes[etudeIndex];
    if (etudeIndex !== null && !etude) throw notFound('Etude');
    if (etude) parts.push(`## اتود ظاهری انتخاب‌شده (ظاهر مدل باید همین باشد)\n${['title', 'mood', 'materials', 'colors', 'lighting'].map((k) => `- ${k}: ${typeof etude[k] === 'string' ? etude[k] : ''}`).join('\n')}`);
    // In the zone list the model sees what the layout check accepted, not what was first proposed.
    parts.push(sceneBrief(ctx, space.data.model.openSides.map((side) => ({ front: 'جلو', back: 'پشت', left: 'چپ', right: 'راست' })[side])));
    const prompt = parts.join('\n\n');
    const size = SCENE_SYSTEM.length + prompt.length;
    if (size > this.maxContextChars) throw new HttpError(413, 'CONTEXT_TOO_LARGE', `Brand knowledge and prompt are ${size} characters, above the limit of ${this.maxContextChars} (LLM_MAX_CONTEXT_CHARS). Nothing was sent.`);

    const job: SceneJob = { status: 'running', startedAt: new Date().toISOString(), finishedAt: null, model: designer.name, attempts: 0, errors: [], etude: etude && typeof etude.title === 'string' ? etude.title : null, startedBy: user.id, parts: 0 };
    space.data.sceneJob = job;
    this.db.save();
    const outputId = space.output.id;

    const work = async (): Promise<void> => {
      let scene: Scene | null = null;
      let errors: string[] = [];
      let request = prompt;
      try {
        for (let attempt = 1; attempt <= 3; attempt++) {
          job.attempts = attempt;
          const raw = await designer.completeJson({ system: SCENE_SYSTEM, user: request, phase: 'scene', brandName: brand.name });
          const parsed = parseScene(raw);
          errors = [...parsed.errors, ...validateScene(parsed.scene, ctx)];
          job.parts = parsed.scene.parts.length;
          if (errors.length === 0) { scene = parsed.scene; break; }
          // The model gets its own answer back with the exact list of what the checks refused.
          request = `${prompt}\n\n## اصلاح (تلاش ${attempt + 1})\nپاسخ قبلی تو این بود:\n\`\`\`json\n${JSON.stringify(raw).slice(0, 120000)}\n\`\`\`\nکد این خطاها را پیدا کرد${errors.length > 30 ? ` (۳۰ مورد از ${errors.length})` : ''}:\n- ${errors.slice(0, 30).join('\n- ')}\n\nهمهٔ خطاها را رفع کن، بقیهٔ طراحی را نگه دار و دوباره فقط JSON کامل را برگردان.`;
        }
      } catch (error) {
        errors = [error instanceof HttpError ? `${error.code}: ${error.message}` : 'خطای پیش‌بینی‌نشده هنگام ساخت مدل'];
      }
      // The space phase may have been run again meanwhile; a result for an old layout is dropped.
      const current = this.output(project.id, 'space');
      if (!current || current.id !== outputId) return;
      job.finishedAt = new Date().toISOString();
      if (scene) { job.status = 'done'; job.errors = []; (current.data as SpaceData).scene = scene; }
      else { job.status = 'failed'; job.errors = errors.slice(0, 40); }
      this.db.save();
    };
    this.sceneWork = work().catch(() => undefined);
  }

  /** The running design job, so tests can wait for it. */
  sceneWork: Promise<void> | null = null;

  /** Jobs cannot outlive the process: after a restart, any still marked running is closed as failed. */
  closeInterruptedScenes(): void {
    let changed = false;
    for (const output of this.db.data.outputs) {
      const job = (output.data as SpaceData | undefined)?.sceneJob;
      if (output.phase === 'space' && job?.status === 'running') {
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
        job.errors = ['سرور هنگام ساخت مدل دوباره راه‌اندازی شد؛ دوباره اجرا کنید.'];
        changed = true;
      }
    }
    if (changed) this.db.save();
  }

  /** Blockers of the current review, with what was done about each. */
  blockers(project: Project): BlockerView[] {
    return blockersOf(this.output(project.id, 'docs'), this.db.data.blockers);
  }

  /** Closes a blocker, or turns it into a condition its owner settles before the build. Changes no output and no hash. */
  resolveBlocker(project: Project, blockerId: string, change: Pick<Blocker, 'status' | 'owner' | 'note'>, user: AuthUser): void {
    const output = this.output(project.id, 'docs');
    const blocker = this.blockers(project).find((b) => b.id === blockerId);
    if (!output || !blocker) throw notFound('Blocker');
    if (this.states(project).find((s) => s.key === 'docs')?.status === 'stale') throw conflict('OUTPUT_STALE', 'Something this review depends on has changed. Run the phase again before resolving its blockers.');
    const record: Blocker = { id: blocker.id, projectId: project.id, outputId: output.id, text: blocker.text, ...change, closedBy: user.id, closedAt: new Date().toISOString() };
    this.db.data.blockers = [...this.db.data.blockers.filter((b) => b.id !== blocker.id), record];
    this.db.save();
  }

  /** The output a gate decision is about. It is bound to that exact output: nothing is decided on a stale one. */
  private decidable(project: Project, phaseKey: string): PhaseOutput {
    const phase = PHASE_BY_KEY[phaseKey];
    if (!phase) throw notFound('Phase');
    if (phase.gate === null) throw conflict('NO_GATE', 'This phase has no approval gate');
    const state = this.states(project).find((s) => s.key === phaseKey);
    if (!state?.output || state.status === 'locked' || state.status === 'ready') throw conflict('NOTHING_TO_DECIDE', 'Run the phase first');
    if (state.status === 'stale') throw conflict('OUTPUT_STALE', 'Something this output depends on has changed. Run the phase again before deciding.');
    return state.output;
  }

  /** Outputs that are valid now and would be stale if this output had the given status. */
  private staleAfter(project: Project, output: PhaseOutput, status: PhaseOutput['status']): Array<{ key: string; title: string }> {
    const now = this.states(project);
    return this.states(project, { id: output.id, status })
      .filter((s, i) => s.status === 'stale' && now[i]?.status !== 'stale')
      .map((s) => ({ key: s.key, title: s.title }));
  }

  decisionImpact(project: Project, phaseKey: string): DecisionImpact {
    const output = this.decidable(project, phaseKey);
    const approve = output.status === 'rejected';
    return { approve, stale: this.staleAfter(project, output, approve ? 'approved' : 'rejected') };
  }

  /** Rejecting needs a reason. Replacing an earlier decision also needs `confirm`, because it can make later outputs stale. */
  decide(project: Project, phaseKey: string, decision: { approve: boolean; note: string; confirm: boolean }, user: AuthUser): PhaseOutput {
    const output = this.decidable(project, phaseKey);
    const status = decision.approve ? 'approved' : 'rejected';
    if (output.status === status) throw conflict('ALREADY_DECIDED', `This output is already ${status}.`);
    const open = decision.approve && phaseKey === 'docs' ? openCount(this.blockers(project)) : 0;
    if (open) throw conflict('OPEN_BLOCKERS', `${open} blockers are still open. Close each one or make it a condition before the build.`);
    const replaces = output.status !== 'done';
    if (replaces && !decision.confirm) throw conflict('CONFIRM_REQUIRED', 'This gate already has a decision. Confirm that you want to change it.');
    if ((replaces || !decision.approve) && !decision.note) throw badRequest('Give the reason for this decision', [{ field: 'note', message: 'Required' }], 'REASON_REQUIRED');

    output.previousDecisions = [...(output.previousDecisions ?? []), { status: output.status, decidedBy: output.decidedBy, decidedAt: output.decidedAt, decisionNote: output.decisionNote }];
    Object.assign(output, { status, decidedBy: user.id, decidedAt: new Date().toISOString(), decisionNote: decision.note });
    this.db.save();
    return output;
  }

  /**
   * Takes back the last decision and restores the one before it. Later outputs
   * that were made from the earlier decision are valid again, because their
   * hash holds that status. It is for a slip of the person who decided: anyone
   * else changes the decision instead, with a reason. It never makes an output
   * stale, so once later work rests on a decision it can only be changed.
   */
  undoDecision(project: Project, phaseKey: string, user: AuthUser): PhaseOutput {
    const output = this.decidable(project, phaseKey);
    const earlier = output.previousDecisions?.at(-1);
    if (!earlier) throw conflict('NOTHING_TO_UNDO', 'There is no decision to undo');
    if (output.decidedBy !== user.id) throw forbidden('NOT_YOUR_DECISION', 'Only the person who made this decision can undo it. Change the decision instead.');
    if (this.staleAfter(project, output, earlier.status).length) throw conflict('UNDO_EXPIRED', 'Later phases already rest on this decision. Change the decision instead.');
    Object.assign(output, earlier);
    output.previousDecisions = output.previousDecisions?.slice(0, -1);
    this.db.save();
    return output;
  }
}
