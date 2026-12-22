import { isJwtExpired } from './helpers.js';

/**
 * The API file: every request to the backend goes through here.
 *
 *  - The access token lives in memory only (never localStorage): after a
 *    reload the session is restored from the httpOnly refresh cookie.
 *  - Each call gets `Authorization: Bearer <token>` and sends cookies.
 *  - A token about to expire is refreshed before the call; a 401 for a token
 *    reason triggers one refresh and one retry. Parallel calls share a single
 *    refresh, because a refresh token works only once.
 *  - The envelope { success, data, error, meta } is unwrapped: a call resolves
 *    with { data, meta, message } or throws ApiError.
 */

const config = window.__APP_CONFIG__;

export class ApiError extends Error {
  constructor({ message, statusCode, code, details = [], requestId = null }) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
  /** field -> first message, for showing errors under form inputs. */
  get fieldErrors() {
    const out = {};
    for (const d of this.details) if (d.field && !(d.field in out)) out[d.field] = d.message;
    return out;
  }
}

const MESSAGES = {
  NETWORK_ERROR: 'ارتباط با سرور برقرار نشد.', TIMEOUT: 'سرور دیر پاسخ داد.', INVALID_CREDENTIALS: 'ایمیل یا رمز عبور درست نیست.',
  TOO_MANY_REQUESTS: 'تعداد درخواست‌ها زیاد است؛ کمی بعد دوباره تلاش کنید.', VALIDATION_ERROR: 'ورودی‌ها را بررسی کنید.', FORBIDDEN_ROLE: 'نقش شما اجازهٔ این کار را ندارد.',
  PHASE_LOCKED: 'مرحله‌های قبلی هنوز کامل نشده‌اند.', OUTPUT_STALE: 'ورودی این خروجی عوض شده است؛ مرحله را دوباره اجرا کنید.', BRAND_KNOWLEDGE_EMPTY: 'دانش این برند خالی است؛ اول دانش برند را وارد کنید.',
  OPEN_BLOCKERS: 'هنوز مانع باز هست؛ اول هر مانع را ببندید یا شرط پیش از ساخت کنید.', REASON_REQUIRED: 'دلیل را بنویسید.',
  CONFIRM_REQUIRED: 'این گیت قبلاً تصمیم دارد. صفحه را تازه کنید و دوباره تصمیم بگیرید.', ALREADY_DECIDED: 'همین تصمیم قبلاً ثبت شده است؛ صفحه را تازه کنید.',
  NOTHING_TO_UNDO: 'تصمیمی برای برگرداندن نیست.', NOT_YOUR_DECISION: 'فقط کسی که این تصمیم را گرفته می‌تواند آن را برگرداند؛ شما می‌توانید با نوشتن دلیل عوضش کنید.',
  UNDO_EXPIRED: 'مراحل بعدی روی این تصمیم ساخته شده‌اند و دیگر برنمی‌گردد؛ می‌توانید با نوشتن دلیل عوضش کنید.',
  BRIEF_EMPTY: 'اول بریف پروژه را بنویسید.', CONTEXT_TOO_LARGE: 'دانش برند از سقف متن مدل بزرگ‌تر است؛ چیزی ارسال نشد.', SKILL_DISABLED: 'Skill این مرحله غیرفعال است.',
  LLM_AUTH: 'OpenRouter کلید API را نپذیرفت؛ OPENROUTER_API_KEY را بررسی کنید.', LLM_CREDIT: 'اعتبار حساب OpenRouter تمام شده است.', LLM_MODEL: 'OpenRouter این مدل را نمی‌شناسد؛ OPENROUTER_MODEL را بررسی کنید.',
  LLM_RATE_LIMIT: 'OpenRouter درخواست‌ها را محدود کرده است؛ کمی بعد تلاش کنید.', LLM_TIMEOUT: 'مدل دیر پاسخ داد.', LLM_UNREACHABLE: 'سرور به OpenRouter دسترسی ندارد.',
  LLM_NOT_JSON: 'مدل خروجی ساخت‌یافته نداد؛ دوباره اجرا کنید یا مدل دیگری انتخاب کنید.', LLM_INVALID_OUTPUT: 'خروجی مدل با قالب لازم نمی‌خواند؛ دوباره اجرا کنید.',
  IMAGES_DISABLED: 'تولید تصویر تنظیم نشده است؛ OPENROUTER_IMAGE_MODEL را در فایل env بگذارید.', IMAGE_MODEL: 'OpenRouter مدل تصویر را نپذیرفت؛ OPENROUTER_IMAGE_MODEL را بررسی کنید.',
  SLUG_TAKEN: 'این نشانی برند قبلاً استفاده شده است.', EMAIL_TAKEN: 'این ایمیل قبلاً ثبت شده است.', INTERNAL_ERROR: 'خطای داخلی سرور.',
};
/** Text safe to show a user for any thrown value. */
export const errorText = (error) => (error instanceof ApiError ? MESSAGES[error.code] ?? error.message : 'خطایی رخ داد. دوباره تلاش کنید.');

