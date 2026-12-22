import { api, errorText, fetchObjectUrl } from '../api.js';
import { alertBox, badge, h, mount, nextId, renderOutput, takeoffTable } from '../dom.js';
import { BLOCKER_OWNERS, formatDate, formatNumber, laborNoteOf, recommendedIdea, VALUE_LABELS } from '../helpers.js';
import { modelSection } from './model3d.js';

/**
 * One readable view per phase output. Each takes the output's data and returns
 * DOM. Anything a view does not know falls back to the generic renderer, so a
 * new field from the model is never hidden.
 */
const text = (value) => (value === undefined || value === null || value === '' ? '—' : String(value));
const para = (value) => h('p', { class: 'prose' }, text(value));
const laborNote = (t) => { const note = laborNoteOf(t); return note ? h('div', { class: 'ds-caption' }, note) : null; };
const mini = (label, value) => (value ? h('div', {}, h('div', { class: 'mini-label' }, label), h('p', {}, text(value))) : null);
const refs = (list) => (Array.isArray(list) && list.length ? h('div', { class: 'chips', title: 'ارجاع به سندهای دانش برند' }, list.map((r) => h('span', { class: 'chip' }, r))) : null);
const section = (title, ...children) => h('section', {}, h('div', { class: 'section-title' }, title), ...children);
const bar = (ratio, tone = '') => { const fill = h('span', {}); fill.style.width = `${Math.max(0, Math.min(100, Math.round(ratio * 100)))}%`; return h('div', { class: `bar ${tone}` }, fill); };
const list = (items) => h('ul', { class: 'stack-sm' }, (items ?? []).map((item) => h('li', {}, typeof item === 'string' ? item : JSON.stringify(item))));

function intake(data) {
  const k = data.knowledge ?? {};
  const b = data.brief ?? {};
  const usage = k.contextLimit ? (k.promptChars ?? k.totalChars) / k.contextLimit : 0;
  return h('div', { class: 'stack' },
    h('div', { class: 'tiles' },
      h('div', { class: `tile ${data.ready ? 'good' : 'attention'}` }, h('div', { class: 'mini-label' }, 'آمادگی شروع'), h('div', { class: 'big' }, data.ready ? 'آماده است' : 'کامل نیست'), h('div', { class: 'ds-caption' }, data.ready ? 'می‌توانید مرحلهٔ بریف را اجرا کنید' : 'موارد زیر را کامل کنید')),
      h('div', { class: `tile ${k.documents && usage <= 1 ? '' : 'attention'}` }, h('div', { class: 'mini-label' }, 'دانش برند'), h('div', { class: 'big' }, `${formatNumber(k.documents ?? 0)} سند`), !k.contextLimit ? null : [bar(usage, usage > 0.9 ? 'warn' : ''), h('div', { class: 'ds-caption' }, usage > 1 ? 'با بزرگ‌ترین Skill از سقف متن مدل بیشتر است' : `با بزرگ‌ترین Skill، ${formatNumber(Math.round(usage * 100))}٪ از سقف متن مدل`)]),
      h('div', { class: `tile ${b.missingRequired?.length ? 'attention' : ''}` }, h('div', { class: 'mini-label' }, 'فرم بریف'), h('div', { class: 'big' }, `${formatNumber(b.filled ?? 0)} از ${formatNumber(b.total ?? 0)}`), bar(b.total ? b.filled / b.total : 0), h('div', { class: 'ds-caption' }, b.missingRequired?.length ? `${formatNumber(b.missingRequired.length)} مورد ضروری خالی` : 'موارد ضروری کامل است'))),
    b.missingRequired?.length ? section('موارد ضروری خالی در فرم بریف', h('div', { class: 'chips' }, b.missingRequired.map((m) => h('span', { class: 'badge warn' }, m)))) : null,
    !data.documents ? null : h('details', { class: 'fold' }, h('summary', {}, `سندهای دانش برند که هر Skill کامل می‌خواند (${formatNumber((data.documents ?? []).length)})`),
      h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['شناسه', 'سند', 'نوع', 'نویسه'].map((t, i) => h('th', { class: i === 3 ? 'end' : '' }, t)))),
        h('tbody', {}, (data.documents ?? []).map((d) => h('tr', {}, h('td', { class: 'ds-mono' }, d.ref), h('td', { class: 'ltr' }, String(d.title).split('/').pop()), h('td', {}, d.kind), h('td', { class: 'end num' }, formatNumber(d.chars)))))))));
}

