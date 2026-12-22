import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
// @ts-ignore plain JavaScript module shared with the browser
import { BLOCKER_OWNERS, buildListQuery, canUndoDecision, decodeJwt, hasDecision, isJwtExpired, laborNoteOf, matchRoute, phaseStatusOf, safeRedirectPath, torobSearchUrl } from '../public/js/helpers.js';
import { createFrontend, loadPublicConfig, parseEnvFile } from '../server.ts';
import { BLOCKER_OWNERS as API_BLOCKER_OWNERS } from '../../backend/src/studio/blockers.ts';
import { RATE_CATALOG } from '../../backend/src/studio/takeoff.ts';

const jwt = (payload: object): string => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

test('buildListQuery produces the syntax the API parses', () => {
  const query = buildListQuery({ page: 2, limit: 20, sort: [{ field: 'updatedAt', direction: 'desc' }, { field: 'name', direction: 'asc' }], search: '  booth ',
    filters: [{ field: 'status', value: 'active' }, { field: 'brandId', operator: 'in', value: ['a', 'b'] }, { field: 'kind', value: '' }] });
  assert.deepEqual([...new URLSearchParams(query).entries()], [['page', '2'], ['limit', '20'], ['sort', '-updatedAt,name'], ['search', 'booth'], ['filter[status][eq]', 'active'], ['filter[brandId][in]', 'a,b']]);
  assert.equal(buildListQuery({}), '');
});

test('the labour note is shown only for an estimate without labour', () => {
  assert.equal(laborNoteOf({ total: 1, labor: [], laborNote: 'یادداشت' }), 'یادداشت');
  assert.equal(laborNoteOf({ total: 1, rows: [{ id: 'L01' }] }), '', 'an earlier estimate includes labour');
  assert.equal(laborNoteOf(undefined), '');
});

test('a review with open blockers never reads as approved', () => {
  assert.deepEqual(phaseStatusOf({ key: 'docs', status: 'approved' }, 8), { text: '۸ مانع باز', tone: 'warn', step: 'stale' });
  assert.equal(phaseStatusOf({ key: 'docs', status: 'done' }, 1).text, '۱ مانع باز');
  assert.equal(phaseStatusOf({ key: 'docs', status: 'approved' }, 0).text, 'تأییدشده');
  assert.equal(phaseStatusOf({ key: 'docs', status: 'stale' }, 8).text, 'نیاز به اجرای دوباره');
  assert.equal(phaseStatusOf({ key: 'space', status: 'approved' }, 8).text, 'تأییدشده');
  assert.deepEqual(BLOCKER_OWNERS, API_BLOCKER_OWNERS);
});

test('undo is offered only for my own decision that nothing later rests on', () => {
  const gate = { index: 5, status: 'rejected', output: { decidedBy: 'me', previousDecisions: [{ status: 'approved' }] } };
  assert.equal(canUndoDecision(gate, [gate, { index: 6, status: 'stale' }], 'me'), true);
  assert.equal(canUndoDecision(gate, [gate], 'someone'), false);
  assert.equal(canUndoDecision({ ...gate, output: { decidedBy: 'me' } }, [gate], 'me'), false, 'an earlier version kept no history');
  assert.equal(canUndoDecision({ ...gate, status: 'approved' }, [gate, { index: 6, status: 'done' }], 'me'), false);
  assert.equal(canUndoDecision({ ...gate, status: 'stale' }, [gate], 'me'), false);
});

test('every equipment item, and nothing else, has a Torob search address', () => {
  const equipment = RATE_CATALOG.filter((r) => r.unit === 'واحد');
  assert.equal(equipment.length, 14);
  for (const { key } of equipment) {
    const url = new URL(torobSearchUrl(key));
    assert.equal(url.origin + url.pathname, 'https://torob.com/search/', key);
    assert.ok(url.searchParams.get('query'), key);
  }
  for (const { key } of RATE_CATALOG.filter((r) => r.unit !== 'واحد')) assert.equal(torobSearchUrl(key), null, key);
  assert.equal(torobSearchUrl('constructor'), null);
});

test('safeRedirectPath keeps only paths inside the app', () => {
  assert.equal(safeRedirectPath('/projects/1?x=1', '/home'), '/projects/1?x=1');
  for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil', 'projects', '/a\nb']) assert.equal(safeRedirectPath(bad, '/home'), '/home');
});

test('jwt helpers read the expiry and treat garbage as expired', () => {
  const now = 1_800_000_000_000;
  assert.equal(decodeJwt(jwt({ sub: 'u', name: 'نام' })).name, 'نام');
  assert.equal(decodeJwt('abc'), null);
  assert.equal(isJwtExpired(jwt({ exp: now / 1000 + 60 }), 15, now), false);
  assert.equal(isJwtExpired(jwt({ exp: now / 1000 + 10 }), 15, now), true);
  assert.equal(isJwtExpired('garbage', 15, now), true);
});

