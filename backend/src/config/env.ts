import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Environment configuration. The only file that reads process.env.
 *
 *   NODE_ENV=production -> production.env
 *   anything else       -> .env
 * sample.env is a template and is never loaded. Real environment variables win.
 */

export const BACKEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface AppConfig {
  env: string;
  isProduction: boolean;
  port: number;
  apiPrefix: string;
  corsOrigins: string[];
  trustProxy: boolean;
  bodyLimitBytes: number;
  dataDir: string;
  jwt: { accessSecret: string; refreshSecret: string; accessTtl: number; refreshTtl: number; issuer: string };
  cookie: { secure: boolean; sameSite: 'Lax' | 'Strict' | 'None' };
  throttle: { windowMs: number; limit: number; authLimit: number };
  pricing: { usdUrl: string; usdJsonPath: string; usdHeader: string; usdUnit: 'rial' | 'toman'; usdSource: string; maxAgeDays: number };
  llm: { mode: 'openrouter' | 'mock'; apiKey: string; model: string; model3d: string; timeout3dMs: number; imageModel: string; baseUrl: string; timeoutMs: number; maxContextChars: number };
  seed: { adminEmail: string; adminPassword: string };
}

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function envFileFor(nodeEnv: string | undefined): string {
  return nodeEnv === 'production' ? 'production.env' : '.env';
}

function int(value: string | undefined, fallback: number, name: string, problems: string[]): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    problems.push(`${name} must be a whole number`);
    return fallback;
  }
  return n;
}

