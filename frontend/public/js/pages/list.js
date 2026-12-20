import { api, errorText } from '../api.js';
import { alertBox, h, mount } from '../dom.js';
import { buildListQuery, formatNumber } from '../helpers.js';

/**
 * A server-driven table: search, filters, sort by column and pagination all
 * become one list query. A response overtaken by a newer request is ignored.
 *
 * columns: [{ key, label, sortable?, end?, render(row) }]
 */
export function listView({ path, columns, initialSort, limit = 10, searchLabel, filters = [], emptyText = 'موردی پیدا نشد.', onRowClick }) {
  const state = { page: 1, limit, sort: initialSort, search: '', filterValues: {} };
  const body = h('div', {});
  const controls = h('div', { class: 'row' });
  let latest = 0;
  let timer = null;

  async function load() {
    const ticket = ++latest;
    const query = buildListQuery({
      page: state.page, limit: state.limit, sort: [state.sort], search: state.search,
      filters: Object.entries(state.filterValues).filter(([, v]) => v !== '').map(([field, value]) => ({ field, value })),
    });
    try {
      const { items, pagination } = await api.list(path, query);
      if (ticket === latest) draw(items, pagination);
    } catch (error) {
      if (ticket === latest) mount(body, h('div', { class: 'card-body' }, alertBox(errorText(error)), h('div', {}, h('button', { class: 'btn outline small', type: 'button', onclick: load }, 'تلاش دوباره'))));
    }
  }

  function draw(items, pagination) {
    const head = h('tr', {}, columns.map((col) => {
      if (!col.sortable) return h('th', { class: col.end ? 'end' : '' }, col.label);
      const active = state.sort.field === col.key;
      return h('th', { class: col.end ? 'end' : '', 'aria-sort': active ? (state.sort.direction === 'asc' ? 'ascending' : 'descending') : 'none' },
        h('button', { type: 'button', onclick: () => {
          state.sort = { field: col.key, direction: active && state.sort.direction === 'asc' ? 'desc' : 'asc' };
          state.page = 1;
          load();
        } }, `${col.label}${active ? (state.sort.direction === 'asc' ? ' ↑' : ' ↓') : ''}`));
    }));
    const rows = items.map((row) => h('tr', onRowClick ? { tabindex: '0', onclick: () => onRowClick(row), onkeydown: (e) => { if (e.key === 'Enter') onRowClick(row); } } : {}, columns.map((col) => h('td', { class: col.end ? 'end' : '' }, col.render(row)))));
    mount(body,
      h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, head), h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: String(columns.length), class: 'empty' }, emptyText))))),
      h('div', { class: 'pager' },
        h('span', { class: 'ds-caption' }, `${formatNumber(pagination.totalItems)} مورد · صفحهٔ ${formatNumber(pagination.page)} از ${formatNumber(Math.max(1, pagination.totalPages))}`),
        h('div', { class: 'row' },
          h('button', { class: 'btn outline small', type: 'button', disabled: !pagination.hasPreviousPage, onclick: () => { state.page -= 1; load(); } }, 'قبلی'),
          h('button', { class: 'btn outline small', type: 'button', disabled: !pagination.hasNextPage, onclick: () => { state.page += 1; load(); } }, 'بعدی'))));
  }

  if (searchLabel) {
    controls.append(h('input', { class: 'input', type: 'search', 'aria-label': searchLabel, placeholder: searchLabel, oninput: (event) => {
      clearTimeout(timer);
      const value = event.target.value;
      timer = setTimeout(() => { state.search = value; state.page = 1; load(); }, 300);
    } }));
  }
  for (const filter of filters) {
    controls.append(h('select', { class: 'select', 'aria-label': filter.label, onchange: (event) => { state.filterValues[filter.field] = event.target.value; state.page = 1; load(); } },
      h('option', { value: '' }, filter.label), filter.options.map((o) => h('option', { value: o.value }, o.label))));
  }
  mount(body, h('p', { class: 'empty', role: 'status' }, 'در حال بارگذاری…'));
  load();
  return { element: h('div', {}, controls.childElementCount ? h('div', { class: 'card-body' }, controls) : null, body), reload: load };
}
