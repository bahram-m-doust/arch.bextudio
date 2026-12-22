import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Db } from '../src/common/db.ts';
import { envFileFor, loadConfig, parseEnvFile } from '../src/config/env.ts';
import { Engine } from '../src/studio/engine.ts';
import { extractJson, OpenRouterClient, OpenRouterImages, type LlmClient, type LlmRequest } from '../src/studio/llm.ts';
import { compactOutput } from '../src/studio/engine.ts';
import { briefCompleteness, briefFormToText, normalizeBriefForm, takeoffFromBrief } from '../src/studio/brief-form.ts';
import { defaultSkills } from '../src/studio/skills.ts';
import { signToken, verifyToken, TokenError } from '../src/helpers/token.ts';

const LLM = { mode: 'openrouter' as const, apiKey: 'sk-test', model: 'test/model', imageModel: 'test/image', baseUrl: 'https://openrouter.test/api/v1', timeoutMs: 5000, maxContextChars: 400000 };
const REQ: LlmRequest = { system: 's', user: 'u', phase: 'brief', brandName: 'B' };
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

test('extractJson reads plain, fenced and embedded JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('Here:\n```json\n{"a":2}\n```\nDone'), { a: 2 });
  assert.deepEqual(extractJson('Sure! {"a":{"b":3}} hope it helps'), { a: { b: 3 } });
  assert.equal(extractJson('no json'), null);
  assert.equal(extractJson('[1,2]'), null);
});

test('OpenRouter client sends the key and model, and asks for JSON', async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const client = new OpenRouterClient(LLM, (async (url: string, init: RequestInit) => { seen.push({ url, init }); return reply('{"summary":"ok"}'); }) as typeof fetch);
  assert.deepEqual(await client.completeJson(REQ), { summary: 'ok' });
  assert.equal(seen[0]?.url, 'https://openrouter.test/api/v1/chat/completions');
  assert.equal((seen[0]?.init.headers as Record<string, string>).Authorization, 'Bearer sk-test');
  const body = JSON.parse(String(seen[0]?.init.body));
  assert.equal(body.model, 'test/model');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.deepEqual(body.messages.map((m: { role: string }) => m.role), ['system', 'user']);
});

test('a provider that refuses JSON mode gets a second request without it', async () => {
  let calls = 0;
  const client = new OpenRouterClient(LLM, (async (_url: string, init: RequestInit) => {
    calls += 1;
    return 'response_format' in JSON.parse(String(init.body)) ? new Response('{"error":{"message":"unsupported"}}', { status: 400 }) : reply('```json\n{"x":1}\n```');
  }) as typeof fetch);
  assert.deepEqual(await client.completeJson(REQ), { x: 1 });
  assert.equal(calls, 2);
});

test('OpenRouter failures become clear errors', async () => {
  const failing = (status: number) => new OpenRouterClient(LLM, (async () => new Response('{}', { status })) as typeof fetch);
  await assert.rejects(failing(401).completeJson(REQ), { code: 'LLM_AUTH' });
  await assert.rejects(failing(402).completeJson(REQ), { code: 'LLM_CREDIT' });
  await assert.rejects(failing(404).completeJson(REQ), { code: 'LLM_MODEL' });
  await assert.rejects(failing(429).completeJson(REQ), { code: 'LLM_RATE_LIMIT' });
  await assert.rejects(new OpenRouterClient(LLM, (async () => reply('not json at all')) as typeof fetch).completeJson(REQ), { code: 'LLM_NOT_JSON' });
  await assert.rejects(new OpenRouterClient(LLM, (async () => { throw new TypeError('fetch failed'); }) as typeof fetch).completeJson(REQ), { code: 'LLM_UNREACHABLE' });
});

function engineWith(llm: LlmClient, maxChars = 400000) {
  const db = new Db(null);
  const now = new Date().toISOString();
  db.data.skills = defaultSkills(now);
  db.data.brands.push({ id: 'b1', slug: 'b', name: 'B', theme: { primary: '#000000', logoText: 'B' }, instructions: '', pluginName: '', createdAt: now, updatedAt: now });
  db.data.knowledge.push({ id: 'd1', brandId: 'b1', ref: 'K1', title: 'T', kind: 'text', source: '', content: 'x'.repeat(1000), chars: 1000, createdAt: now });
  db.data.projects.push({ id: 'p1', brandId: 'b1', name: 'P', status: 'active', brief: 'brief', answers: '', metrics: '', createdBy: 'u', createdAt: now, updatedAt: now });
  return { engine: new Engine(db, llm, maxChars), project: db.data.projects[0]!, user: { id: 'u', role: 'designer' as const, brandId: 'b1', email: 'u@x' } };
}

