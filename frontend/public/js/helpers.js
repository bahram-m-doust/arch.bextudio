/** Pure helpers. No DOM, no network: unit-tested in frontend/test. */

/** Builds the list query the API understands (page, limit, sort, search, filter[field][op]). */
export function buildListQuery(params = {}) {
  const query = new URLSearchParams();
  if (params.page !== undefined) query.set('page', String(params.page));
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.sort?.length) query.set('sort', params.sort.map((s) => (s.direction === 'desc' ? `-${s.field}` : s.field)).join(','));
  const search = params.search?.trim();
  if (search) query.set('search', search);
  for (const filter of params.filters ?? []) {
    const values = (Array.isArray(filter.value) ? filter.value : [filter.value]).map((v) => (v instanceof Date ? v.toISOString() : String(v))).filter((v) => v !== '');
    if (values.length) query.append(`filter[${filter.field}][${filter.operator ?? 'eq'}]`, values.join(','));
  }
  return query.toString();
}

/** Payload of a JWT, unverified. Only for hints such as the expiry time. */
export function decodeJwt(token) {
  const part = String(token).split('.')[1];
  if (!part || String(token).split('.').length !== 3) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isJwtExpired(token, skewSeconds = 15, nowMs = Date.now()) {
  const payload = decodeJwt(token);
  return !payload || typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs + skewSeconds * 1000;
}

/** Only paths inside this app are accepted as a place to return to after sign-in. */
export function safeRedirectPath(target, fallback) {
  if (!target || typeof target !== 'string') return fallback;
  if (!target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\\]/.test(target)) return fallback;
  return target;
}

export function matchRoute(pattern, pathname) {
  const keys = [];
  const source = pattern.replace(/:[A-Za-z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; });
  const match = new RegExp(`^${source}/?$`).exec(pathname);
  if (!match) return null;
  const params = {};
  keys.forEach((key, i) => { params[key] = decodeURIComponent(match[i + 1]); });
  return params;
}