/** Development convenience: generate JWT secrets once and keep them in the data folder. */
function devSecrets(dataDir: string): { access: string; refresh: string } {
  const file = resolve(dataDir, 'dev-secrets.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as { access: string; refresh: string };
  mkdirSync(dataDir, { recursive: true });
  const secrets = { access: randomBytes(48).toString('base64url'), refresh: randomBytes(48).toString('base64url') };
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  return secrets;
}

export function loadConfig(source: Record<string, string | undefined> = process.env): AppConfig {
  const nodeEnv = source.NODE_ENV ?? 'development';
  const file = resolve(BACKEND_ROOT, envFileFor(nodeEnv));
  const fromFile = existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {};
  const get = (key: string): string | undefined => {
    const real = source[key];
    return real !== undefined && real !== '' ? real : fromFile[key];
  };

  const problems: string[] = [];
  const isProduction = nodeEnv === 'production';
  const dataDir = resolve(BACKEND_ROOT, get('DATA_DIR') ?? 'data');

  let accessSecret = get('JWT_ACCESS_SECRET') ?? '';
  let refreshSecret = get('JWT_REFRESH_SECRET') ?? '';
  if (!isProduction && (!accessSecret || !refreshSecret)) {
    const generated = devSecrets(dataDir);
    accessSecret ||= generated.access;
    refreshSecret ||= generated.refresh;
  }
  if (accessSecret.length < 32) problems.push('JWT_ACCESS_SECRET must be at least 32 characters');
  if (refreshSecret.length < 32) problems.push('JWT_REFRESH_SECRET must be at least 32 characters');
  if (accessSecret && accessSecret === refreshSecret) problems.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ');

  const corsOrigins = (get('CORS_ORIGINS') ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (corsOrigins.includes('*')) problems.push('CORS_ORIGINS cannot contain * because cookies are used');

  const apiKey = (get('OPENROUTER_API_KEY') ?? '').trim();
  const requestedMode = (get('LLM_MODE') ?? 'auto').trim();
  if (!['auto', 'openrouter', 'mock'].includes(requestedMode)) problems.push('LLM_MODE must be auto, openrouter or mock');
  const mode: 'openrouter' | 'mock' = requestedMode === 'mock' ? 'mock' : requestedMode === 'openrouter' ? 'openrouter' : apiKey ? 'openrouter' : 'mock';
  if (mode === 'openrouter' && !apiKey) problems.push('OPENROUTER_API_KEY is required when LLM_MODE=openrouter');

  const sameSiteRaw = (get('COOKIE_SAME_SITE') ?? 'lax').toLowerCase();
  const sameSite = sameSiteRaw === 'strict' ? 'Strict' : sameSiteRaw === 'none' ? 'None' : 'Lax';
  const cookieSecure = (get('COOKIE_SECURE') ?? 'false') === 'true';
  if (sameSite === 'None' && !cookieSecure) problems.push('COOKIE_SAME_SITE=none requires COOKIE_SECURE=true');

  const seed = { adminEmail: (get('SEED_ADMIN_EMAIL') ?? '').trim().toLowerCase(), adminPassword: get('SEED_ADMIN_PASSWORD') ?? '' };

  if (isProduction) {
    for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'SEED_ADMIN_PASSWORD', 'CORS_ORIGINS']) {
      if ((get(key) ?? '').includes('CHANGE_ME')) problems.push(`${key} still has the CHANGE_ME placeholder`);
    }
    if (!cookieSecure) problems.push('COOKIE_SECURE must be true in production');
  }

  const config: AppConfig = {
    env: nodeEnv,
    isProduction,
    port: int(get('PORT'), 4000, 'PORT', problems),
    apiPrefix: '/' + (get('API_PREFIX') ?? 'api/v1').replace(/^\/+|\/+$/g, ''),
    corsOrigins,
    trustProxy: (get('TRUST_PROXY') ?? 'false') === 'true',
    bodyLimitBytes: int(get('BODY_LIMIT_BYTES'), 8_000_000, 'BODY_LIMIT_BYTES', problems),
    dataDir,
    jwt: {
      accessSecret,
      refreshSecret,
      accessTtl: int(get('JWT_ACCESS_TTL_SECONDS'), 900, 'JWT_ACCESS_TTL_SECONDS', problems),
      refreshTtl: int(get('JWT_REFRESH_TTL_SECONDS'), 604_800, 'JWT_REFRESH_TTL_SECONDS', problems),
      issuer: get('JWT_ISSUER') ?? 'bextudio-studio',
    },
    cookie: { secure: cookieSecure, sameSite },
    throttle: {
      windowMs: int(get('THROTTLE_TTL_MS'), 60_000, 'THROTTLE_TTL_MS', problems),
      limit: int(get('THROTTLE_LIMIT'), 300, 'THROTTLE_LIMIT', problems),
      authLimit: int(get('THROTTLE_AUTH_LIMIT'), 10, 'THROTTLE_AUTH_LIMIT', problems),
    },
    // Optional dollar-rate service. Without it the rate is entered by hand in the admin panel.
    pricing: {
      usdUrl: (get('USD_RATE_URL') ?? '').trim(), usdJsonPath: (get('USD_RATE_JSON_PATH') ?? '').trim(), usdHeader: (get('USD_RATE_HEADER') ?? '').trim(),
      usdUnit: (get('USD_RATE_UNIT') ?? 'toman').trim() === 'rial' ? 'rial' : 'toman', usdSource: (get('USD_RATE_SOURCE') ?? '').trim(),
      maxAgeDays: int(get('PRICE_MAX_AGE_DAYS'), 30, 'PRICE_MAX_AGE_DAYS', problems),
    },
    llm: {
      mode,
      apiKey,
      model: (get('OPENROUTER_MODEL') ?? 'openrouter/auto').trim(),
      // The detailed 3D scene is the hardest call in the app, so it may use a stronger model than the phases.
      model3d: (get('OPENROUTER_3D_MODEL') ?? '').trim(),
      timeout3dMs: int(get('LLM_3D_TIMEOUT_MS'), 900_000, 'LLM_3D_TIMEOUT_MS', problems),
      imageModel: (get('OPENROUTER_IMAGE_MODEL') ?? '').trim(),
      baseUrl: (get('OPENROUTER_BASE_URL') ?? 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      timeoutMs: int(get('LLM_TIMEOUT_MS'), 180_000, 'LLM_TIMEOUT_MS', problems),
      maxContextChars: int(get('LLM_MAX_CONTEXT_CHARS'), 1_000_000, 'LLM_MAX_CONTEXT_CHARS', problems),
    },
    seed,
  };

  if (problems.length) throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  return config;
}