let accessToken = null;
let refreshing = null;
const listeners = new Set();
export const onSession = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
function publish(session) {
  accessToken = session?.accessToken ?? null;
  for (const listener of listeners) listener(session);
}

async function send(path, { method = 'GET', body, query, auth = true, timeoutMs } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? config.apiTimeoutMs);
  let response;
  try {
    response = await fetch(`${config.apiBaseUrl}${path}${query ? `?${query}` : ''}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'include', cache: 'no-store', signal: controller.signal,
    });
  } catch {
    const timedOut = controller.signal.aborted;
    throw new ApiError({ statusCode: 0, code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', message: timedOut ? 'Timeout' : 'Network error' });
  } finally {
    clearTimeout(timer);
  }
  let payload = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!payload || typeof payload.success !== 'boolean') {
    throw new ApiError({ statusCode: response.status, code: 'INVALID_RESPONSE', message: 'Unexpected response', requestId: response.headers.get('X-Request-Id') });
  }
  if (!payload.success) {
    throw new ApiError({ statusCode: payload.statusCode, code: payload.error.code, message: payload.message, details: payload.error.details, requestId: payload.meta.requestId });
  }
  return { data: payload.data, meta: payload.meta, message: payload.message };
}

/** Exchanges the refresh cookie for a session. Resolves with null when there is none. */
export function refreshSession() {
  refreshing ??= (async () => {
    try {
      const { data } = await send('/auth/refresh', { method: 'POST', auth: false });
      publish(data);
      return data;
    } catch (error) {
      if (error instanceof ApiError && (error.statusCode === 401 || error.statusCode === 403)) { publish(null); return null; }
      throw error; // network or server trouble: the session may still be valid
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

const TOKEN_CODES = new Set(['TOKEN_EXPIRED', 'TOKEN_INVALID', 'TOKEN_MISSING']);

export async function request(path, options = {}) {
  const needsAuth = options.auth !== false;
  if (needsAuth && accessToken && isJwtExpired(accessToken)) await refreshSession();
  try {
    return await send(path, options);
  } catch (error) {
    if (!(needsAuth && error instanceof ApiError && error.statusCode === 401 && TOKEN_CODES.has(error.code))) throw error;
    if (!(await refreshSession())) throw error;
    return send(path, options); // one retry, never a loop
  }
}

/** Fetches a protected file (an etude image) and returns an object URL for an <img>. */
export async function fetchObjectUrl(path) {
  if (accessToken && isJwtExpired(accessToken)) await refreshSession();
  const response = await fetch(`${config.apiBaseUrl}${path}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, credentials: 'include' });
  if (!response.ok) throw new ApiError({ statusCode: response.status, code: 'IMAGE_UNAVAILABLE', message: 'Image unavailable' });
  return URL.createObjectURL(await response.blob());
}

export const api = {
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
  delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
  /** GET a list endpoint: items plus their pagination. */
  async list(path, query) {
    const { data, meta } = await request(path, { method: 'GET', query });
    return { items: data, pagination: meta.pagination, meta };
  },
};

export const auth = {
  async login(email, password, brandSlug) {
    const { data } = await send('/auth/login', { method: 'POST', auth: false, body: { email, password, ...(brandSlug ? { brandSlug } : {}) } });
    publish(data);
    return data;
  },
  restore: refreshSession,
  async logout() {
    try { await send('/auth/logout', { method: 'POST', auth: false }); } finally { publish(null); }
  },
  publicBrand: (slug) => send(`/public/brands/${encodeURIComponent(slug)}`, { auth: false }).then((r) => r.data),
};