export const formatNumber = (value, fallback = '—') => (typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('fa-IR').format(value) : fallback);
export function formatDate(value, fallback = '—') {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** The note beside an amount. Empty for an estimate made before labour was separated: its amount includes labour. */
export const laborNoteOf = (takeoff) => (Array.isArray(takeoff?.labor) ? takeoff.laborNote ?? '' : '');

/**
 * What to search for, per equipment item: a word shops use, not our own label.
 * Only equipment has an entry, so only equipment gets a link.
 */
const TOROB_QUERIES = {
  tv: 'تلویزیون', tablet: 'تبلت', sound: 'اسپیکر', fridge: 'یخچال ویترینی', seating: 'میز و صندلی', counter: 'استند محصول',
  avatar: 'نمایشگر تبلیغاتی ایستاده', holo: 'هولوگرام سه بعدی', interactive: 'نمایشگر لمسی', wall: 'ویدیو وال', projection: 'ویدئو پروژکتور',
  ar: 'عینک واقعیت افزوده', kinetic: 'سازه متحرک نمایشگاهی', transparent: 'نمایشگر شفاف',
};
/** Address of a Torob search page for the admin to open. The app itself never requests it. */
export const torobSearchUrl = (key) => (Object.hasOwn(TOROB_QUERIES, key) ? `https://torob.com/search/?query=${encodeURIComponent(TOROB_QUERIES[key])}` : null);

export const ROLE_LABELS = { admin: 'ادمین پلتفرم', brand_admin: 'ادمین برند', designer: 'طراح', client: 'کارفرما' };
export const STATUS_LABELS = { locked: 'قفل', ready: 'آمادهٔ اجرا', stale: 'نیاز به اجرای دوباره', done: 'انجام‌شده', approved: 'تأییدشده', rejected: 'ردشده' };
export const STATUS_TONE = { locked: '', ready: 'info', stale: 'warn', done: 'info', approved: 'ok', rejected: 'bad' };
/** Who settles a condition before the build. Same keys and labels as BLOCKER_OWNERS in the API. */
export const BLOCKER_OWNERS = { manager: 'کارفرما', designer: 'طراح', brand_admin: 'ادمین برند', venue: 'سالن' };
export const openBlockersText = (count) => (count > 0 ? `${formatNumber(count)} مانع باز` : '');
/** Label and colour of a phase. A review with open blockers never reads as approved or done. */
export function phaseStatusOf(phase, openBlockers) {
  if (phase.key === 'docs' && openBlockers > 0 && (phase.status === 'approved' || phase.status === 'done')) return { text: openBlockersText(openBlockers), tone: 'warn', step: 'stale' };
  return { text: STATUS_LABELS[phase.status], tone: STATUS_TONE[phase.status], step: phase.status };
}

/** Whether a person approves or rejects this phase. A client is told only that, not the gate's number. */
export const hasDecision = (phase) => (phase.decision === undefined ? phase.gate !== null : phase.decision);
/** Whether to offer undo: my own decision, with an earlier state to return to, and no later output resting on it. */
export const canUndoDecision = (phase, phases, userId) => Boolean(phase.output?.previousDecisions?.length)
  && phase.output.decidedBy === userId && (phase.status === 'approved' || phase.status === 'rejected')
  && !phases.slice(phases.findIndex((p) => p.key === phase.key) + 1).some((p) => ['done', 'approved', 'rejected'].includes(p.status));

/** Persian labels for the keys that appear in phase outputs. Unknown keys are shown as they are. */
export const KEY_LABELS = {
  summary: 'خلاصه', unknowns: 'مجهولات', question: 'پرسش', why: 'چرا مهم است', assumption: 'فرض', assumptions: 'فرض‌ها', brand_refs: 'ارجاع به دانش برند',
  audiences: 'مخاطبان', name: 'نام', need: 'نیاز', journey: 'سفر مخاطب', stage: 'زمان', step: 'گام', touchpoints: 'نقاط تماس', layer: 'لایه', purpose: 'هدف', fallback: 'جایگزین',
  coverage: 'پوشش', stages: 'زمان‌ها', layers: 'لایه‌ها', missing: 'کمبود', ideas: 'ایده‌ها', title: 'عنوان', concept: 'مفهوم', experience: 'تجربه', risks: 'ریسک‌ها',
  critique: 'نقد', idea: 'ایده', strengths: 'قوت', weaknesses: 'ضعف', score: 'امتیاز', recommended: 'پیشنهاد', zones: 'زون‌ها', area_sqm: 'متراژ', rationale: 'دلیل', params: 'پارامترها',
  etudes: 'اتودها', mood: 'حال‌وهوا', materials: 'متریال', colors: 'رنگ', lighting: 'نور', image_prompt: 'پرامپت تصویر', rules_checked: 'قواعد هویت', rule: 'قاعده', status: 'وضعیت', note: 'یادداشت',
  content: 'محتوا', touchpoint: 'نقطهٔ تماس', copy: 'متن', host_scenario: 'سناریوی میزبان', moment: 'لحظه', action: 'کار', line: 'گفته', equipment_notes: 'یادداشت تجهیزات',
  review: 'بازبینی', rubric: 'معیارها', criterion: 'معیار', finding: 'یافته', blockers: 'مانع‌ها', verdict: 'نتیجه', schedule: 'برنامهٔ ساخت', fabricationPersonDays: 'نفرروز ساخت',
  installPersonDays: 'نفرروز نصب', transportTrips: 'سرویس حمل', extraHosts: 'میزبان اضافه (نفر)', laborNote: 'یادداشت دستمزد', checklist: 'چک‌لیست', group: 'گروه', item: 'مورد', learnings: 'آموخته‌ها', insight: 'آموخته', evidence: 'شاهد',
  proposed_brand_row: 'ردیف پیشنهادی دانش برند', brand: 'برند', documents: 'سندها', ref: 'شناسه', kind: 'نوع', chars: 'نویسه', totalChars: 'جمع نویسه‌ها', contextLimit: 'سقف متن', briefChars: 'طول بریف',
  width: 'عرض (متر)', depth: 'عمق (متر)', height: 'ارتفاع (متر)', objective: 'هدف', facades: 'ضلع باز', scenario: 'سناریوی پیشخوان', roof: 'سردر', wall: 'دیوار محصول',
  sampling: 'پذیرایی', registration: 'ثبت‌نام', vip_count: 'اتاق جلسه', taste_stations: 'ایستگاه تجربه', extra_hosts: 'میزبان اضافه', kit_cost: 'هزینهٔ بسته', waste_pct: 'درصد پرت', reserve_pct: 'درصد ذخیره',
};
export const VALUE_LABELS = { pre: 'پیش از بازدید', during: 'حین بازدید', post: 'پس از بازدید', physical: 'فیزیکی', digital: 'دیجیتال', phygital: 'فیجیتال', respected: 'رعایت شده', at_risk: 'در خطر', export: 'تجاری', consumer: 'مصرف‌کننده', original: 'اصلی', story: 'روایی', forum: 'میدانی' };

/**
 * Which idea the council's free text recommends: its index, or -1 when the text does not say so clearly.
 * A text that opens with one idea's name as a label ("name: why") recommends that idea, whatever else it compares.
 * Otherwise exactly one idea may be named.
 */
export function recommendedIdea(ideas, recommended) {
  const text = String(recommended ?? '').trim();
  const names = ideas.map((idea) => String(idea?.title ?? '').split('؛')[0].trim());
  const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = names.map((name, i) => (name && new RegExp(`^[«"'\\s]*${escaped(name)}[»"'\\s]*(?:[:؛–—]|\\s-\\s|\\.?$)`, 'u').test(text) ? i : -1)).filter((i) => i >= 0);
  if (label.length === 1) return label[0];
  // Longest name first, and whole words only: a name inside a longer name or word is not a mention.
  let rest = text;
  const found = [];
  for (const i of names.map((_, index) => index).sort((a, b) => names[b].length - names[a].length)) {
    if (!names[i]) continue;
    const mention = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(names[i])}(?![\\p{L}\\p{N}\\u200c])`, 'gu');
    if (!mention.test(rest)) continue;
    found.push(i);
    if (names.filter((name) => name === names[i]).length > 1) return -1;
    rest = rest.replace(mention, ' ');
  }
  return found.length === 1 ? found[0] : -1;
}
