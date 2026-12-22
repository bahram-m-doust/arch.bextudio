import { KEY_LABELS, VALUE_LABELS, formatNumber, laborNoteOf } from './helpers.js';

/**
 * Tiny DOM builder. Text always goes in as a text node, never as HTML, so
 * nothing a user or a model wrote can run as markup.
 *   h('button', { class: 'btn', onclick: save }, 'ذخیره')
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'multiple') el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function mount(target, ...children) {
  target.replaceChildren();
  append(target, children);
}

export const field = (label, control, error) => h('div', { class: 'field' }, h('label', { for: control.id }, label), control, error ? h('div', { class: 'field-error', role: 'alert' }, error) : null);
export const badge = (text, tone = '') => h('span', { class: `badge ${tone}` }, text);
export const alertBox = (text, tone = 'error') => h('div', { class: `alert ${tone}`, role: tone === 'error' ? 'alert' : 'status' }, text);

let uid = 0;
export const nextId = (prefix = 'f') => `${prefix}-${++uid}`;

/** Opens a modal dialog and resolves when it closes. `build(close)` returns the dialog's content. */
export function openDialog(title, build) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { 'aria-label': title });
    const close = (result) => { dialog.close(); dialog.remove(); resolve(result); };
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(undefined); });
    mount(dialog, h('div', { class: 'card-header' }, h('h2', { class: 'ds-h2' }, title), h('button', { class: 'btn ghost small', type: 'button', onclick: () => close(undefined) }, 'بستن')), h('div', { class: 'card-body' }, build(close)));
    document.body.append(dialog);
    dialog.showModal();
  });
}

const label = (key) => KEY_LABELS[key] ?? key;
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function scalar(value) {
  if (typeof value === 'boolean') return value ? 'بله' : 'خیر';
  if (typeof value === 'number') return formatNumber(value);
  if (value === null || value === undefined || value === '') return '—';
  return VALUE_LABELS[value] ?? String(value);
}

/** Renders any JSON value from a phase output as readable, labelled content. */
export function renderValue(value, depth = 0) {
  if (Array.isArray(value)) {
    if (value.length === 0) return h('span', { class: 'muted' }, 'ندارد');
    if (value.every((v) => !isPlain(v) && !Array.isArray(v))) {
      return depth > 0 && value.every((v) => String(v).length < 24)
        ? h('span', {}, value.map(scalar).join('، '))
        : h('ul', { class: 'stack-sm' }, value.map((v) => h('li', {}, scalar(v))));
    }
    return h('div', { class: 'items' }, value.map((v) => h('div', { class: 'item' }, renderValue(v, depth + 1))));
  }
  if (isPlain(value)) {
    return h('dl', { class: 'kv' }, Object.entries(value).flatMap(([key, inner]) => [h('dt', {}, label(key)), h('dd', {}, renderValue(inner, depth + 1))]));
  }
  return h('span', {}, scalar(value));
}

/** Sections for the top level of an output: one heading per key. */
export function renderOutput(data, skip = []) {
  if (!isPlain(data)) return renderValue(data);
  return h('div', { class: 'stack' }, Object.entries(data).filter(([key]) => !skip.includes(key)).map(([key, inner]) =>
    h('section', { class: 'stack-sm' }, h('h3', { class: 'ds-h3' }, label(key)), isPlain(inner) || Array.isArray(inner) ? renderValue(inner) : h('p', { class: 'prose' }, scalar(inner)))));
}

export function takeoffTable(takeoff) {
  const money = (n) => formatNumber(Math.round(n));
  const note = laborNoteOf(takeoff);
  // A client gets the quantities without the rate and amount of each row.
  const priced = takeoff.rows.some((r) => r.rate !== undefined);
  return h('div', { class: 'stack-sm' },
    h('div', { class: 'row' }, h('strong', { class: 'ds-h3' }, `جمع برآورد: ${money(takeoff.total)} تومان`), badge('محاسبه با کد', 'info')),
    note ? h('p', { class: 'ds-caption' }, note) : null,
    h('p', { class: 'ds-caption' }, 'نرخ‌ها نمونه‌اند و قیمت بازار نیستند.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['کد', 'شرح', 'واحد', 'خالص', 'با پرت', ...(priced ? ['نرخ', 'مبلغ'] : [])].map((t, i) => h('th', { class: i > 2 ? 'end' : '' }, t)))),
      h('tbody', {}, takeoff.rows.map((r) => h('tr', {},
        h('td', { class: 'ds-mono' }, r.id), h('td', {}, r.name), h('td', {}, r.unit),
        h('td', { class: 'end num' }, formatNumber(r.net)), h('td', { class: 'end num' }, formatNumber(r.qty)),
        priced ? [h('td', { class: 'end num' }, money(r.rate)), h('td', { class: 'end num' }, money(r.amount))] : null))))));
}