test('matchRoute extracts parameters', () => {
  assert.deepEqual(matchRoute('/b/:slug/login', '/b/my-brand/login'), { slug: 'my-brand' });
  assert.deepEqual(matchRoute('/projects', '/projects/'), {});
  assert.equal(matchRoute('/projects/:id', '/projects'), null);
});

test('public config is validated', () => {
  assert.deepEqual(parseEnvFile('# x\nA=1\nB="q"\n'), { A: '1', B: 'q' });
  const ok = loadPublicConfig({ NODE_ENV: 'test', PUBLIC_API_BASE_URL: 'http://localhost:4000/api/v1/', PORT: '3999' });
  assert.equal(ok.config.apiBaseUrl, 'http://localhost:4000/api/v1');
  assert.equal(ok.port, 3999);
  assert.throws(() => loadPublicConfig({ NODE_ENV: 'production', PUBLIC_API_BASE_URL: 'https://api.CHANGE_ME.example/api/v1' }), /CHANGE_ME/);
  assert.throws(() => loadPublicConfig({ NODE_ENV: 'test', PUBLIC_API_BASE_URL: 'http://x', PUBLIC_API_TIMEOUT_MS: '5' }), /PUBLIC_API_TIMEOUT_MS/);
});

test('the static server serves the app, the config and nothing outside public/', async () => {
  const server = createFrontend({ apiBaseUrl: 'http://localhost:4000/api/v1', appName: 'T</script>', apiTimeoutMs: 30000 });
  await new Promise<void>((ok) => server.listen(0, ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const index = await fetch(`${base}/`);
    assert.match(await index.text(), /<div id="app">/);
    assert.match(index.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(index.headers.get('content-security-policy') ?? '', /connect-src 'self' http:\/\/localhost:4000/);
    assert.match(await (await fetch(`${base}/b/some-brand/login`)).text(), /<div id="app">/); // app route -> shell
    const config = await (await fetch(`${base}/config.js`)).text();
    assert.ok(config.includes('"apiBaseUrl":"http://localhost:4000/api/v1"'));
    assert.ok(!config.includes('</script>'));
    assert.equal((await fetch(`${base}/js/app.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(`${base}/missing.js`)).status, 404);
    assert.equal((await fetch(`${base}/..%2Fserver.ts`)).status, 404);
    assert.equal((await fetch(`${base}/%2e%2e/.env`)).status, 200); // falls back to the app shell, never the file
    assert.match(await (await fetch(`${base}/%2e%2e/.env`)).text(), /<div id="app">/);
    assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  } finally {
    server.close();
  }
});

// @ts-ignore plain JavaScript module shared with the browser
import { recommendedIdea } from '../public/js/helpers.js';

test('at most one idea is marked as the council\'s recommendation, and none when the text is unclear', () => {
  const ideas = [{ title: 'مسیر' }, { title: 'میدان' }, { title: 'کارگاه؛ یادگیری با دست' }];
  const pick = (text: unknown, list = ideas) => recommendedIdea(list, text);
  assert.equal(pick('از میان مسیر، میدان و کارگاه، ترکیبی از هر سه پیشنهاد می‌شود.'), -1, 'all three are named');
  assert.equal(pick('مسیر و میدان هر دو مناسب‌اند.'), -1);
  assert.equal(pick('مسیر ضعیف‌تر از میدان است.'), -1, 'opening with a name is not enough');
  assert.equal(pick('مسیر: بالاترین امتیاز؛ از میدان و کارگاه کم‌ریسک‌تر است.'), 0);
  assert.equal(pick('«میدان» — پرانرژی‌تر از مسیر'), 1);
  assert.equal(pick('پیشنهاد ما کارگاه است.'), 2);
  assert.equal(pick('میدان'), 1);
  assert.equal(pick('مسیرهای حرکت باید باز بماند.'), -1, 'part of another word');
  for (const empty of ['', null, undefined, 'هیچ‌کدام']) assert.equal(pick(empty), -1);
  assert.equal(pick('مسیر سبز بهترین است.', [{ title: 'مسیر' }, { title: 'مسیر سبز' }]), 1, 'a name inside a longer name');
  assert.equal(pick('مسیر: خوب', [{ title: 'مسیر' }, { title: 'مسیر' }]), -1, 'two ideas with one name');
  assert.equal(pick('طرح (الف) بهتر است', [{ title: 'طرح (الف)' }, { title: 'طرح (ب)' }]), 0);
  assert.equal(pick('پیشنهاد', [{}, { title: '' }] as never), -1);
});

test('whether a phase has a decision is known with and without the gate number', () => {
  assert.deepEqual([{ gate: 3 }, { gate: null }, { decision: true }, { decision: false }].map(hasDecision), [true, false, true, false]);
});