function brief(data) {
  return h('div', { class: 'stack' },
    section('مسئلهٔ طراحی', h('p', { class: 'lead' }, text(data.summary)), refs(data.brand_refs)),
    section(`پرسش‌هایی که باید پاسخ داده شود (${formatNumber((data.unknowns ?? []).length)})`,
      h('div', { class: 'cards-3' }, (data.unknowns ?? []).map((u, i) => h('div', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('strong', {}, text(u.question)), h('span', { class: 'chip' }, formatNumber(i + 1))),
        h('div', { class: 'panel-body' }, mini('چرا مهم است', u.why), mini('فرض تا رسیدن پاسخ', u.assumption))))),
      h('p', { class: 'ds-caption' }, 'پاسخ‌ها را در برگهٔ «بریف» در بخش «پاسخ به مجهولات» بنویسید.')),
    section('فرض‌ها', list(data.assumptions)));
}

const STAGES = [['pre', 'پیش از بازدید'], ['during', 'حین بازدید'], ['post', 'پس از بازدید']];
function experience(data) {
  const missing = data.coverage?.missing ?? [];
  return h('div', { class: 'stack' },
    section('مخاطبان', h('div', { class: 'cards-3' }, (data.audiences ?? []).map((a) => h('div', { class: 'tile' }, h('strong', {}, text(a.name)), h('p', {}, text(a.need)))))),
    section('سفر مخاطب',
      h('div', { class: 'row' }, ['physical', 'digital', 'phygital'].map((l) => h('span', { class: `badge layer-${l}` }, VALUE_LABELS[l])), missing.length ? badge(`کمبود: ${missing.join('، ')}`, 'warn') : !data.coverage ? null : badge('هر سه زمان و سه لایه پوشش داده شده', 'ok')),
      h('div', { class: 'cols-3' }, STAGES.map(([key, label]) => {
        const steps = (data.journey ?? []).filter((s) => s.stage === key);
        return h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('strong', {}, label)),
          h('div', { class: 'panel-body' }, steps.length ? steps.map((s) => h('div', { class: 'stack-sm' }, h('p', {}, text(s.step)),
            (s.touchpoints ?? []).map((t) => h('div', { class: 'touchpoint' },
              h('div', { class: 'row' }, h('strong', { class: 'grow' }, text(t.name)), h('span', { class: `badge layer-${t.layer}` }, VALUE_LABELS[t.layer] ?? text(t.layer))),
              h('p', {}, text(t.purpose)), t.fallback ? h('p', { class: 'ds-caption' }, `اگر کار نکرد: ${t.fallback}`) : null)))) : h('p', { class: 'muted' }, 'گامی تعریف نشده است')));
      }))),
    refs(data.brand_refs));
}

