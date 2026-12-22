import { api, ApiError, errorText } from '../api.js';
import { alertBox, badge, field, h, mount, nextId, openDialog } from '../dom.js';
import { renderPhase } from './views.js';
import { canUndoDecision, formatDate, formatNumber, hasDecision, openBlockersText, phaseStatusOf } from '../helpers.js';
import { listView } from './list.js';

const RUN_ROLES = ['admin', 'brand_admin', 'designer'];
const DECIDE_ROLES = ['admin', 'brand_admin', 'client'];
/** Running a phase waits for the model, so it gets a longer timeout than ordinary calls. */
const RUN_TIMEOUT_MS = 240_000;

export async function projectsPage({ state, navigate }) {
  const canCreate = RUN_ROLES.includes(state.user.role);
  const brands = state.user.role === 'admin' ? (await api.list('/brands', 'limit=100')).items : [];

  const list = listView({
    path: '/projects', searchLabel: 'جست‌وجو در نام و بریف', initialSort: { field: 'updatedAt', direction: 'desc' },
    emptyText: 'هنوز پروژه‌ای نیست.',
    filters: [
      { field: 'status', label: 'همهٔ وضعیت‌ها', options: [{ value: 'active', label: 'فعال' }, { value: 'archived', label: 'بایگانی' }] },
      ...(brands.length ? [{ field: 'brandId', label: 'همهٔ برندها', options: brands.map((b) => ({ value: b.id, label: b.name })) }] : []),
    ],
    onRowClick: (row) => navigate(`/projects/${row.id}`),
    columns: [
      { key: 'name', label: 'پروژه', sortable: true, render: (r) => h('strong', {}, r.name) },
      { key: 'brandName', label: 'برند', render: (r) => r.brandName },
      { key: 'progress', label: 'پیشرفت', render: (r) => {
        const bar = h('span', {});
        bar.style.width = `${Math.round((r.progress.finished / r.progress.total) * 100)}%`;
        return h('div', { class: 'stack-sm' }, h('div', { class: 'progress', role: 'img', 'aria-label': `${r.progress.finished} از ${r.progress.total} مرحله` }, bar),
          h('span', { class: 'ds-caption' }, `${formatNumber(r.progress.finished)} از ${formatNumber(r.progress.total)}${r.progress.stale ? ` · ${formatNumber(r.progress.stale)} کهنه` : ''}`),
          r.progress.openBlockers ? h('div', {}, badge(openBlockersText(r.progress.openBlockers), 'warn')) : null);
      } },
      { key: 'status', label: 'وضعیت', render: (r) => badge(r.status === 'active' ? 'فعال' : 'بایگانی', r.status === 'active' ? 'ok' : '') },
      { key: 'updatedAt', label: 'آخرین تغییر', sortable: true, render: (r) => formatDate(r.updatedAt) },
    ],
  });

  async function createProject() {
    const created = await openDialog('پروژهٔ جدید', (close) => {
      const name = h('input', { class: 'input', id: nextId(), required: true });
      const brand = h('select', { class: 'select', id: nextId() }, brands.map((b) => h('option', { value: b.id }, b.name)));
      const message = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        try {
          const { data } = await api.post('/projects', { name: name.value, ...(brands.length ? { brandId: brand.value } : {}) });
          close(data);
        } catch (error) {
          const fields = error instanceof ApiError ? Object.entries(error.fieldErrors).map(([f, m]) => `${f}: ${m}`).join(' · ') : '';
          mount(message, alertBox(fields || errorText(error)));
        }
      } }, message, field('نام پروژه', name), brands.length ? field('برند', brand) : null, h('p', { class: 'ds-caption' }, 'پس از ساخت، فرم بریف پروژه باز می‌شود.'), h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ساخت پروژه')));
    });
    if (created) navigate(`/projects/${created.id}`);
  }

  return [
    h('div', { class: 'page-header' },
      h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'فضای کار'), h('h1', { class: 'ds-h1' }, 'پروژه‌ها')),
      canCreate ? (state.user.role === 'admin' && brands.length === 0
        ? h('span', { class: 'muted' }, 'اول یک برند بسازید.')
        : h('button', { class: 'btn', type: 'button', onclick: createProject }, 'پروژهٔ جدید')) : null),
    h('div', { class: 'card' }, list.element),
  ];
}

