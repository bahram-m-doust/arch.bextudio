import { api, errorText } from '../api.js';
import { alertBox, badge, field, h, mount, nextId, openDialog } from '../dom.js';
import { formatDate, formatNumber, torobSearchUrl } from '../helpers.js';

/**
 * Admin page: the dollar rate and every unit rate behind the estimates.
 * A rate is either a sample (never checked against the market) or one the
 * admin entered with its source and the date it was checked.
 */
export async function pricingPage() {
  let data = (await api.get('/pricing')).data;
  const container = h('div', { class: 'stack' });
  let notice = null;
  const act = async (work) => { try { data = (await work()).data; notice = null; } catch (error) { notice = errorText(error); } draw(); };
  const toNumber = (text) => Number(String(text).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[,\s٬']/g, ''));
  const today = () => new Date().toISOString().slice(0, 10);

  function editUsd() {
    openDialog('نرخ دلار', (close) => {
      const toman = h('input', { class: 'input', id: nextId(), inputmode: 'numeric', value: data.usd ? String(data.usd.toman) : '' });
      const source = h('input', { class: 'input', id: nextId(), placeholder: 'مثلاً: صرافی X، ساعت ۱۱' });
      const error = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        try { data = (await api.patch('/pricing/usd', { toman: toNumber(toman.value), source: source.value })).data; close(); draw(); } catch (err) { mount(error, alertBox(errorText(err))); }
      } }, error, field('نرخ هر دلار به تومان', toman), field('منبع این نرخ', source), h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ثبت')));
    });
  }

  function editRate(rate) {
    openDialog(`قیمت روز: ${rate.name}`, (close) => {
      const value = h('input', { class: 'input', id: nextId(), inputmode: 'numeric', value: String(rate.rate) });
      const source = h('input', { class: 'input', id: nextId(), value: rate.source, placeholder: 'سایت، تأمین‌کننده یا شمارهٔ پیش‌فاکتور' });
      const date = h('input', { class: 'input', id: nextId(), type: 'date', value: rate.checkedAt ? rate.checkedAt.slice(0, 10) : today(), max: today() });
      const error = h('div', {});
      return h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        try { data = (await api.patch(`/pricing/rates/${rate.key}`, { rate: toNumber(value.value), source: source.value, checkedAt: date.value })).data; close(); draw(); } catch (err) { mount(error, alertBox(errorText(err))); }
      } }, error, h('p', { class: 'ds-caption' }, `نرخ نمونه: ${formatNumber(rate.sampleRate)} تومان برای هر ${rate.unit}`),
        field(`قیمت هر ${rate.unit} به تومان`, value), field('منبع قیمت', source), field('تاریخ بررسی', date), h('div', { class: 'row-end' }, h('button', { class: 'btn', type: 'submit' }, 'ثبت')));
    });
  }

  /** A plain link for the admin to compare by eye; nothing is read back from the site. */
  function torobLink(rate) {
    const href = torobSearchUrl(rate.key);
    return href ? h('div', { class: 'ds-caption' }, h('a', { href, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `جست‌وجوی ${rate.name} در ترب (برگهٔ تازه)` }, 'جست‌وجو در ترب')) : null;
  }

  function draw() {
    const verified = data.rates.filter((r) => r.verified).length;
    const usd = data.usd;
    mount(container,
      h('div', { class: 'page-header' }, h('div', { class: 'stack-sm' }, h('div', { class: 'ds-eyebrow' }, 'ادمین پلتفرم'), h('h1', { class: 'ds-h1' }, 'قیمت‌ها'),
        h('p', { class: 'muted' }, 'برآورد هر پروژه با همین نرخ‌ها حساب می‌شود و در خروجی می‌نویسد هر نرخ از کجا و چه تاریخی آمده است. برآوردهای ساخته‌شده عوض نمی‌شوند؛ برای قیمت روز، فاز «فضا» را دوباره اجرا کنید.'))),
      notice ? alertBox(notice) : null,
      h('div', { class: 'tiles' },
        h('div', { class: `tile ${usd && usd.ageDays <= 2 ? 'good' : 'attention'}` }, h('div', { class: 'mini-label' }, 'نرخ دلار'), h('div', { class: 'big' }, usd ? `${formatNumber(usd.toman)} تومان` : 'ثبت نشده'),
          h('div', { class: 'ds-caption' }, usd ? `منبع: ${usd.source} · ${formatDate(usd.at)} · ${usd.mode === 'auto' ? 'خودکار' : 'دستی'}${usd.ageDays > 2 ? ` · ${formatNumber(usd.ageDays)} روز پیش` : ''}` : 'بدون نرخ دلار، معادل دلاری برآورد محاسبه نمی‌شود.'),
          h('div', { class: 'row' }, h('button', { class: 'btn outline small', type: 'button', onclick: editUsd }, 'ثبت دستی'),
            data.auto.configured ? h('button', { class: 'btn small', type: 'button', onclick: () => act(() => api.post('/pricing/usd/refresh')) }, `خواندن از ${data.auto.source}`) : null),
          data.auto.configured ? null : h('div', { class: 'ds-caption' }, 'برای خواندن خودکار، USD_RATE_URL و USD_RATE_JSON_PATH را در فایل env بگذارید.')),
        h('div', { class: `tile ${verified === data.rates.length ? 'good' : 'attention'}` }, h('div', { class: 'mini-label' }, 'نرخ‌های واحد'), h('div', { class: 'big' }, `${formatNumber(verified)} از ${formatNumber(data.rates.length)} بررسی‌شده`),
          h('div', { class: 'ds-caption' }, `بقیه «نرخ نمونه» هستند: از نسخهٔ نمایشی آمده‌اند و با بازار سنجیده نشده‌اند. نرخ بررسی‌شده پس از ${formatNumber(data.maxAgeDays)} روز «قدیمی» علامت می‌خورد.`))),
      h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['قلم', 'واحد', 'نرخ (تومان)', 'وضعیت', 'منبع', 'تاریخ بررسی', ''].map((t, i) => h('th', { class: i === 2 ? 'end' : '' }, t)))),
        h('tbody', {}, data.rates.map((rate) => h('tr', {},
          h('td', {}, h('strong', {}, rate.name), torobLink(rate)), h('td', {}, rate.unit), h('td', { class: 'end num' }, formatNumber(rate.rate)),
          h('td', {}, !rate.verified ? badge('نرخ نمونه', 'warn') : rate.stale ? badge('قدیمی', 'warn') : badge('بررسی‌شده', 'ok')),
          h('td', {}, rate.source || '—'), h('td', {}, rate.checkedAt ? formatDate(rate.checkedAt) : '—'),
          h('td', {}, h('div', { class: 'row-end' }, h('button', { class: 'btn outline small', type: 'button', onclick: () => editRate(rate) }, 'ثبت قیمت روز'),
            rate.verified ? h('button', { class: 'btn outline small', type: 'button', onclick: () => act(() => api.delete(`/pricing/rates/${rate.key}`)) }, 'بازگشت به نمونه') : null)))))))));
  }
  draw();
  return container;
}