test('a wrong-shaped model output is repaired once, then refused', async () => {
  const answers = [{ summary: 'only this' }, { summary: 's', unknowns: [{ question: 'q' }], assumptions: ['a'], brand_refs: ['K9'] }];
  const prompts: string[] = [];
  const llm: LlmClient = { name: 'fake', async completeJson(r) { prompts.push(r.user); return answers.shift() ?? {}; } };
  const { engine, project, user } = engineWith(llm);
  await engine.run(project, 'intake', user);
  const out = await engine.run(project, 'brief', user);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1] ?? '', /unknowns/);
  assert.ok(out.warnings.some((w) => w.includes('K9'))); // reference to a document that does not exist

  const always: LlmClient = { name: 'fake', async completeJson() { return { nope: true }; } };
  const second = engineWith(always);
  await second.engine.run(second.project, 'intake', second.user);
  await assert.rejects(second.engine.run(second.project, 'brief', second.user), { code: 'LLM_INVALID_OUTPUT' });
});

test('brand knowledge is never cut: over the limit, nothing is sent', async () => {
  let called = false;
  const llm: LlmClient = { name: 'fake', async completeJson() { called = true; return {}; } };
  const { engine, project, user } = engineWith(llm, 900);
  await engine.run(project, 'intake', user);
  await assert.rejects(engine.run(project, 'brief', user), { code: 'CONTEXT_TOO_LARGE' });
  assert.equal(called, false);
});

test('tokens: wrong secret, wrong type and expiry are refused', () => {
  const token = signToken({ sub: 'u1', typ: 'access', role: 'admin' }, 's'.repeat(32), 60, 'iss');
  assert.equal(verifyToken(token, 's'.repeat(32), 'access', 'iss').sub, 'u1');
  assert.throws(() => verifyToken(token, 't'.repeat(32), 'access', 'iss'), TokenError);
  assert.throws(() => verifyToken(token, 's'.repeat(32), 'refresh', 'iss'), TokenError);
  assert.throws(() => verifyToken(token, 's'.repeat(32), 'access', 'other'), TokenError);
  assert.throws(() => verifyToken(token, 's'.repeat(32), 'access', 'iss', Date.now() + 61_000), { code: 'TOKEN_EXPIRED' });
  assert.throws(() => verifyToken(token.slice(0, -2) + 'xx', 's'.repeat(32), 'access', 'iss'), TokenError);
});

test('environment: file choice, parsing and production checks', () => {
  assert.equal(envFileFor('production'), 'production.env');
  assert.equal(envFileFor('development'), '.env');
  assert.deepEqual(parseEnvFile('# c\nA=1\nB="two words"\n\nC=\nbad line'), { A: '1', B: 'two words', C: '' });
  const base = { NODE_ENV: 'test', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40) };
  // An empty override falls back to the local env file. Whitespace overrides it
  // and is trimmed to an empty API key, independently of local credentials.
  assert.equal(loadConfig({ ...base, LLM_MODE: 'auto', OPENROUTER_API_KEY: ' ' }).llm.mode, 'mock');
  assert.equal(loadConfig({ ...base, LLM_MODE: 'auto', OPENROUTER_API_KEY: 'sk-x' }).llm.mode, 'openrouter');
  assert.throws(() => loadConfig({ ...base, JWT_REFRESH_SECRET: 'a'.repeat(40) }), /must differ/);
  assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: '*' }), /cannot contain \*/);
  assert.throws(() => loadConfig({ ...base, LLM_MODE: 'openrouter', OPENROUTER_API_KEY: ' ' }), /OPENROUTER_API_KEY is required/);
  assert.throws(() => loadConfig({ ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: 'CHANGE_ME'.repeat(5), COOKIE_SECURE: 'false' }), /CHANGE_ME[\s\S]*COOKIE_SECURE/);
});