function ideas(data) {
  const critique = new Map((data.critique ?? []).map((c) => [String(c.idea).trim(), c]));
  const recommended = recommendedIdea(data.ideas ?? [], data.recommended);
  return h('div', { class: 'stack' },
    section('پیشنهاد شورا', h('p', { class: 'lead' }, text(data.recommended))),
    h('div', { class: 'cards-3' }, (data.ideas ?? []).map((idea, index) => {
      const c = critique.get(String(idea.title).trim()) ?? [...critique.values()].find((x) => String(x.idea).includes(String(idea.title)) || String(idea.title).includes(String(x.idea)));
      const chosen = index === recommended;
      return h('div', { class: `panel ${chosen ? 'chosen' : ''}` },
        h('div', { class: 'panel-head' }, h('div', { class: 'stack-sm' }, h('strong', { class: 'ds-h3' }, text(idea.title)), chosen ? badge('پیشنهاد شورا', 'info') : null), c?.score !== undefined ? h('span', { class: 'score', title: 'امتیاز از ۱۰' }, formatNumber(Number(c.score))) : null),
        h('div', { class: 'panel-body' }, mini('مفهوم', idea.concept), mini('تجربه', idea.experience), mini('ریسک‌ها', idea.risks), c ? mini('قوت', c.strengths) : null, c ? mini('ضعف', c.weaknesses) : null, refs(idea.brand_refs)));
    })));
}

const POSITION = { 1: 'یک بر', 2: 'دو بر', 3: 'سه بر', 4: 'جزیره' };
const DECISION = { include: ['لازم است', 'ok'], hold: ['در انتظار داده', 'warn'], exclude: ['لازم نیست', ''] };
const OWNER_FA = { identity: 'هویت', publication: 'نشر و چاپ', lobby: 'ارتباط با مخاطب هدف', social: 'شبکه‌های اجتماعی', news: 'خبر', campaign: 'کمپین', brand: 'برند', 'stand-manager': 'مدیر غرفه', 'experience-director': 'مدیر تجربه', 'spatial-designer': 'طراح فضا', 'technical-architect': 'معمار فنی', 'interaction-designer': 'طراح تعامل', 'service-ux-designer': 'طراح خدمت', 'production-planner': 'برنامه‌ریز تولید', 'wayfinding-designer': 'طراح راهنما', 'mep-lighting': 'تأسیسات و نور', 'brand-video-director': 'کارگردان ویدیو' };
const NEED_FA = { floor: 'سطح کف', surface: 'سطح نمایش یا دیوار', storage: 'انبار', power: 'برق', data: 'شبکه', water: 'آب' };

