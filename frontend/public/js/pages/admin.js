import { api, ApiError, errorText } from '../api.js';
import { alertBox, badge, field, h, mount, nextId, openDialog } from '../dom.js';
import { formatDate, formatNumber, ROLE_LABELS } from '../helpers.js';
import { listView } from './list.js';

const formError = (error) => (error instanceof ApiError && error.details.length ? error.details.map((d) => `${d.field ?? ''}: ${d.message}`).join(' · ') : errorText(error));

/** General skills: written once here, used by every brand. */
export async function skillsPage({ state }) {
  let skills = (await api.get('/skills')).data;
  const phases = state.system?.phases ?? [];
  const container = h('div', { class: 'stack' });

  function card(skill) {
    const phase = phases.find((p) => p.key === skill.phase);
    const instructions = h('textarea', { class: 'textarea tall', id: nextId(), value: skill.instructions });
    const enabled = h('input', { type: 'checkbox', id: nextId(), checked: skill.enabled });
    const message = h('div', {});
    const replace = (updated) => { skills = skills.map((s) => (s.id === updated.id ? updated : s)); draw(); };
    return h('details', { class: 'card' },
      h('summary', { class: 'card-header' },
        h('div', { class: 'stack-sm' }, h('h2', { class: 'ds-h3' }, skill.name), h('span', { class: 'ds-caption' }, `${skill.description} · فاز ${formatNumber(phase?.index ?? 0)}: ${phase?.title ?? skill.phase}`)),
        h('div', { class: 'row' }, badge(`نسخهٔ ${formatNumber(skill.version)}`), badge(skill.enabled ? 'فعال' : 'غیرفعال', skill.enabled ? 'ok' : 'bad'))),
      h('form', { class: 'card-body', onsubmit: async (event) => {
        event.preventDefault();
        try { replace((await api.patch(`/skills/${skill.id}`, { instructions: instructions.value, enabled: enabled.checked })).data); } catch (error) { mount(message, alertBox(formError(error))); }
      } },
        message,
        field('دستورالعمل (به‌عنوان system prompt برای همهٔ برندها)', instructions),
        h('div', { class: 'row' }, enabled, h('label', { for: enabled.id }, 'فعال')),
        h('p', { class: 'ds-caption' }, 'ذخیره، نسخه را بالا می‌برد و خروجی‌های ساخته‌شده با متن قبلی را در همهٔ پروژه‌ها کهنه می‌کند.'),
        h('div', { class: 'row-end' },
          h('button', { class: 'btn outline', type: 'button', onclick: async () => { try { replace((await api.post(`/skills/${skill.id}/reset`)).data); } catch (error) { mount(message, alertBox(errorText(error))); } } }, 'بازگشت به متن اولیه'),
          h('button', { class: 'btn', type: 'submit' }, 'ذخیره'))));
  }
  function draw() {
    mount(container,
      h('div', { class: 'page-header' }, h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'ادمین پلتفرم'), h('h1', { class: 'ds-h1' }, 'Skillهای عمومی'),
        h('p', { class: 'muted' }, 'این Skillها پیش‌فرض همهٔ برندها هستند. هر کدام در زمان اجرا کل دانش و دستورالعمل همان برند را می‌گیرد.'))),
      skills.map(card));
  }
  draw();
  return container;
}

export async function usersPage({ state }) {
  const isAdmin = state.user.role === 'admin';
  const brands = isAdmin ? (await api.list('/brands', 'limit=100')).items : [];
  const brandName = new Map(brands.map((b) => [b.id, b.name]));
  const message = h('div', {});

  const list = listView({
    path: '/users', searchLabel: 'جست‌وجو در نام و ایمیل', initialSort: { field: 'createdAt', direction: 'desc' },
    filters: [
      { field: 'role', label: 'همهٔ نقش‌ها', options: Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label })) },
      ...(brands.length ? [{ field: 'brandId', label: 'همهٔ برندها', options: brands.map((b) => ({ value: b.id, label: b.name })) }] : []),
    ],
    columns: [
      { key: 'name', label: 'نام', sortable: true, render: (r) => h('strong', {}, r.name) },
      { key: 'email', label: 'ایمیل', sortable: true, render: (r) => h('span', { class: 'ltr' }, r.email) },
      { key: 'role', label: 'نقش', render: (r) => ROLE_LABELS[r.role] ?? r.role },
      { key: 'brandId', label: 'برند', render: (r) => (r.brandId ? brandName.get(r.brandId) ?? state.brand?.name ?? '' : 'همهٔ برندها') },
      { key: 'isActive', label: 'وضعیت', render: (r) => badge(r.isActive ? 'فعال' : 'غیرفعال', r.isActive ? 'ok' : 'bad') },
      { key: 'createdAt', label: 'ساخته‌شده', sortable: true, render: (r) => formatDate(r.createdAt) },
      { key: 'actions', label: '', end: true, render: (r) => (r.id === state.user.id ? null : h('button', { class: 'btn ghost small', type: 'button', onclick: async () => {
        try { await api.patch(`/users/${r.id}`, { isActive: !r.isActive }); list.reload(); } catch (error) { mount(message, alertBox(errorText(error))); }
      } }, r.isActive ? 'غیرفعال کردن' : 'فعال کردن')) },
    ],
  });

  async function createUser() {
    const created = await openDialog('کاربر جدید', (close) => {
      const name = h('input', { class: 'input', id: nextId(), required: true });
      const email = h('input', { class: 'input ltr', id: nextId(), type: 'email', required: true, autocomplete: 'off' });
      const password = h('input', { class: 'input ltr', id: nextId(), type: 'password', required: true, minlength: '10', autocomplete: 'new-password' });
      const roles = Object.entries(ROLE_LABELS).filter(([value]) => isAdmin || value !== 'admin');
      const role = h('select', { class: 'select', id: nextId() }, roles.map(([value, label]) => h('option', { value, selected: value === 'designer' }, label)));
      const brand = h('select', { class: 'select', id: nextId() }, brands.map((b) => h('option', { value: b.id }, b.name)));
      const brandField = field('برند', brand);
      const sync = () => brandField.classList.toggle('hidden', role.value === 'admin');
      role.addEventListener('change', sync);
      const formMessage = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        try {
          await api.post('/users', { name: name.value, email: email.value, password: password.value, role: role.value, ...(isAdmin && role.value !== 'admin' ? { brandId: brand.value } : {}) });
          close(true);
        } catch (error) { mount(formMessage, alertBox(formError(error))); }
      } }, formMessage, field('نام', name), field('ایمیل', email), field('رمز عبور (دست‌کم ۱۰ نویسه)', password), field('نقش', role), isAdmin ? brandField : null,
        h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ساخت کاربر')));
    });
    if (created) list.reload();
  }

  return [
    h('div', { class: 'page-header' }, h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, isAdmin ? 'ادمین پلتفرم' : 'ادمین برند'), h('h1', { class: 'ds-h1' }, 'کاربران')),
      h('button', { class: 'btn', type: 'button', onclick: createUser }, 'کاربر جدید')),
    message,
    h('div', { class: 'card' }, list.element),
  ];
}
