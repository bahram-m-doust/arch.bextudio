import { badRequest, notFound } from '../common/errors.ts';
import type { Db } from '../common/db.ts';
import type { Router } from '../common/server.ts';
import type { AppConfig } from '../config/env.ts';
import { ageDays } from '../studio/pricing.ts';
import type { PricingService } from '../studio/pricing.ts';
import { RATE_CATALOG } from '../studio/takeoff.ts';

/** Admin-only: the dollar rate and the unit rates behind every estimate, each with its source and date. */
export function registerPricing(router: Router, db: Db, config: AppConfig, pricing: PricingService): void {
  const P = config.apiPrefix;
  const view = () => {
    const { usd, rates } = db.data.pricing;
    return {
      usd: usd ? { ...usd, ageDays: ageDays(usd.at) } : null,
      auto: { configured: pricing.autoConfigured, source: config.pricing.usdSource || (config.pricing.usdUrl ? new URL(config.pricing.usdUrl).host : '') },
      maxAgeDays: config.pricing.maxAgeDays,
      rates: RATE_CATALOG.map((entry) => {
        const checked = rates[entry.key];
        return { ...entry, rate: checked?.rate ?? entry.sampleRate, verified: Boolean(checked), source: checked?.source ?? '', checkedAt: checked?.checkedAt ?? null, stale: checked ? ageDays(checked.checkedAt) > config.pricing.maxAgeDays : false };
      }),
    };
  };
  const body = (ctx: { body: unknown }): Record<string, unknown> => (ctx.body !== null && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>) : {});
  const source = (value: unknown): string => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length < 3 || text.length > 300) throw badRequest('Give the source of this price (3 to 300 characters): a site, a supplier or an invoice.');
    return text;
  };

  router.get(`${P}/pricing`, { auth: ['admin'] }, () => view());

  router.patch(`${P}/pricing/usd`, { auth: ['admin'], limit: 30 }, (ctx) => {
    const toman = Number(body(ctx).toman);
    if (!Number.isFinite(toman) || toman < 10_000 || toman > 50_000_000) throw badRequest('The dollar rate must be in toman, between 10,000 and 50,000,000.');
    pricing.setUsd(toman, source(body(ctx).source));
    return view();
  });

  router.post(`${P}/pricing/usd/refresh`, { auth: ['admin'], limit: 20 }, async () => { await pricing.refreshUsd(); return view(); });

  router.patch(`${P}/pricing/rates/:key`, { auth: ['admin'], limit: 120 }, (ctx) => {
    const entry = RATE_CATALOG.find((r) => r.key === ctx.params.key);
    if (!entry) throw notFound('Rate');
    const rate = Number(body(ctx).rate);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 100_000_000_000) throw badRequest('The rate must be a positive number in toman.');
    const checkedAt = typeof body(ctx).checkedAt === 'string' && !Number.isNaN(Date.parse(body(ctx).checkedAt as string)) ? new Date(body(ctx).checkedAt as string) : new Date();
    if (checkedAt.getTime() > Date.now() + 86_400_000) throw badRequest('The check date cannot be in the future.');
    db.data.pricing.rates[entry.key] = { rate: Math.round(rate), source: source(body(ctx).source), checkedAt: checkedAt.toISOString() };
    db.save();
    return view();
  });

  // Back to the sample rate: the estimate will say so.
  router.delete(`${P}/pricing/rates/:key`, { auth: ['admin'], limit: 120 }, (ctx) => {
    if (!RATE_CATALOG.some((r) => r.key === ctx.params.key)) throw notFound('Rate');
    delete db.data.pricing.rates[ctx.params.key ?? ''];
    db.save();
    return view();
  });
}
