import type { AppConfig } from '../config/env.ts';
import { HttpError } from '../common/errors.ts';

function logNetworkFailure(error: unknown, timedOut: boolean): void {
  const cause = error instanceof Error ? error.cause : undefined;
  const source = cause ?? error;
  const code = source && typeof source === 'object' && 'code' in source ? source.code : null;
  const safeCode = typeof code === 'string' && /^(?:E[A-Z0-9_]{2,40}|UND_ERR_[A-Z_]{1,40})$/.test(code);
  console.error('[OpenRouter] connection failed', timedOut ? 'TIMEOUT' : safeCode ? code : 'NETWORK_ERROR');
}

export interface LlmRequest { system: string; user: string; phase: string; brandName: string }
export interface LlmClient { name: string; completeJson(request: LlmRequest): Promise<Record<string, unknown>> }

/** Pulls the first JSON object out of a model reply, with or without a ```json fence around it. */
export function extractJson(text: string): Record<string, unknown> | null {
  const candidates = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) candidates.unshift(fenced[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * Direct OpenRouter client: one HTTPS call, no agent framework.
 * JSON mode is requested first; a provider that refuses the parameter gets the
 * same request without it, and the JSON is extracted from the text.
 */
export class OpenRouterClient implements LlmClient {
  name: string;
  private config: AppConfig['llm'];
  private fetchImpl: typeof fetch;

  constructor(config: AppConfig['llm'], fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.name = config.model;
    this.fetchImpl = fetchImpl;
  }

  private async call(request: LlmRequest, jsonMode: boolean): Promise<{ ok: boolean; status: number; text: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json', 'X-Title': 'Bextudio Studio' },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.4,
          messages: [{ role: 'system', content: request.system }, { role: 'user', content: request.user }],
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      logNetworkFailure(error, timedOut);
      throw new HttpError(504, timedOut ? 'LLM_TIMEOUT' : 'LLM_UNREACHABLE', timedOut ? 'The model took too long to answer' : 'Could not reach OpenRouter');
    }
    return { ok: response.ok, status: response.status, text: await response.text() };
  }

  async completeJson(request: LlmRequest): Promise<Record<string, unknown>> {
    let result = await this.call(request, true);
    if (!result.ok && result.status === 400) result = await this.call(request, false);
    if (!result.ok) {
      if (result.status === 401 || result.status === 403) throw new HttpError(502, 'LLM_AUTH', 'OpenRouter rejected the API key. Check OPENROUTER_API_KEY.');
      if (result.status === 402) throw new HttpError(502, 'LLM_CREDIT', 'The OpenRouter account has no credit left.');
      if (result.status === 404) throw new HttpError(502, 'LLM_MODEL', `OpenRouter does not know the model "${this.config.model}". Check OPENROUTER_MODEL.`);
      if (result.status === 429) throw new HttpError(502, 'LLM_RATE_LIMIT', 'OpenRouter is rate limiting this key. Try again shortly.');
      throw new HttpError(502, 'LLM_ERROR', `OpenRouter answered with status ${result.status}`);
    }
    let content = '';
    try {
      const parsed = JSON.parse(result.text) as { choices?: Array<{ message?: { content?: unknown } }>; error?: { message?: string } };
      if (parsed.error?.message) throw new HttpError(502, 'LLM_ERROR', `OpenRouter: ${parsed.error.message.slice(0, 200)}`);
      const raw = parsed.choices?.[0]?.message?.content;
      content = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((part: { text?: string }) => part.text ?? '').join('') : '';
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, 'LLM_BAD_RESPONSE', 'OpenRouter sent a response that could not be read');
    }
    const json = extractJson(content);
    if (!json) throw new HttpError(502, 'LLM_NOT_JSON', 'The model did not return a JSON object');
    return json;
  }
}

export interface GeneratedImage { bytes: Buffer; mediaType: string }
export interface ImageClient { name: string; generate(prompt: string): Promise<GeneratedImage> }

/** OpenRouter Image API: POST /images with a model and a prompt, base64 image back. */
export class OpenRouterImages implements ImageClient {
  name: string;
  private config: AppConfig['llm'];
  private fetchImpl: typeof fetch;

  constructor(config: AppConfig['llm'], fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.name = config.imageModel;
    this.fetchImpl = fetchImpl;
  }

  async generate(prompt: string): Promise<GeneratedImage> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/images`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json', 'X-Title': 'Bextudio Studio' },
        body: JSON.stringify({ model: this.config.imageModel, prompt, aspect_ratio: '16:9', n: 1, response_format: 'b64_json' }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      logNetworkFailure(error, timedOut);
      throw new HttpError(504, timedOut ? 'LLM_TIMEOUT' : 'LLM_UNREACHABLE', timedOut ? 'The image model took too long' : 'Could not reach OpenRouter');
    }
    const text = await response.text();
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new HttpError(502, 'LLM_AUTH', 'OpenRouter rejected the API key.');
      if (response.status === 402) throw new HttpError(502, 'LLM_CREDIT', 'The OpenRouter account has no credit left.');
      if (response.status === 404 || response.status === 400) throw new HttpError(502, 'IMAGE_MODEL', `OpenRouter refused the image request for model "${this.config.imageModel}". Check OPENROUTER_IMAGE_MODEL.`);
      throw new HttpError(502, 'LLM_ERROR', `OpenRouter answered with status ${response.status}`);
    }
    try {
      const item = (JSON.parse(text) as { data?: Array<{ b64_json?: string; media_type?: string }> }).data?.[0];
      if (!item?.b64_json) throw new Error('no image');
      const bytes = Buffer.from(item.b64_json, 'base64');
      if (bytes.length < 100) throw new Error('empty image');
      return { bytes, mediaType: item.media_type ?? 'image/png' };
    } catch {
      throw new HttpError(502, 'LLM_BAD_RESPONSE', 'OpenRouter did not return an image');
    }
  }
}

/** Placeholder picture for mock mode: a labelled grey frame, so the interface can be tried without a key. */
export class MockImages implements ImageClient {
  name = 'mock';
  async generate(_prompt: string): Promise<GeneratedImage> {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#e8e8ec"/><path d="M200 700 L200 330 L800 210 L1400 330 L1400 700 Z" fill="none" stroke="#9a9aa5" stroke-width="6"/><path d="M800 210 L800 620 M200 700 L800 620 L1400 700" fill="none" stroke="#9a9aa5" stroke-width="4"/><text x="800" y="810" text-anchor="middle" font-family="sans-serif" font-size="40" fill="#6b6b75">sample image - no model</text></svg>`;
    return { bytes: Buffer.from(svg), mediaType: 'image/svg+xml' };
  }
}