export async function projectPage({ params, state, link }) {
  let project = (await api.get(`/projects/${params.id}`)).data;
  const system = state.system ?? (await api.get('/system')).data;
  const canRun = RUN_ROLES.includes(state.user.role);
  const canDecide = DECIDE_ROLES.includes(state.user.role);
  // A client's answer has no phase numbers, no gate numbers and no studio notes, so those lines are not drawn.
  const forClient = state.user.role === 'client';
  const briefIncomplete = () => project.briefCompleteness.missingRequired.length > 0;
  const firstOpen = () => (project.phases.find((p) => p.status === 'ready' || p.status === 'stale' || p.status === 'rejected') ?? project.phases.find((p) => p.status === 'done' && hasDecision(p)) ?? project.phases[0]).key;
  // "form" is the brief tab; the rest are phase keys.
  let selected = canRun && briefIncomplete() ? 'form' : firstOpen();
  let busy = false;
  let notice = null;
  const container = h('div', { class: 'stack' });

  async function act(work, after) {
    if (busy) return;
    busy = true;
    notice = null;
    draw();
    try {
      project = (await work()).data;
      if (after) after();
    } catch (error) {
      notice = { tone: 'error', text: errorText(error) + (error instanceof ApiError && error.code === 'PHASE_LOCKED' ? ` ${error.message}` : '') };
    }
    busy = false;
    draw();
  }

  // ----- Brief form: rendered from the definition the API sends, so both sides always agree -----
  function briefForm() {
    const values = { ...project.briefForm };
    const readers = [];
    const control = (f) => {
      const id = nextId();
      const current = values[f.key];
      if (f.type === 'select') {
        const el = h('select', { class: 'select', id, disabled: !canRun }, h('option', { value: '' }, 'انتخاب کنید'), f.options.map((o) => h('option', { value: o.value, selected: current === o.value }, o.label)));
        readers.push(() => [f.key, el.value]);
        return { el, id };
      }
      if (f.type === 'multi') {
        const boxes = f.options.map((o) => ({ o, input: h('input', { type: 'checkbox', checked: Array.isArray(current) && current.includes(o.value), disabled: !canRun }) }));
        readers.push(() => [f.key, boxes.filter((b) => b.input.checked).map((b) => b.o.value)]);
        return { el: h('div', { class: 'options', role: 'group', 'aria-label': f.label }, boxes.map((b) => h('label', { class: 'option' }, b.input, b.o.label))), id: null };
      }
      if (f.type === 'bool') {
        const yes = h('input', { type: 'radio', name: id, checked: current === true, disabled: !canRun });
        const no = h('input', { type: 'radio', name: id, checked: current === false, disabled: !canRun });
        readers.push(() => [f.key, yes.checked ? true : no.checked ? false : '']);
        return { el: h('div', { class: 'options', role: 'radiogroup', 'aria-label': f.label }, h('label', { class: 'option' }, yes, 'دارد'), h('label', { class: 'option' }, no, 'ندارد')), id: null };
      }
      if (f.type === 'textarea') {
        const el = h('textarea', { class: 'textarea', id, value: current ?? '', disabled: !canRun });
        readers.push(() => [f.key, el.value]);
        return { el, id };
      }
      const el = h('input', { class: 'input', id, value: current ?? '', disabled: !canRun, inputmode: f.type === 'number' ? 'decimal' : null });
      readers.push(() => [f.key, f.type === 'number' && el.value.trim() !== '' ? el.value.trim() : el.value]);
      return { el: f.unit ? h('div', { class: 'input-unit' }, el, h('span', {}, f.unit)) : el, id };
    };

    const groups = system.briefForm.map((group) => h('div', { class: 'form-group' }, h('h3', { class: 'ds-h3' }, group.title),
      h('div', { class: 'form-grid' }, group.fields.map((f) => {
        const c = control(f);
        const labelText = [f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, '*') : null];
        return h('div', { class: `field ${f.wide || f.type === 'multi' ? 'wide' : ''}` }, c.id ? h('label', { for: c.id }, labelText) : h('div', { class: 'label' }, labelText), c.el, f.hint ? h('div', { class: 'hint' }, f.hint) : null);
      }))));

    const notes = h('textarea', { class: 'textarea', id: nextId(), value: project.brief, disabled: !canRun, placeholder: 'هر چیز دیگری که طراح باید بداند' });
    const answers = h('textarea', { class: 'textarea', id: nextId(), value: project.answers, disabled: !canRun, placeholder: 'پاسخ به پرسش‌هایی که مرحلهٔ «بریف و مجهولات» درآورده است' });
    const metrics = h('textarea', { class: 'textarea', id: nextId(), value: project.metrics, disabled: !canRun, placeholder: 'پس از رویداد: تعداد بازدید، مذاکره، درخواست پیگیری و مشاهدات' });
    const completeness = project.briefCompleteness;
    const save = () => act(() => api.patch(`/projects/${project.id}`, { briefForm: Object.fromEntries(readers.map((read) => read())), brief: notes.value, answers: answers.value, metrics: metrics.value }), () => {
      notice = briefIncomplete() ? { tone: 'warning', text: `ذخیره شد. هنوز این موارد ضروری خالی است: ${project.briefCompleteness.missingRequired.join('، ')}` } : { tone: 'info', text: 'ذخیره شد. می‌توانید از مرحلهٔ ۰ شروع کنید.' };
    });

    return h('div', { class: 'card' },
      h('div', { class: 'card-header' }, h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'فرم دریافت اطلاعات غرفه'), h('h2', { class: 'ds-h2' }, 'بریف پروژه'), h('p', { class: 'muted' }, 'هر Skill همین اطلاعات را می‌خواند. ابعاد، موقعیت و تجهیزات مستقیم وارد متره می‌شوند و مدل آن‌ها را تغییر نمی‌دهد.')),
        badge(completeness.missingRequired.length ? `${formatNumber(completeness.missingRequired.length)} مورد ضروری خالی` : 'موارد ضروری کامل است', completeness.missingRequired.length ? 'warn' : 'ok')),
      h('div', { class: 'card-body' },
        notice ? alertBox(notice.text, notice.tone) : null,
        groups,
        h('div', { class: 'form-group' }, h('h3', { class: 'ds-h3' }, 'توضیحات و پیگیری'), h('div', { class: 'form-grid' },
          h('div', { class: 'field wide' }, h('label', { for: notes.id }, 'توضیحات تکمیلی'), notes),
          h('div', { class: 'field wide' }, h('label', { for: answers.id }, 'پاسخ به مجهولات'), answers),
          h('div', { class: 'field wide' }, h('label', { for: metrics.id }, 'سنجه‌ها و مشاهدات پس از رویداد'), metrics))),
        canRun ? h('div', { class: 'sticky-actions' }, h('span', { class: 'ds-caption' }, 'تغییر بریف، خروجی‌های ساخته‌شده را «نیازمند اجرای دوباره» می‌کند.'), h('button', { class: 'btn', type: 'button', disabled: busy, onclick: save }, busy ? 'در حال ذخیره…' : 'ذخیرهٔ بریف')) : null));
  }

  /** Asks before a rejection or a changed decision: what becomes stale, and the reason. Resolves with the reason, or nothing. */
  async function askReason(phase, approve) {
    let impact;
    try {
      impact = (await api.get(`/projects/${project.id}/phases/${phase.key}/decision/impact`)).data;
    } catch (error) {
      notice = { tone: 'error', text: errorText(error) };
      draw();
      return undefined;
    }
    return openDialog(approve ? `تأیید دوبارهٔ «${phase.title}»` : `رد «${phase.title}»`, (close) => {
      const reason = h('textarea', { class: 'textarea', id: nextId(), required: true, maxlength: 2000 });
      const message = h('div', {});
      return h('form', { class: 'stack', novalidate: true, onsubmit: (event) => {
        event.preventDefault();
        if (reason.value.trim()) return close(reason.value.trim());
        mount(message, alertBox('دلیل را بنویسید.'));
        return reason.focus();
      } },
      impact.stale.length
        ? h('div', { class: 'alert warning' }, h('strong', {}, `${formatNumber(impact.stale.length)} خروجی قدیمی می‌شود و باید دوباره اجرا شود:`), h('ul', { class: 'stack-sm' }, impact.stale.map((s) => h('li', {}, s.title))))
        : h('p', { class: 'muted' }, 'هیچ خروجی دیگری قدیمی نمی‌شود.'),
      message, field('دلیل (اجباری)', reason),
      h('div', { class: 'row-end' }, h('button', { class: 'btn outline', type: 'button', onclick: () => close(undefined) }, 'انصراف'), h('button', { class: approve ? 'btn' : 'btn danger', type: 'submit' }, approve ? 'تأیید می‌کنم' : 'رد می‌کنم')));
    });
  }

  function phasePanel(phase) {
    const openBlockers = project.progress.openBlockers;
    const gateBlocked = phase.key === 'docs' && openBlockers > 0;
    const label = phaseStatusOf(phase, openBlockers);
    const out = phase.output;
    const actions = [];
    if (canRun && phase.status !== 'locked') {
      actions.push(h('button', { class: out && phase.status !== 'stale' && phase.status !== 'rejected' ? 'btn outline' : 'btn', type: 'button', disabled: busy,
        onclick: () => act(() => api.post(`/projects/${project.id}/phases/${phase.key}/run`, undefined, { timeoutMs: RUN_TIMEOUT_MS })) },
        busy ? 'در حال اجرا…' : out ? 'اجرای دوباره' : 'اجرا'));
    }
    let gate = null;
    if (hasDecision(phase) && out && (phase.status === 'done' || phase.status === 'approved' || phase.status === 'rejected')) {
      const decided = phase.status !== 'done';
      const note = h('input', { class: 'input', id: nextId(), disabled: busy, placeholder: 'یادداشت تصمیم (اختیاری)', 'aria-label': 'یادداشت تصمیم' });
      const send = (body) => act(() => api.post(`/projects/${project.id}/phases/${phase.key}/decision`, body), () => {
        const next = project.phases[phase.index + 1];
        if (body.approve && canRun && next && next.status === 'ready') selected = next.key;
      });
      const ask = async (approve) => {
        const reason = await askReason(phase, approve);
        if (reason) await send({ approve, note: reason, ...(decided ? { confirm: true } : {}) });
      };
      gate = h('div', { class: `tile ${phase.status === 'approved' && !gateBlocked ? 'good' : 'attention'}` },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${phase.gate ? `گیت ${formatNumber(phase.gate)}` : 'تصمیم'}: ${phase.status === 'approved' ? 'تأیید شده' : phase.status === 'rejected' ? 'رد شده' : forClient ? 'منتظر تصمیم' : 'منتظر تأیید انسان'}${gateBlocked ? `، با ${openBlockersText(openBlockers)}` : ''}`), decided && out.decidedAt ? h('span', { class: 'ds-caption' }, formatDate(out.decidedAt)) : null),
        decided && out.decisionNote ? h('p', {}, out.decisionNote) : null,
        canDecide ? h('div', { class: 'row' }, decided ? null : note,
          phase.status === 'approved' ? null : h('button', { class: 'btn', type: 'button', disabled: busy || gateBlocked, onclick: () => (decided ? ask(true) : send({ approve: true, note: note.value })) }, 'تأیید'),
          phase.status === 'rejected' ? null : h('button', { class: 'btn outline', type: 'button', disabled: busy, onclick: () => ask(false) }, 'رد…'),
          canUndoDecision(phase, project.phases, state.user.id) ? h('button', { class: 'btn ghost', type: 'button', disabled: busy, onclick: () => act(() => api.post(`/projects/${project.id}/phases/${phase.key}/decision/undo`)) }, 'برگرداندن این تصمیم') : null)
          : h('p', { class: 'ds-caption' }, 'تأیید این گیت با کارفرما یا ادمین برند است.'),
        gateBlocked ? h('p', { class: 'ds-caption' }, `تا مانع باز هست ${forClient ? 'این بخش' : 'این گیت'} تأیید نمی‌شود. طراح یا ادمین برند هر مانع را می‌بندد یا آن را شرط پیش از ساخت می‌کند.`) : null);
    }
    const resolveBlocker = (id, change) => act(() => api.patch(`/projects/${project.id}/blockers/${id}`, change));
    const ctx = { projectId: project.id, canRun, blockers: project.blockers, canResolve: canRun && !busy && phase.status !== 'stale', resolveBlocker, images: system.images, etudes: (project.phases.find((p) => p.key === 'identity')?.output?.data?.etudes ?? []).map((e) => String(e.title ?? '')), onProject: (next) => { project = next; draw(); } };
    return h('div', { class: 'card' },
      h('div', { class: 'card-header' },
        h('div', { class: 'stack-sm' }, forClient ? null : h('div', { class: 'ds-eyebrow' }, `فاز ${formatNumber(phase.index)} · ${phase.kind === 'ai' ? 'مدل، با کنترل کد' : 'محاسبه با کد'}`), h('h2', { class: 'ds-h2' }, phase.title), forClient ? null : h('p', { class: 'muted' }, phase.summary)),
        h('div', { class: 'row' }, badge(label.text, label.tone), actions)),
      h('div', { class: 'card-body' },
        notice ? alertBox(notice.text, notice.tone) : null,
        busy ? h('p', { class: 'muted', role: 'status' }, forClient ? 'در حال ثبت…' : phase.kind === 'ai' ? 'مدل در حال کار است؛ ممکن است تا چند دقیقه طول بکشد.' : 'در حال محاسبه…') : null,
        phase.status === 'locked' ? alertBox(forClient ? 'هنوز نوبت این بخش نرسیده است.' : `اول این‌ها کامل و تأیید شود: ${phase.blockedBy.join('، ')}`, 'info') : null,
        phase.status === 'stale' && out ? alertBox(forClient ? 'چیزی که این بخش به آن وابسته است عوض شده؛ طراح آن را دوباره می‌سازد.' : 'چیزی که این خروجی به آن وابسته است عوض شده. خروجی زیر قدیمی است؛ مرحله را دوباره اجرا کنید.', 'warning') : null,
        out?.warnings?.length ? h('div', { class: 'alert warning' }, h('strong', {}, 'نکته‌هایی که کد پیدا کرد'), h('ul', { class: 'stack-sm' }, out.warnings.map((w) => h('li', {}, w)))) : null,
        gate,
        out ? [renderPhase(phase.key, out.data, ctx), h('p', { class: 'ds-caption' }, `ساخته‌شده در ${formatDate(out.createdAt)}`, out.model ? [' · ', h('span', { class: 'ltr' }, out.model)] : null)]
          : phase.status !== 'locked' ? h('div', { class: 'empty' }, h('p', {}, forClient ? 'این بخش هنوز آماده نشده است.' : 'این مرحله هنوز اجرا نشده است.'), canRun ? h('p', { class: 'ds-caption' }, 'با دکمهٔ «اجرا» شروع کنید.') : null) : null));
  }

  function draw() {
    const { finished: done, openBlockers } = project.progress;
    const progress = h('span', {});
    progress.style.width = `${Math.round((done / project.phases.length) * 100)}%`;
    const step = (key, index, title, caption, tone) => h('button', { type: 'button', 'aria-current': key === selected ? 'true' : null, onclick: () => { selected = key; notice = null; draw(); } },
      h('span', { class: `phase-index ${tone}` }, index), h('span', { class: 'step-text' }, h('strong', {}, title), h('span', { class: 'ds-caption' }, caption)));
    mount(container,
      h('div', { class: 'page-header' },
        h('div', { class: 'stack-sm grow' }, h('div', { class: 'ds-eyebrow' }, project.brand?.name ?? ''), h('h1', { class: 'ds-h1' }, project.name),
          h('div', { class: 'row' }, h('div', { class: 'bar grow' }, progress), h('span', { class: 'ds-caption' }, `${formatNumber(done)} از ${formatNumber(project.phases.length)} مرحله`), openBlockers ? badge(openBlockersText(openBlockers), 'warn') : null)),
        link('/projects', { class: 'btn outline' }, 'همهٔ پروژه‌ها')),
      h('nav', { class: 'stepper', 'aria-label': 'مراحل پروژه' },
        step('form', '✎', 'بریف', briefIncomplete() ? 'ناقص' : 'کامل', briefIncomplete() ? 'stale' : 'done'),
        project.phases.map((p) => { const { text, step: tone } = phaseStatusOf(p, openBlockers); return step(p.key, forClient ? (tone === 'approved' || tone === 'done' ? '✓' : '•') : formatNumber(p.index), p.title, `${text}${p.gate ? ` · گیت ${formatNumber(p.gate)}` : ''}`, tone); })),
      selected === 'form' ? briefForm() : phasePanel(project.phases.find((p) => p.key === selected)));
  }

  draw();
  return container;
}
