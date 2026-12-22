import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Role } from './roles.ts';

/**
 * File-backed store: one JSON file, loaded at start, written atomically after
 * every change. It keeps the project runnable with no database to install.
 * It is right for one server instance; replace this file with a database
 * layer (the collections map one-to-one to tables) before scaling out.
 */

export interface User { id: string; email: string; name: string; role: Role; brandId: string | null; passwordHash: string; isActive: boolean; createdAt: string }
export interface Brand {
  id: string; slug: string; name: string;
  theme: { primary: string; logoText: string };
  /** Brand-wide instructions every skill receives, the "binding" a brand plugin used to do. */
  instructions: string;
  /** Name of the plugin this brand's knowledge came from, if any. */
  pluginName: string;
  createdAt: string; updatedAt: string;
}
export interface KnowledgeDoc {
  id: string; brandId: string;
  /** Short stable reference inside the brand (K1, K2, ...) that model outputs cite. */
  ref: string;
  title: string; kind: string; source: string; content: string; chars: number; createdAt: string;
}
export interface Skill {
  id: string; name: string; phase: string; description: string;
  /** Instructions sent as the system prompt. */
  instructions: string;
  needsBrand: boolean; enabled: boolean; version: number; updatedAt: string;
}
export interface Project {
  id: string; brandId: string; name: string; status: 'active' | 'archived';
  /** Structured brief (see studio/brief-form.ts). `brief` holds extra free text. */
  briefForm?: Record<string, string | number | boolean | string[]>;
  brief: string; answers: string; metrics: string;
  createdBy: string; createdAt: string; updatedAt: string;
}
/** A gate decision as it stood before the next one replaced it. */
export type EarlierDecision = Pick<PhaseOutput, 'status' | 'decidedBy' | 'decidedAt' | 'decisionNote'>;
export interface PhaseOutput {
  id: string; projectId: string; phase: string;
  status: 'done' | 'approved' | 'rejected';
  inputHash: string; data: unknown; warnings: string[];
  model: string; createdAt: string; createdBy: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string;
  /** Earlier decisions on this same output, oldest first, so the last one can be undone. */
  previousDecisions?: EarlierDecision[];
}
export type BlockerOwner = 'manager' | 'designer' | 'brand_admin' | 'venue';
/** What was done about one blocker of a review output. A blocker without a record is open. */
export interface Blocker {
  id: string; projectId: string; outputId: string; text: string;
  /** `condition`: accepted as something its owner settles before the build. */
  status: 'closed' | 'condition';
  owner: BlockerOwner | null; note: string; closedBy: string; closedAt: string;
}
export interface RefreshSession { id: string; userId: string; expiresAt: number }

export interface Data {
  users: User[]; brands: Brand[]; knowledge: KnowledgeDoc[]; skills: Skill[];
  projects: Project[]; outputs: PhaseOutput[]; blockers: Blocker[]; sessions: RefreshSession[];
  pricing: { usd: { toman: number; source: string; at: string; mode: 'manual' | 'auto' } | null; rates: Record<string, { rate: number; source: string; checkedAt: string }> };
}

const EMPTY: Data = { users: [], brands: [], knowledge: [], skills: [], projects: [], outputs: [], blockers: [], sessions: [], pricing: { usd: null, rates: {} } };

export class Db {
  data: Data;
  private file: string | null;

  constructor(dataDir: string | null) {
    this.file = dataDir ? resolve(dataDir, 'db.json') : null;
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    this.data = this.file && existsSync(this.file)
      ? { ...structuredClone(EMPTY), ...(JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Data>) }
      : structuredClone(EMPTY);
  }

  /** Call after every mutation. Write to a temp file, then rename: a crash never leaves half a file. */
  save(): void {
    if (!this.file) return;
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.data));
    renameSync(temp, this.file);
  }
}
