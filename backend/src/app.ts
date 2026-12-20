import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { Db } from './common/db.ts';
import { createApp, Router } from './common/server.ts';
import type { AppConfig } from './config/env.ts';
import { hashPassword } from './helpers/password.ts';
import { registerAdmin } from './modules/admin.ts';
import { registerAuth } from './modules/auth.ts';
import { registerBrands } from './modules/brands.ts';
import { registerPricing } from './modules/pricing.ts';
import { registerProjects } from './modules/projects.ts';
import { PricingService } from './studio/pricing.ts';
import { Engine } from './studio/engine.ts';
import { resolve } from 'node:path';
import { MockImages, OpenRouterClient, OpenRouterImages, type ImageClient, type LlmClient } from './studio/llm.ts';
import { MockLlm } from './studio/mock-llm.ts';
import { defaultSkills } from './studio/skills.ts';

export interface App { server: Server; db: Db; engine: Engine; llm: LlmClient }

/** Wires everything together. `overrides` lets tests pass an in-memory store and a fake model. */
export async function buildApp(config: AppConfig, overrides: { db?: Db; llm?: LlmClient; designer?: LlmClient; fetcher?: typeof fetch; images?: ImageClient | null; imageDir?: string; log?: (line: string) => void } = {}): Promise<App> {
  const db = overrides.db ?? new Db(config.dataDir);
  const llm = overrides.llm ?? (config.llm.mode === 'openrouter' ? new OpenRouterClient(config.llm) : new MockLlm());
  const images = overrides.images !== undefined ? overrides.images
    : config.llm.mode === 'mock' ? new MockImages()
    : config.llm.imageModel ? new OpenRouterImages(config.llm) : null;
  const imageDir = overrides.imageDir ?? (overrides.db ? null : resolve(config.dataDir, 'images'));
  const engine = new Engine(db, llm, config.llm.maxContextChars, images, imageDir);

  engine.designer = overrides.designer ?? (overrides.llm ? null
    : config.llm.mode === 'openrouter' ? new OpenRouterClient({ ...config.llm, model: config.llm.model3d || config.llm.model, timeoutMs: config.llm.timeout3dMs }) : null);
  const pricing = new PricingService(db, config.pricing, overrides.fetcher ?? fetch);
  engine.pricing = pricing;
  engine.closeInterruptedScenes();

  // First start: general skills and the platform admin.
  const now = new Date().toISOString();
  let changed = false;
  for (const skill of defaultSkills(now)) {
    if (!db.data.skills.some((s) => s.id === skill.id)) { db.data.skills.push(skill); changed = true; }
  }
  if (config.seed.adminEmail && config.seed.adminPassword && !db.data.users.some((u) => u.role === 'admin')) {
    db.data.users.push({ id: randomUUID(), email: config.seed.adminEmail, name: 'Administrator', role: 'admin', brandId: null, passwordHash: await hashPassword(config.seed.adminPassword), isActive: true, createdAt: now });
    changed = true;
  }
  if (changed) db.save();

  const router = new Router();
  await registerAuth(router, db, config);
  registerAdmin(router, db, config, llm.name, images?.name ?? null);
  registerBrands(router, db, config);
  registerProjects(router, db, config, engine, imageDir);
  registerPricing(router, db, config, pricing);

  return { server: createApp(config, router, overrides.log), db, engine, llm };
}