test('image client posts to /images and decodes the base64 picture', async () => {
  const seen: Array<{ url: string; body: any }> = [];
  const png = Buffer.alloc(200, 7);
  const client = new OpenRouterImages(LLM, (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64'), media_type: 'image/webp' }] }), { status: 200 });
  }) as typeof fetch);
  const image = await client.generate('a booth');
  assert.equal(seen[0]?.url, 'https://openrouter.test/api/v1/images');
  assert.deepEqual(seen[0]?.body, { model: 'test/image', prompt: 'a booth', aspect_ratio: '16:9', n: 1, response_format: 'b64_json' });
  assert.equal(image.mediaType, 'image/webp');
  assert.equal(image.bytes.length, 200);
  await assert.rejects(new OpenRouterImages(LLM, (async () => new Response('{}', { status: 404 })) as typeof fetch).generate('x'), { code: 'IMAGE_MODEL' });
  await assert.rejects(new OpenRouterImages(LLM, (async () => new Response('{"data":[]}', { status: 200 })) as typeof fetch).generate('x'), { code: 'LLM_BAD_RESPONSE' });
});

test('earlier outputs are compacted: tables dropped, long text shortened', () => {
  const compact = compactOutput({ rationale: 'x'.repeat(900), takeoff: { total: 5, areaSqm: 2, rows: [1, 2, 3] }, coverage: { a: 1 }, etudes: [{ title: 't', image: { file: 'f' } }] }, 100) as any;
  assert.equal(compact.rationale.length, 101);
  assert.deepEqual(compact.takeoff, { total: 5, areaSqm: 2 });
  assert.deepEqual((compactOutput({ takeoff: { total: 5, areaSqm: 2, labor: [], laborNote: 'یادداشت' } }) as any).takeoff, { total: 5, areaSqm: 2, laborNote: 'یادداشت' }, 'a later phase that quotes the total also sees what it leaves out');
  assert.equal(compact.coverage, undefined);
  assert.deepEqual(compact.etudes, [{ title: 't' }]);
});

test('a later phase still fits when earlier outputs are long', async () => {
  const long = 'م'.repeat(3000);
  const answers: Record<string, Record<string, unknown>> = {
    brief: { summary: long, unknowns: [{ question: long }], assumptions: [long] },
    experience: { audiences: [{ name: long }], journey: [{ stage: 'pre', step: long, touchpoints: [{ name: 'n', layer: 'digital', purpose: long, fallback: 'f' }] }] },
  };
  const prompts: Record<string, string> = {};
  const llm: LlmClient = { name: 'fake', async completeJson(r) { prompts[r.phase] = r.user; return answers[r.phase] ?? {}; } };
  const first = engineWith(llm, 400000);
  const base = first.engine;
  await base.run(first.project, 'intake', first.user);
  await base.run(first.project, 'brief', first.user);
  const briefPrompt = (prompts.brief ?? '').length;
  // A limit with room for the knowledge and prompt, but not for 9,000 characters of earlier output.
  base.maxContextChars = briefPrompt + (base.db.data.skills.find((s) => s.id === 'experience-director')?.instructions.length ?? 0) + 1100;
  await base.run(first.project, 'experience', first.user);
  assert.ok((prompts.experience ?? '').includes('خروجی‌های مراحل قبل'));
  assert.ok(!(prompts.experience ?? '').includes('م'.repeat(300)));
  assert.ok((prompts.experience ?? '').includes('x'.repeat(1000))); // brand knowledge is still whole
});

test('brief form: cleaning, text, completeness and booth facts', () => {
  const form = normalizeBriefForm({ company: '  الف ', length: '۱۲٫۵', width: 'abc', position: 'nope', vip: 'none', has_column: 'yes', equipment: ['یخچال', 5], sample_stations: 9, x: 1 });
  assert.deepEqual(form, { company: 'الف', length: 12.5, vip: 'none', sample_stations: 9, equipment: ['یخچال'] });
  assert.deepEqual(briefCompleteness(form).missingRequired, ['عنوان نمایشگاه', 'هدف اصلی غرفه', 'مخاطب اصلی', 'عرض', 'موقعیت غرفه']);
  const text = briefFormToText(form);
  assert.ok(text.includes('- طول: 12.5 متر') && text.includes('- عرض: مشخص نشده') && text.includes('- بخش VIP: ندارد'));
  assert.equal(briefFormToText({}), '');
  const { params, notes } = takeoffFromBrief(form);
  assert.deepEqual(params, { width: 12.5, sampling: true, taste_stations: 6, vip_count: 0, gear: ['fridge'] });
  assert.equal(notes.length, 1);
  assert.deepEqual(takeoffFromBrief({}), { params: {}, notes: [] });
});
