import { api, ApiError, errorText } from '../api.js';
import { alertBox, badge, field, h, mount, nextId, openDialog } from '../dom.js';
import { formatDate, formatNumber } from '../helpers.js';
import { listView } from './list.js';

const TEXT_EXTENSIONS = ['md', 'markdown', 'txt', 'json', 'csv', 'yaml', 'yml', 'html', 'htm'];
const MAX_FILE_BYTES = 400_000;
const BATCH_CHARS = 1_500_000;

const formError = (error) => (error instanceof ApiError && error.details.length ? error.details.map((d) => `${d.field ?? ''}: ${d.message}`).join(' · ') : errorText(error));

export async function brandsPage({ navigate }) {
  const list = listView({
    path: '/brands', searchLabel: 'جست‌وجوی برند', initialSort: { field: 'name', direction: 'asc' }, emptyText: 'هنوز برندی ساخته نشده است.',
    onRowClick: (row) => navigate(`/brands/${row.id}`),
    columns: [
      { key: 'name', label: 'برند', sortable: true, render: (r) => h('strong', {}, r.name) },
      { key: 'slug', label: 'نشانی ورود', sortable: true, render: (r) => h('span', { class: 'ds-mono ltr' }, `/b/${r.slug}/login`) },
      { key: 'knowledgeDocs', label: 'سند دانش', end: true, render: (r) => formatNumber(r.knowledgeDocs) },
      { key: 'projects', label: 'پروژه', end: true, render: (r) => formatNumber(r.projects) },
      { key: 'updatedAt', label: 'آخرین تغییر', sortable: true, render: (r) => formatDate(r.updatedAt) },
    ],
  });

  async function createBrand() {
    const created = await openDialog('برند جدید', (close) => {
      const name = h('input', { class: 'input', id: nextId(), required: true });
      const slug = h('input', { class: 'input ltr', id: nextId(), required: true, placeholder: 'my-brand', pattern: '[a-z0-9]+(-[a-z0-9]+)*' });
      const primary = h('input', { class: 'input', id: nextId(), type: 'color', value: '#0891b2' });
      const message = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        try { close((await api.post('/brands', { name: name.value, slug: slug.value, primary: primary.value })).data); } catch (error) { mount(message, alertBox(formError(error))); }
      } }, message, field('نام برند', name), field('نشانی (حروف کوچک انگلیسی، عدد و خط تیره)', slug), field('رنگ اصلی', primary), h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ساخت برند')));
    });
    if (created) navigate(`/brands/${created.id}`);
  }

  return [
    h('div', { class: 'page-header' }, h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'ادمین پلتفرم'), h('h1', { class: 'ds-h1' }, 'برندها')), h('button', { class: 'btn', type: 'button', onclick: createBrand }, 'برند جدید')),
    h('div', { class: 'card' }, list.element),
  ];
}

