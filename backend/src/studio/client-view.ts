import type { BlockerView } from './blockers.ts';
import type { DecisionImpact, PhaseState } from './engine.ts';

/**
 * What a client sees of a project. It is an allow-list: a field not named here
 * never reaches a client, at any depth, so a new field in a phase output or a
 * record is hidden until someone adds it on purpose. Never in it: model names,
 * skills, prompts and English item descriptions, code warnings, knowledge
 * document ids, the rate and amount of a takeoff row, hashes, and the studio's
 * own names and numbers of phases and gates.
 */

/** `text`: a plain value or a list of them. `numbers`: a map of names to numbers. An object: its named fields; a list of objects keeps each one's. */
type Shape = 'text' | 'numbers' | { [field: string]: Shape };

const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): boolean => value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** Copies only what the shape names. A value of another kind than the shape says is left out, not passed through. */
export function pick(value: unknown, shape: Shape): unknown {
  if (shape === 'text') return isText(value) || (Array.isArray(value) && value.every(isText)) ? value : undefined;
  if (shape === 'numbers') return isPlain(value) ? Object.fromEntries(Object.entries(value).filter(([, inner]) => typeof inner === 'number')) : undefined;
  if (Array.isArray(value)) return value.filter(isPlain).map((item) => pick(item, shape));
  if (!isPlain(value)) return value === null ? null : undefined;
  return Object.fromEntries(Object.entries(shape).filter(([field]) => Object.hasOwn(value, field)).map(([field, inner]) => [field, pick(value[field], inner)]));
}

const PICTURE: Shape = { file: 'text' };
const TAKEOFF: Shape = {
  rows: { id: 'text', name: 'text', group: 'text', unit: 'text', net: 'text', qty: 'text' },
  labor: { id: 'text', name: 'text', unit: 'text', qty: 'text' },
  laborNote: 'text', total: 'text', byGroup: 'numbers', areaSqm: 'text',
  pricing: { pricedAt: 'text', usd: { toman: 'text', source: 'text', at: 'text' }, totalUsd: 'text', verifiedCount: 'text', sampleCount: 'text' },
};

/** The client's name for each phase, in the words of docs/ux/screens.md, and what they see of its output. */
export const CLIENT_PHASES: Record<string, { title: string; data: Shape }> = {
  intake: { title: 'اطلاعات برند و غرفه', data: { ready: 'text', knowledge: { documents: 'text' }, brief: { filled: 'text', total: 'text', missingRequired: 'text' } } },
  brief: { title: 'خلاصه و پرسش‌ها', data: { summary: 'text', unknowns: { question: 'text', why: 'text', assumption: 'text' }, assumptions: 'text' } },
  experience: { title: 'تجربهٔ بازدیدکننده', data: { audiences: { name: 'text', need: 'text' }, journey: { stage: 'text', step: 'text', touchpoints: { name: 'text', layer: 'text', purpose: 'text', fallback: 'text' } } } },
  ideas: { title: 'سه پیشنهاد', data: { ideas: { title: 'text', concept: 'text', experience: 'text', risks: 'text' }, critique: { idea: 'text', strengths: 'text', weaknesses: 'text', score: 'text' }, recommended: 'text' } },
  items: { title: 'اقلام غرفه', data: {
    summary: 'text', counts: 'numbers', byOwner: 'numbers', identityItems: 'text',
    spaceNeeds: { floor: 'text', surface: 'text', storage: 'text', power: 'text', data: 'text', water: 'text' },
    programme: {
      family: 'text', family_fa: 'text', name_fa: 'text', function_fa: 'text', level_fa: 'text', stage_fa: 'text', condition_fa: 'text', decision: 'text', reason: 'text', quantity: 'text', owner: 'text',
      space_need: { floor: 'text', surface: 'text', storage: 'text', power: 'text', data: 'text', water: 'text' }, image: PICTURE,
    },
  } },
  space: { title: 'چیدمان و برآورد', data: {
    params: { width: 'text', depth: 'text', height: 'text', facades: 'text', objective: 'text' },
    rationale: 'text', zones: { name: 'text', area_sqm: 'text', purpose: 'text' },
    model: { footprint: { width: 'text', depth: 'text', height: 'text' }, openSides: 'text', zones: { name: 'text', x: 'text', y: 'text', w: 'text', d: 'text', enclosed: 'text', areaSqm: 'text' } },
    sceneJob: { status: 'text' }, takeoff: TAKEOFF,
  } },
  identity: { title: 'ظاهر غرفه', data: { etudes: { title: 'text', mood: 'text', materials: 'text', colors: 'text', lighting: 'text', image: PICTURE }, rules_checked: { rule: 'text', status: 'text', note: 'text' } } },
  detail: { title: 'متن‌ها و گفتار میزبان', data: { content: { touchpoint: 'text', copy: 'text' }, host_scenario: { moment: 'text', action: 'text', line: 'text' }, equipment_notes: 'text' } },
  docs: { title: 'بررسی فنی', data: {
    review: { verdict: 'text', rubric: { criterion: 'text', score: 'text', finding: 'text' } },
    schedule: { fabricationPersonDays: 'text', installPersonDays: 'text', transportTrips: 'text', extraHosts: 'text' }, takeoff: TAKEOFF,
  } },
  build: { title: 'فهرست کارهای ساخت', data: { checklist: { group: 'text', item: 'text' } } },
  measure: { title: 'نتیجهٔ حضور', data: { learnings: { insight: 'text', evidence: 'text', proposed_brand_row: 'text' } } },
};