function items(data, ctx) {
  const programme = data.programme ?? [];
  const families = [...new Set(programme.map((i) => i.family))];
  const canDraw = ctx.canRun && ctx.images;
  const etude = h('select', { class: 'select', 'aria-label': 'ظاهر اقلام از کدام اتود گرفته شود' }, h('option', { value: '' }, ctx.etudes.length ? 'بدون اتود' : 'هنوز اتودی ساخته نشده'), ctx.etudes.map((name, i) => h('option', { value: String(i) }, `اتود ${formatNumber(i + 1)}: ${name}`)));
  const row = (item) => {
    const [label, tone] = DECISION[item.decision] ?? DECISION.hold;
    const drawable = item.decision === 'include' && item.owner.includes('identity');
    const needs = Object.keys(NEED_FA).filter((n) => item.space_need?.[n]);
    let picture = null;
    if (drawable) {
      const frame = h('div', { class: 'etude-image item-image' }, item.image ? 'در حال بارگذاری تصویر…' : 'تصویری ساخته نشده');
      if (item.image?.file) fetchObjectUrl(`/projects/${ctx.projectId}/images/${encodeURIComponent(item.image.file)}`).then((url) => mount(frame, h('img', { src: url, alt: `تصویر ${item.name_fa}` }))).catch(() => mount(frame, 'تصویر در دسترس نیست'));
      const message = h('div', {});
      const button = canDraw ? h('button', { class: 'btn outline small', type: 'button', onclick: async () => {
        button.disabled = true;
        button.textContent = 'در حال ساخت تصویر…';
        try { ctx.onProject((await api.post(`/projects/${ctx.projectId}/items/${item.id}/image`, { etude: etude.value === '' ? null : Number(etude.value) }, { timeoutMs: 240000 })).data); } catch (error) { mount(message, alertBox(errorText(error))); button.disabled = false; button.textContent = 'ساخت تصویر'; }
      } }, item.image ? 'ساخت دوبارهٔ تصویر' : 'ساخت تصویر') : null;
      picture = h('div', { class: 'stack-sm item-picture' }, frame, button, message);
    }
    return h('div', { class: `touchpoint item-row ${item.decision}` },
      h('div', { class: 'stack-sm grow' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, item.name_fa), badge(label, tone), h('span', { class: 'chip' }, item.level_fa), h('span', { class: 'chip' }, item.stage_fa)),
        h('p', { class: 'ds-caption' }, item.function_fa),
        item.reason ? h('p', {}, item.reason) : null,
        h('div', { class: 'chips' }, item.owner.map((o) => h('span', { class: `chip ${o === 'identity' ? 'layer-phygital' : ''}` }, `مالک: ${OWNER_FA[o] ?? o}`)), item.quantity ? h('span', { class: 'chip' }, `تعداد: ${item.quantity}`) : null, needs.map((n) => h('span', { class: 'chip layer-digital' }, NEED_FA[n])), item.condition_fa ? h('span', { class: 'chip' }, `شرط: ${item.condition_fa}`) : null),
        refs(item.brand_refs)),
      picture);
  };
  const c = data.counts ?? {};
  return h('div', { class: 'stack' },
    data.summary ? h('p', { class: 'lead' }, data.summary) : null,
    h('div', { class: 'tiles' },
      h('div', { class: 'tile good' }, h('div', { class: 'mini-label' }, 'لازم است'), h('div', { class: 'big' }, `${formatNumber(c.include ?? 0)} قلم`), h('div', { class: 'ds-caption' }, `از ${formatNumber(c.total ?? 0)} قلم فهرست مرجع استودیو`)),
      h('div', { class: `tile ${c.hold ? 'attention' : ''}` }, h('div', { class: 'mini-label' }, 'در انتظار داده یا تصمیم'), h('div', { class: 'big' }, `${formatNumber(c.hold ?? 0)} قلم`), h('div', { class: 'ds-caption' }, 'تا روشن شدن، وارد برنامه نمی‌شوند')),
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'اقلام هویتی برای طراحی'), h('div', { class: 'big' }, `${formatNumber((data.identityItems ?? []).length)} قلم`), h('div', { class: 'ds-caption' }, 'هدیه، یونیفرم، کارت، ظرف و مانند آن'))),
    section('آنچه چیدمان باید برایش جا بگذارد', h('div', { class: 'stack-sm' }, Object.keys(NEED_FA).filter((n) => (data.spaceNeeds?.[n] ?? []).length).map((n) => h('div', { class: 'row' }, h('span', { class: 'badge' }, `${NEED_FA[n]} · ${formatNumber(data.spaceNeeds[n].length)}`), h('span', { class: 'ds-caption grow' }, data.spaceNeeds[n].join('، ')))))),
    section('سهم هر مالک از اقلام لازم', h('div', { class: 'chips' }, Object.entries(data.byOwner ?? {}).sort((a, b) => b[1] - a[1]).map(([o, n]) => h('span', { class: 'chip' }, `${OWNER_FA[o] ?? o}: ${formatNumber(n)}`)))),
    ctx.canRun && (data.identityItems ?? []).length ? h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'تصویر اقلام هویتی'), !ctx.images ? h('p', { class: 'ds-caption' }, 'تولید تصویر خاموش است؛ OPENROUTER_IMAGE_MODEL را در فایل env سرور تنظیم کنید.') : h('div', { class: 'row' }, h('span', { class: 'ds-caption' }, 'ظاهر از:'), h('div', { class: 'grow' }, etude))) : null,
    families.map((family) => {
      const list = programme.filter((i) => i.family === family).sort((a, b) => ['include', 'hold', 'exclude'].indexOf(a.decision) - ['include', 'hold', 'exclude'].indexOf(b.decision));
      const included = list.filter((i) => i.decision === 'include').length;
      return h('details', { class: 'fold', open: included > 0 ? '' : null }, h('summary', {}, `${list[0].family_fa} · ${formatNumber(included)} از ${formatNumber(list.length)} لازم`), h('div', { class: 'panel-body' }, list.map(row)));
    }),
    !data.catalogue ? null : h('p', { class: 'ds-caption' }, `فهرست مرجع نسخهٔ ${data.catalogue?.version ?? ''}. ${(data.catalogue?.limits ?? [])[0] ? 'هیچ استاندارد بین‌المللی فهرست اجباری اقلام غرفه ندارد؛ این فهرست جمع‌بندی استودیو از منابع و تجربهٔ خودش است.' : ''}`));
}

