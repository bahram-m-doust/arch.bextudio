/**
 * Where prices come from.
 *
 * Every unit rate in the estimate is either a SAMPLE rate (carried over from
 * the demo; nobody checked it against the market) or a VERIFIED rate an admin
 * entered with its source and the date it was checked. The estimate says which
 * is which. The US dollar rate is kept the same way: typed in with its source,
 * or read from a rate service named in the env file. Nothing here invents or
 * adjusts a price.
 */
import type { Db } from '../common/db.ts';
import { HttpError } from '../common/errors.ts';
import type { AppConfig } from '../config/env.ts';

export interface UsdRate { toman: number; source: string; at: string; mode: 'manual' | 'auto' }
export interface RateOverride { rate: number; source: string; checkedAt: string }
export interface PricingData { usd: UsdRate | null; rates: Record<string, RateOverride> }
export interface PricingInput { usd: UsdRate | null; rates: Record<string, RateOverride>; maxAgeDays: number }

const DAY = 86_400_000;
export const ageDays = (iso: string, now = Date.now()): number => Math.floor((now - new Date(iso).getTime()) / DAY);

/** Reads a number at a dotted path ("data.close", "rates.0.price") from parsed JSON. Accepts "1,234,500". */
export function numberAt(json: unknown, path: string): number | null {
  let node: unknown = json;
  for (const key of path.split('.').filter(Boolean)) {
    if (node === null || typeof node !== 'object') return null;
    node = (node as Record<string, unknown>)[key];
  }
  const value = typeof node === 'string' ? Number(node.replace(/[,\s٬]/g, '')) : node;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export class PricingService {
  private db: Db;
  private config: AppConfig['pricing'];
  private fetcher: typeof fetch;

  constructor(db: Db, config: AppConfig['pricing'], fetcher: typeof fetch = fetch) {
    this.db = db;
    this.config = config;
    this.fetcher = fetcher;
  }

  get autoConfigured(): boolean { return this.config.usdUrl !== '' && this.config.usdJsonPath !== ''; }

  current(): PricingInput {
    return { usd: this.db.data.pricing.usd, rates: this.db.data.pricing.rates, maxAgeDays: this.config.maxAgeDays };
  }

  setUsd(toman: number, source: string, mode: UsdRate['mode'] = 'manual'): UsdRate {
    this.db.data.pricing.usd = { toman: Math.round(toman), source, at: new Date().toISOString(), mode };
    this.db.save();
    return this.db.data.pricing.usd;
  }

  /** Reads today's rate from the service in the env file. The value must look like a toman-per-dollar rate or it is refused. */
  async refreshUsd(): Promise<UsdRate> {
    if (!this.autoConfigured) throw new HttpError(409, 'USD_SOURCE_MISSING', 'No rate service is configured. Set USD_RATE_URL and USD_RATE_JSON_PATH, or enter the rate by hand.');
    const headers: Record<string, string> = { Accept: 'application/json' };
    const cut = this.config.usdHeader.indexOf(':');
    if (cut > 0) headers[this.config.usdHeader.slice(0, cut).trim()] = this.config.usdHeader.slice(cut + 1).trim();
    let body: unknown;
    try {
      const response = await this.fetcher(this.config.usdUrl, { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      body = await response.json();
    } catch (error) {
      throw new HttpError(502, 'USD_SOURCE_UNREACHABLE', `The rate service did not answer (${error instanceof Error ? error.message : 'error'}).`);
    }
    const raw = numberAt(body, this.config.usdJsonPath);
    const toman = raw === null ? null : this.config.usdUnit === 'rial' ? raw / 10 : raw;
    if (toman === null || toman < 10_000 || toman > 50_000_000) throw new HttpError(502, 'USD_SOURCE_INVALID', `No plausible rate at "${this.config.usdJsonPath}" in the service's answer.`);
    return this.setUsd(toman, this.config.usdSource || new URL(this.config.usdUrl).host, 'auto');
  }

  /** Before an estimate: refresh an automatic rate older than 12 hours. Returns a note for the estimate when that fails. */
  async ensureFresh(): Promise<string | null> {
    const usd = this.db.data.pricing.usd;
    if (!this.autoConfigured || (usd && Date.now() - new Date(usd.at).getTime() < DAY / 2)) return null;
    try { await this.refreshUsd(); return null; } catch (error) {
      return `نرخ دلار از سرویس خوانده نشد (${error instanceof HttpError ? error.code : 'خطا'})؛ ${usd ? 'آخرین نرخ ثبت‌شده به کار رفت.' : 'معادل دلاری محاسبه نشد.'}`;
    }
  }
}