/** Adds how many prices are checked and how many are samples. The rates themselves stay with the studio. */
function withPriceCounts(data: Record<string, unknown>): Record<string, unknown> {
  const takeoff = data.takeoff as { pricing?: { verified?: unknown[]; sample?: unknown[] } } | null | undefined;
  if (!takeoff?.pricing) return data;
  const { verified, sample } = takeoff.pricing;
  return { ...data, takeoff: { ...takeoff, pricing: { ...takeoff.pricing, verifiedCount: verified?.length ?? 0, sampleCount: sample?.length ?? 0 } } };
}

function clientPhase(state: PhaseState): object {
  const { key, status, gate, output } = state;
  const view = CLIENT_PHASES[key];
  return {
    // `key` is only the address of the decision routes. `decision` says that this part is approved or rejected by a person.
    key, title: view?.title ?? '', status, decision: gate !== null,
    output: output && {
      createdAt: output.createdAt, decidedBy: output.decidedBy, decidedAt: output.decidedAt, decisionNote: output.decisionNote,
      ...(output.previousDecisions ? { previousDecisions: output.previousDecisions.map(({ status: earlier }) => ({ status: earlier })) } : {}),
      data: view ? pick(withPriceCounts((output.data ?? {}) as Record<string, unknown>), view.data) : {},
    },
  };
}

const PROJECT: Shape = {
  id: 'text', brandId: 'text', brandName: 'text', name: 'text', status: 'text', brief: 'text', answers: 'text', metrics: 'text', createdAt: 'text', updatedAt: 'text',
  progress: { finished: 'text', total: 'text', stale: 'text', openBlockers: 'text' },
  brand: { id: 'text', name: 'text', slug: 'text' }, briefCompleteness: { filled: 'text', total: 'text', missingRequired: 'text' },
  blockers: { id: 'text', text: 'text', status: 'text', owner: 'text', note: 'text', closedAt: 'text' },
};

/** One row of the project list. */
export const clientListItem = (item: object): object => pick(item, PROJECT) as object;

/** `briefForm` is passed whole: it is already limited to the fields of the brief form. */
export function clientProject<T extends { briefForm: object; blockers: BlockerView[]; phases: PhaseState[] }>(project: T): object {
  return { ...clientListItem(project), briefForm: project.briefForm, phases: project.phases.map(clientPhase) };
}

export const clientImpact = (impact: DecisionImpact): DecisionImpact => ({ approve: impact.approve, stale: impact.stale.map(({ key }) => ({ key, title: CLIENT_PHASES[key]?.title ?? '' })) });