const priceCounts = (p) => ({ verified: p.verified?.length ?? p.verifiedCount, sample: p.sample?.length ?? p.sampleCount });
function priceBasis(t) {
  const p = t.pricing;
  if (!p) return h('p', { class: 'ds-caption' }, 'این برآورد پیش از ثبت منبع قیمت‌ها ساخته شده است؛ برای دیدن منبع و معادل دلاری، فاز را دوباره اجرا کنید.');
  // A client gets how many prices are checked, not the prices.
  const verified = p.verified ?? [];
  const sample = p.sample ?? [];
  const { verified: verifiedCount, sample: sampleCount } = priceCounts(p);
  const share = t.total ? p.verifiedAmount / t.total : 0;
  return h('div', { class: 'stack-sm' },
    h('div', { class: 'tiles' },
      h('div', { class: `tile ${p.usd ? '' : 'attention'}` }, h('div', { class: 'mini-label' }, 'معادل دلاری'), h('div', { class: 'big num' }, p.totalUsd !== null ? `${formatNumber(p.totalUsd)} دلار` : 'محاسبه نشد'),
        h('div', { class: 'ds-caption' }, p.usd ? `هر دلار ${formatNumber(p.usd.toman)} تومان · منبع: ${p.usd.source} · ${formatDate(p.usd.at)}` : 'نرخ دلار ثبت نشده است.'), p.totalUsd !== null ? laborNote(t) : null),
      h('div', { class: `tile ${sampleCount ? 'attention' : 'good'}` }, h('div', { class: 'mini-label' }, 'پشتوانهٔ قیمت‌ها'), h('div', { class: 'big' }, `${formatNumber(verifiedCount)} نرخ بررسی‌شده، ${formatNumber(sampleCount)} نرخ نمونه`), p.verified ? bar(share, share < 0.5 ? 'warn' : '') : null,
        h('div', { class: 'ds-caption' }, `${p.verified ? `${formatNumber(Math.round(share * 100))}٪ مبلغ برآورد روی نرخ بررسی‌شده است · ` : ''}قیمت‌گذاری در ${formatDate(p.pricedAt)}`))),
    sample.length ? h('p', { class: 'ds-caption' }, `نرخ نمونه یعنی از نسخهٔ نمایشی آمده و با بازار سنجیده نشده است: ${sample.map((s) => s.name).join('، ')}.`) : null,
    verified.length ? h('details', { class: 'fold' }, h('summary', {}, `منبع و تاریخ نرخ‌های بررسی‌شده (${formatNumber(verified.length)})`), h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['قلم', 'نرخ (تومان)', 'منبع', 'تاریخ بررسی'].map((x, i) => h('th', { class: i === 1 ? 'end' : '' }, x)))),
      h('tbody', {}, verified.map((v) => h('tr', {}, h('td', {}, v.name), h('td', { class: 'end num' }, formatNumber(v.rate)), h('td', {}, v.source), h('td', {}, formatDate(v.checkedAt), v.stale ? ' · قدیمی' : ''))))))) : null);
}

