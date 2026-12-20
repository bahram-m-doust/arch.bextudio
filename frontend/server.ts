import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Static server for the frontend. It serves `public/`, answers every unknown
 * path with index.html (the app routes in the browser) and exposes the public
 * configuration from the env file as /config.js.
 */

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(ROOT, 'public');

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

export interface PublicConfig { apiBaseUrl: string; appName: string; apiTimeoutMs: number }

export function loadPublicConfig(source: Record<string, string | undefined> = process.env): { port: number; config: PublicConfig } {
  const file = resolve(ROOT, source.NODE_ENV === 'production' ? '.env.production' : '.env');
  const fromFile = existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {};
  const get = (key: string): string => source[key] || fromFile[key] || '';
  const problems: string[] = [];
  const apiBaseUrl = get('PUBLIC_API_BASE_URL').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(apiBaseUrl)) problems.push('PUBLIC_API_BASE_URL must be an absolute http(s) URL');
  if (source.NODE_ENV === 'production' && apiBaseUrl.includes('CHANGE_ME')) problems.push('PUBLIC_API_BASE_URL still has the CHANGE_ME placeholder');
  const apiTimeoutMs = Number(get('PUBLIC_API_TIMEOUT_MS') || 30000);
  if (!Number.isInteger(apiTimeoutMs) || apiTimeoutMs < 1000) problems.push('PUBLIC_API_TIMEOUT_MS must be a whole number of at least 1000');
  const port = Number(get('PORT') || 3000);
  if (!Number.isInteger(port) || port < 1) problems.push('PORT must be a whole number');
  if (problems.length) throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  return { port, config: { apiBaseUrl, appName: get('PUBLIC_APP_NAME') || 'Architecture Studio', apiTimeoutMs } };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2',
};

export function createFrontend(config: PublicConfig) {
  const apiOrigin = new URL(config.apiBaseUrl).origin;
  // Scripts and styles only from this server; network calls only to the API.
  const csp = `default-src 'self'; connect-src 'self' ${apiOrigin}; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
  const configScript = `window.__APP_CONFIG__ = Object.freeze(${JSON.stringify(config).replace(/</g, '\\u003c')});\n`;

  return createServer((req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathname === '/config.js') {
      res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' }).end(configScript);
      return;
    }
    // Resolve inside public/ only; anything that escapes it falls back to the app shell.
    const candidate = normalize(join(PUBLIC_DIR, pathname));
    const inside = candidate === PUBLIC_DIR || candidate.startsWith(PUBLIC_DIR + '/') || candidate.startsWith(PUBLIC_DIR + '\\');
    const isFile = inside && existsSync(candidate) && statSync(candidate).isFile();
    if (!isFile && extname(pathname) !== '') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const file = isFile ? candidate : join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { port, config } = loadPublicConfig();
    createFrontend(config).listen(port, () => {
      console.log(`Architecture Studio  http://localhost:${port}`);
      console.log(`API: ${config.apiBaseUrl}`);
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
