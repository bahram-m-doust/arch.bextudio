import type { Blocker, BlockerOwner, PhaseOutput } from '../common/db.ts';

/**
 * Blockers of the independent review. The review output lists them as text and
 * never changes; what people did about each one is a separate record. So an
 * output made before these records existed simply has only open blockers, and
 * resolving one changes no hash and makes nothing stale.
 */
export const BLOCKER_OWNERS: Record<BlockerOwner, string> = { manager: 'کارفرما', designer: 'طراح', brand_admin: 'ادمین برند', venue: 'سالن' };

export interface BlockerView {
  id: string; text: string; status: 'open' | Blocker['status'];
  owner: BlockerOwner | null; note: string; closedBy: string | null; closedAt: string | null;
}

export function blockersOf(docs: PhaseOutput | null, records: Blocker[]): BlockerView[] {
  const list = (docs?.data as { review?: { blockers?: unknown } } | undefined)?.review?.blockers;
  if (!docs || !Array.isArray(list)) return [];
  return list.map((text, index) => {
    // Bound to the exact output: running the review again starts with open blockers.
    const id = `${docs.id}-${index}`;
    const record = records.find((r) => r.id === id);
    return { id, text: String(text), status: record?.status ?? 'open', owner: record?.owner ?? null, note: record?.note ?? '', closedBy: record?.closedBy ?? null, closedAt: record?.closedAt ?? null };
  });
}

export const openCount = (blockers: BlockerView[]): number => blockers.filter((b) => b.status === 'open').length;

const OPEN_GROUP = 'رفع مانع‌های بازبینی';
const CONDITION_GROUP = 'شرط پیش از ساخت';
interface ChecklistItem { group: string; item: string }

/**
 * The build checklist as it stands now: open blockers and conditions, never a
 * closed one. Worked out on every read, so it needs no new build output. An
 * earlier output has its blockers stored in the list; those rows are replaced.
 */
export function withLiveBlockers(checklist: ChecklistItem[], blockers: BlockerView[]): ChecklistItem[] {
  return [
    ...blockers.filter((b) => b.status === 'open').map((b) => ({ group: OPEN_GROUP, item: b.text })),
    ...blockers.filter((b) => b.status === 'condition').map((b) => ({ group: CONDITION_GROUP, item: `${b.text} (مالک: ${b.owner ? BLOCKER_OWNERS[b.owner] : 'نامشخص'})` })),
    ...checklist.filter((row) => row.group !== OPEN_GROUP),
  ];
}