function space(data, ctx) {
  const p = data.params ?? {};
  const t = data.takeoff;
  const zones = data.zones ?? [];
  const zoneTotal = zones.reduce((s, z) => s + (Number(z.area_sqm) || 0), 0);
  const groups = t ? Object.entries(t.byGroup ?? {}) : [];
  return h('div', { class: 'stack' },
    h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'ابعاد'), h('div', { class: 'big' }, `${formatNumber(p.width)} × ${formatNumber(p.depth)} متر`), h('div', { class: 'ds-caption' }, `ارتفاع ${formatNumber(p.height)} متر · ${POSITION[p.facades] ?? ''}`)),
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'مساحت'), h('div', { class: 'big' }, `${formatNumber(Math.round(p.width * p.depth))} مترمربع`), h('div', { class: 'ds-caption' }, `هدف: ${VALUE_LABELS[p.objective] ?? ''}`)),
      t ? h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'برآورد اولیه'), h('div', { class: 'big' }, `${formatNumber(Math.round(t.total / 1e6))} میلیون تومان`), h('div', { class: 'ds-caption' }, t.pricing ? `${formatNumber(priceCounts(t.pricing).verified)} نرخ بررسی‌شده، ${formatNumber(priceCounts(t.pricing).sample)} نرخ نمونه` : 'با نرخ‌های نمونه، نه قیمت بازار'), laborNote(t)) : null),
    data.fixedByBrief?.length ? h('p', { class: 'ds-caption' }, 'ابعاد، موقعیت و تجهیزات از فرم بریف آمده‌اند و مدل آن‌ها را تغییر نمی‌دهد.') : null,
    section('منطق چیدمان', h('p', { class: 'lead' }, text(data.rationale))),
    section('زون‌ها', h('div', { class: 'stack-sm' }, zones.map((z) => h('div', { class: 'touchpoint' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, text(z.name)), h('span', { class: 'num' }, `${formatNumber(Number(z.area_sqm))} مترمربع`)), bar(zoneTotal ? Number(z.area_sqm) / zoneTotal : 0), h('p', { class: 'ds-caption' }, text(z.purpose)))))),
    data.model ? section('مدل سه‌بعدی و پلان', modelSection(data, ctx)) : null,
    t ? section('متره و برآورد',
      h('div', { class: 'total-box' }, h('span', {}, 'جمع برآورد'), h('span', { class: 'big num' }, `${formatNumber(t.total)} تومان`), h('span', { class: 'ds-caption' }, 'محاسبه با کد'), laborNote(t)),
      priceBasis(t),
      h('div', { class: 'tiles' }, groups.map(([name, amount]) => h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, name), h('div', { class: 'num' }, `${formatNumber(amount)} تومان`), laborNote(t), bar(t.total ? amount / t.total : 0)))),
      h('details', { class: 'fold' }, h('summary', {}, `جدول کامل متره (${formatNumber(t.rows.length)} ردیف)`), takeoffTable(t))) : null);
}