export async function brandPage({ params, state, link }) {
  let brand = (await api.get(`/brands/${params.id}`)).data;
  const limit = state.system?.llm.maxContextChars ?? 400000;
  const header = h('div', {});
  const settingsMessage = h('div', {});
  const importMessage = h('div', {});

  const name = h('input', { class: 'input', id: nextId(), value: brand.name });
  const logoText = h('input', { class: 'input', id: nextId(), value: brand.theme.logoText });
  const primary = h('input', { class: 'input', id: nextId(), type: 'color', value: brand.theme.primary });
  const pluginName = h('input', { class: 'input ltr', id: nextId(), value: brand.pluginName, placeholder: 'brand-studio' });
  const instructions = h('textarea', { class: 'textarea', id: nextId(), value: brand.instructions, placeholder: 'قاعده‌هایی که همهٔ Skillها برای این برند باید رعایت کنند: لحن، بایدها و نبایدها، حدود ادعا' });

  function drawHeader() {
    const over = brand.knowledgeChars > limit;
    mount(header, h('div', { class: 'page-header' },
      h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'برند'), h('h1', { class: 'ds-h1' }, brand.name),
        h('div', { class: 'row' }, h('span', { class: 'ds-mono ltr' }, `${location.origin}/b/${brand.slug}/login`), badge(`${formatNumber(brand.knowledgeDocs)} سند · ${formatNumber(brand.knowledgeChars)} نویسه`, over ? 'bad' : 'info'))),
      state.user.role === 'admin' ? link('/brands', { class: 'btn outline' }, 'همهٔ برندها') : null),
      over ? alertBox(`دانش این برند از سقف ${formatNumber(limit)} نویسه بزرگ‌تر است. Skillها باید کل دانش را بخوانند، پس تا کوچک شدن دانش یا بالا بردن سقف، مرحله‌های مدل اجرا نمی‌شوند.`, 'warning') : null);
  }
  async function refreshBrand() { brand = (await api.get(`/brands/${brand.id}`)).data; drawHeader(); }

  const knowledge = listView({
    path: `/brands/${brand.id}/knowledge`, searchLabel: 'جست‌وجو در عنوان و منبع', initialSort: { field: 'createdAt', direction: 'asc' }, limit: 20,
    emptyText: 'هنوز دانشی وارد نشده است. بدون دانش برند، مرحله‌های مدل اجرا نمی‌شوند.',
    filters: [{ field: 'kind', label: 'همهٔ نوع‌ها', options: ['markdown', 'text', 'json', 'csv', 'yaml', 'html'].map((k) => ({ value: k, label: k })) }],
    columns: [
      { key: 'ref', label: 'شناسه', render: (r) => h('span', { class: 'ds-mono' }, r.ref) },
      { key: 'title', label: 'عنوان', sortable: true, render: (r) => h('span', { class: 'ltr' }, r.title) },
      { key: 'kind', label: 'نوع', render: (r) => badge(r.kind) },
      { key: 'chars', label: 'نویسه', sortable: true, end: true, render: (r) => formatNumber(r.chars) },
      { key: 'actions', label: '', end: true, render: (r) => h('div', { class: 'row-end' },
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => editDoc(r) }, 'مشاهده و ویرایش'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => removeDoc(r) }, 'حذف')) },
    ],
  });

  async function editDoc(row) {
    const doc = row ? (await api.get(`/brands/${brand.id}/knowledge/${row.id}`)).data : null;
    const saved = await openDialog(doc ? `سند ${doc.ref}` : 'سند دانش جدید', (close) => {
      const title = h('input', { class: 'input', id: nextId(), value: doc?.title ?? '', required: true });
      const source = h('input', { class: 'input', id: nextId(), value: doc?.source ?? '', placeholder: 'نام فایل یا سند مبدأ و صفحه' });
      const content = h('textarea', { class: 'textarea tall', id: nextId(), value: doc?.content ?? '', required: true });
      const message = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        try {
          const body = { title: title.value, source: source.value, content: content.value };
          if (doc) await api.patch(`/brands/${brand.id}/knowledge/${doc.id}`, body); else await api.post(`/brands/${brand.id}/knowledge`, body);
          close(true);
        } catch (error) { mount(message, alertBox(formError(error))); }
      } }, message, field('عنوان', title), field('منبع', source), field('متن', content), h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ذخیره')));
    });
    if (saved) { knowledge.reload(); refreshBrand(); }
  }

  async function removeDoc(row) {
    const ok = await openDialog('حذف سند دانش', (close) => h('div', { class: 'stack' },
      h('p', {}, `سند ${row.ref} («${row.title}») حذف شود؟ خروجی‌هایی که با آن ساخته شده‌اند کهنه می‌شوند.`),
      h('div', { class: 'row-end' }, h('button', { class: 'btn outline', type: 'button', onclick: () => close(false) }, 'انصراف'), h('button', { class: 'btn danger', type: 'button', onclick: () => close(true) }, 'حذف'))));
    if (!ok) return;
    try { await api.delete(`/brands/${brand.id}/knowledge/${row.id}`); knowledge.reload(); refreshBrand(); } catch (error) { mount(importMessage, alertBox(errorText(error))); }
  }

  /** Reads the chosen files in the browser and sends the text ones in batches. */
  async function importFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    mount(importMessage, h('p', { class: 'muted', role: 'status' }, `در حال خواندن ${formatNumber(files.length)} فایل…`));
    const entries = [];
    for (const file of files) {
      const path = file.webkitRelativePath || file.name;
      const extension = path.includes('.') ? path.split('.').pop().toLowerCase() : '';
      const readable = TEXT_EXTENSIONS.includes(extension) && file.size <= MAX_FILE_BYTES * 4;
      entries.push({ path, content: readable ? await file.text() : '' });
    }
    const imported = [];
    const skipped = [];
    try {
      let batch = [];
      let size = 0;
      const flush = async () => {
        if (!batch.length) return;
        const { data } = await api.post(`/brands/${brand.id}/knowledge/import`, { files: batch, ...(pluginName.value ? { pluginName: pluginName.value } : {}) }, { timeoutMs: 120000 });
        imported.push(...data.imported);
        skipped.push(...data.skipped);
        batch = [];
        size = 0;
      };
      for (const entry of entries) {
        if (batch.length >= 200 || size + entry.content.length > BATCH_CHARS) await flush();
        batch.push(entry);
        size += entry.content.length;
      }
      await flush();
      mount(importMessage, h('div', { class: `alert ${imported.length ? 'info' : 'warning'}` },
        h('strong', {}, `${formatNumber(imported.length)} سند وارد شد، ${formatNumber(skipped.length)} فایل کنار گذاشته شد.`),
        skipped.length ? h('details', {}, h('summary', {}, 'فایل‌های کنار گذاشته‌شده'), h('ul', { class: 'stack-sm' }, skipped.slice(0, 200).map((s) => h('li', {}, h('span', { class: 'ltr' }, s.path), ` — ${s.reason}`)))) : null));
    } catch (error) {
      mount(importMessage, alertBox(`${errorText(error)} (${formatNumber(imported.length)} سند پیش از خطا وارد شد.)`));
    }
    knowledge.reload();
    refreshBrand();
  }

  const folderInput = h('input', { type: 'file', class: 'sr-only', id: nextId(), multiple: true, webkitdirectory: true, onchange: (e) => { importFiles(e.target.files); e.target.value = ''; } });
  const filesInput = h('input', { type: 'file', class: 'sr-only', id: nextId(), multiple: true, accept: TEXT_EXTENSIONS.map((x) => `.${x}`).join(','), onchange: (e) => { importFiles(e.target.files); e.target.value = ''; } });

  drawHeader();
  return [
    header,
    h('div', { class: 'card' },
      h('div', { class: 'card-header' }, h('h2', { class: 'ds-h2' }, 'دانش برند'), h('div', { class: 'row' },
        folderInput, filesInput,
        h('label', { class: 'btn outline', for: folderInput.id }, 'ورود پوشه (مثلاً پوشهٔ پلاگین)'),
        h('label', { class: 'btn outline', for: filesInput.id }, 'ورود فایل متنی'),
        h('button', { class: 'btn', type: 'button', onclick: () => editDoc(null) }, 'سند جدید'))),
      h('div', { class: 'card-body' },
        h('p', { class: 'muted' }, 'هر Skill که دادهٔ برند می‌خواهد همهٔ این سندها را کامل می‌خواند. فایل‌های متنی (md، txt، json، csv، yaml، html) وارد می‌شوند؛ PDF، تصویر و فایل فشرده کنار گذاشته و گزارش می‌شوند.'),
        importMessage),
      knowledge.element),
    h('div', { class: 'card' },
      h('div', { class: 'card-header' }, h('h2', { class: 'ds-h2' }, 'تنظیمات برند')),
      h('form', { class: 'card-body', onsubmit: async (event) => {
        event.preventDefault();
        try {
          brand = (await api.patch(`/brands/${brand.id}`, { name: name.value, logoText: logoText.value, primary: primary.value, pluginName: pluginName.value, instructions: instructions.value })).data;
          drawHeader();
          mount(settingsMessage, alertBox('ذخیره شد.', 'info'));
        } catch (error) { mount(settingsMessage, alertBox(formError(error))); }
      } },
        settingsMessage,
        h('div', { class: 'grid-2' }, field('نام برند', name), field('متن لوگو در صفحهٔ ورود', logoText)),
        h('div', { class: 'grid-2' }, field('رنگ اصلی', primary), field('پلاگین متصل (نام پلاگین برند)', pluginName)),
        field('دستورالعمل اختصاصی برند برای همهٔ Skillها', instructions),
        h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ذخیره')))),
  ];
}