function identity(data, ctx) {
  const canDraw = ctx.canRun && ctx.images;
  return h('div', { class: 'stack' },
    ctx.canRun && !ctx.images ? alertBox('تولید تصویر خاموش است. برای دیدن تصویر اتودها، OPENROUTER_IMAGE_MODEL را در فایل env سرور تنظیم کنید.', 'info') : null,
    h('div', { class: 'cards-3' }, (data.etudes ?? []).map((etude, index) => {
      const frame = h('div', { class: 'etude-image' }, etude.image ? 'در حال بارگذاری تصویر…' : 'هنوز تصویری ساخته نشده');
      if (etude.image?.file) {
        fetchObjectUrl(`/projects/${ctx.projectId}/images/${encodeURIComponent(etude.image.file)}`)
          .then((url) => mount(frame, h('img', { src: url, alt: `تصویر اتود ${etude.title ?? ''}` })))
          .catch(() => mount(frame, 'تصویر در دسترس نیست'));
      }
      const message = h('div', {});
      const button = canDraw ? h('button', { class: 'btn outline small', type: 'button', onclick: async () => {
        button.disabled = true;
        button.textContent = 'در حال ساخت تصویر…';
        try { ctx.onProject((await api.post(`/projects/${ctx.projectId}/etudes/${index}/image`, undefined, { timeoutMs: 240000 })).data); } catch (error) { mount(message, alertBox(errorText(error))); button.disabled = false; button.textContent = 'ساخت تصویر'; }
      } }, etude.image ? 'ساخت دوبارهٔ تصویر' : 'ساخت تصویر') : null;
      return h('div', { class: 'panel' }, frame,
        h('div', { class: 'panel-head' }, h('strong', { class: 'ds-h3' }, text(etude.title)), button),
        h('div', { class: 'panel-body' }, message, mini('حال‌وهوا', etude.mood), mini('متریال', etude.materials), mini('رنگ', etude.colors), mini('نور', etude.lighting),
          !etude.image_prompt ? null : h('details', {}, h('summary', { class: 'ds-caption' }, 'پرامپت تصویر'), h('p', { class: 'ltr ds-caption' }, text(etude.image_prompt)))));
    })),
    section('کنترل قواعد هویت بصری', h('div', { class: 'stack-sm' }, (data.rules_checked ?? []).map((r) => h('div', { class: 'touchpoint' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, text(r.rule)), badge(VALUE_LABELS[r.status] ?? text(r.status), r.status === 'respected' ? 'ok' : 'warn')), r.note ? h('p', { class: 'ds-caption' }, r.note) : null, refs(r.brand_refs))))));
}

function detail(data) {
  return h('div', { class: 'stack' },
    section('محتوای نقاط تماس', h('div', { class: 'cards-3' }, (data.content ?? []).map((c) => h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('strong', {}, text(c.touchpoint))), h('div', { class: 'panel-body' }, h('p', {}, text(c.copy))))))),
    section('سناریوی میزبان', h('div', { class: 'timeline' }, (data.host_scenario ?? []).map((s) => h('div', {}, h('strong', {}, text(s.moment)), h('p', {}, text(s.action)), s.line ? h('p', { class: 'muted' }, `«${s.line}»`) : null)))),
    data.equipment_notes ? section('یادداشت تجهیزات', para(data.equipment_notes)) : null);
}

const BLOCKER_BADGES = { open: ['باز', 'warn'], closed: ['بسته', 'ok'], condition: ['شرط پیش از ساخت', 'info'] };

/** One blocker of the review: what was decided about it, and for the designer the two ways to settle it. */
function blockerCard(blocker, ctx) {
  const [label, tone] = BLOCKER_BADGES[blocker.status];
  const form = () => {
    const note = h('input', { class: 'input', id: nextId(), placeholder: 'چطور رفع شد؟ (برای بستن اجباری)', 'aria-label': 'یادداشت مانع' });
    const owner = h('select', { class: 'select', id: nextId(), 'aria-label': 'مالک شرط' }, h('option', { value: '' }, 'مالک شرط'), Object.entries(BLOCKER_OWNERS).map(([value, name]) => h('option', { value }, name)));
    const message = h('div', {});
    // Checked here first, so a missing field does not redraw the page and lose what was typed.
    const missing = (control, error) => { mount(message, alertBox(error)); control.focus(); };
    return h('div', { class: 'stack-sm' }, message, h('div', { class: 'row' }, note,
      h('button', { class: 'btn small', type: 'button', onclick: () => (note.value.trim() ? ctx.resolveBlocker(blocker.id, { status: 'closed', note: note.value.trim() }) : missing(note, 'بنویسید این مانع چطور رفع شد.')) }, 'بستن مانع'),
      owner,
      h('button', { class: 'btn outline small', type: 'button', onclick: () => (owner.value ? ctx.resolveBlocker(blocker.id, { status: 'condition', owner: owner.value, note: note.value.trim() }) : missing(owner, 'مالک شرط را انتخاب کنید.')) }, 'شرط پیش از ساخت')));
  };
  return h('div', { class: 'touchpoint' },
    h('div', { class: 'row' }, h('strong', { class: 'grow' }, blocker.text), badge(label, tone)),
    blocker.owner ? h('p', { class: 'ds-caption' }, `مالک: ${BLOCKER_OWNERS[blocker.owner]}`) : null,
    blocker.note ? h('p', {}, blocker.note) : null,
    blocker.closedAt ? h('p', { class: 'ds-caption' }, formatDate(blocker.closedAt)) : null,
    blocker.status === 'open' && ctx.canResolve ? form() : null);
}

function docs(data, ctx) {
  const review = data.review ?? {};
  const s = data.schedule ?? {};
  return h('div', { class: 'stack' },
    section('نتیجهٔ بازبینی مستقل', h('p', { class: 'lead' }, text(review.verdict))),
    ctx.blockers.length ? section('مانع‌هایی که پیش از ساخت باید رفع شود', h('div', { class: 'stack-sm' }, ctx.blockers.map((b) => blockerCard(b, ctx)))) : h('div', {}, badge('مانعی ثبت نشده است', 'ok')),
    section('امتیاز معیارها (از ۵)', h('div', { class: 'stack-sm' }, (review.rubric ?? []).map((r) => h('div', { class: 'touchpoint' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, text(r.criterion)), h('span', { class: 'score' }, formatNumber(Number(r.score)))), bar(Number(r.score) / 5, Number(r.score) < 3 ? 'warn' : ''), h('p', { class: 'ds-caption' }, text(r.finding)))))),
    section('برنامهٔ ساخت (از متره)', h('div', { class: 'tiles' },
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'ساخت'), h('div', { class: 'big' }, `${formatNumber(s.fabricationPersonDays)} نفرروز`)),
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'نصب'), h('div', { class: 'big' }, `${formatNumber(s.installPersonDays)} نفرروز`)),
      h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'حمل'), h('div', { class: 'big' }, `${formatNumber(s.transportTrips)} سرویس`)),
      s.extraHosts ? h('div', { class: 'tile' }, h('div', { class: 'mini-label' }, 'میزبان اضافه'), h('div', { class: 'big' }, `${formatNumber(s.extraHosts)} نفر`)) : null)),
    data.takeoff ? h('details', { class: 'fold' }, h('summary', {}, 'جدول متره و برآورد'), takeoffTable(data.takeoff)) : null);
}

function build(data) {
  const groups = new Map();
  for (const item of data.checklist ?? []) groups.set(item.group, [...(groups.get(item.group) ?? []), item.item]);
  return h('div', { class: 'cards-3' }, [...groups].map(([name, items]) => h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('strong', {}, name), h('span', { class: 'chip' }, formatNumber(items.length))), h('div', { class: 'panel-body' }, h('ul', { class: 'checklist' }, items.map((i) => h('li', {}, i)))))));
}

function measure(data) {
  return h('div', { class: 'cards-3' }, (data.learnings ?? []).map((l) => h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('strong', {}, text(l.insight))), h('div', { class: 'panel-body' }, mini('شاهد', l.evidence), mini('ردیف پیشنهادی برای دانش برند', l.proposed_brand_row)))));
}

const VIEWS = { intake, brief, experience, ideas, items, space, identity, detail, docs, build, measure };

export function renderPhase(phaseKey, data, ctx) {
  try {
    const view = VIEWS[phaseKey];
    if (view && data && typeof data === 'object') return view(data, ctx);
  } catch (error) {
    console.error(error); // an unexpected shape falls back to the generic view below
  }
  return renderOutput(data, ['takeoff']);
}
