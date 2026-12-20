import type { TakeoffParams } from './takeoff.ts';

/**
 * The structured project brief, modelled on the studio's booth information
 * form. One definition drives three things: the form the user fills in, the
 * brief text every skill reads, and the booth parameters the takeoff uses.
 */
export type FieldType = 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multi' | 'bool';
export interface BriefField { key: string; label: string; type: FieldType; required?: boolean; unit?: string; options?: Array<{ value: string; label: string }>; hint?: string; wide?: boolean }
export interface BriefGroup { key: string; title: string; fields: BriefField[] }

const opts = (...labels: string[]) => labels.map((label) => ({ value: label, label }));

export const BRIEF_FORM: BriefGroup[] = [
  { key: 'event', title: 'شرکت و نمایشگاه', fields: [
    { key: 'company', label: 'نام شرکت', type: 'text', required: true },
    { key: 'activity', label: 'نوع فعالیت', type: 'text' },
    { key: 'exhibition', label: 'عنوان نمایشگاه', type: 'text', required: true },
    { key: 'venue', label: 'مکان برگزاری', type: 'text' },
    { key: 'hall', label: 'سالن', type: 'text' },
    { key: 'opens', label: 'تاریخ افتتاحیه', type: 'text', hint: 'مثلاً ۱۴۰۶/۰۳/۱۲' },
    { key: 'closes', label: 'تاریخ اختتامیه', type: 'text' },
  ] },
  { key: 'goal', title: 'هدف و مخاطب', fields: [
    { key: 'objective', label: 'هدف اصلی غرفه', type: 'select', required: true, options: [{ value: 'export', label: 'مذاکرهٔ تجاری و جذب خریدار' }, { value: 'consumer', label: 'معرفی به مصرف‌کننده' }] },
    { key: 'audience', label: 'مخاطب اصلی', type: 'text', required: true, hint: 'مثلاً خریداران عمده و نمایندگان پخش' },
    { key: 'goals', label: 'انتظار از این حضور', type: 'textarea', wide: true, hint: 'چه چیزی باید در پایان نمایشگاه به دست آمده باشد' },
    { key: 'budget', label: 'سقف بودجه', type: 'text', hint: 'اگر مشخص است' },
  ] },
  { key: 'site', title: 'ابعاد و موقعیت غرفه', fields: [
    { key: 'length', label: 'طول', type: 'number', unit: 'متر', required: true },
    { key: 'width', label: 'عرض', type: 'number', unit: 'متر', required: true },
    { key: 'height_allowed', label: 'ارتفاع مجاز', type: 'number', unit: 'متر' },
    { key: 'position', label: 'موقعیت غرفه', type: 'select', required: true, options: [{ value: 'island', label: 'جزیره (چهار بر)' }, { value: 'three', label: 'سه بر' }, { value: 'two', label: 'دو بر' }, { value: 'one', label: 'یک بر' }, { value: 'l', label: 'L شکل' }] },
    { key: 'floors', label: 'تعداد طبقات', type: 'select', options: [{ value: '1', label: 'یک طبقه' }, { value: '2', label: 'دو طبقه' }] },
    { key: 'entry', label: 'ورود و خروج', type: 'select', options: opts('باز', 'نیمه‌محصور', 'محصور') },
    { key: 'has_column', label: 'ستون در غرفه هست', type: 'bool' },
    { key: 'has_power_box', label: 'جعبهٔ تأسیسات برقی هست', type: 'bool' },
  ] },
  { key: 'spaces', title: 'فضاهای مورد نیاز', fields: [
    { key: 'vip', label: 'بخش VIP', type: 'select', options: [{ value: 'none', label: 'ندارد' }, ...opts('باز', 'نیمه‌محصور', 'محصور')] },
    { key: 'conference_seats', label: 'صندلی میز کنفرانس', type: 'number', unit: 'نفر' },
    { key: 'lounge_sets', label: 'نیم‌ست مبل', type: 'number', unit: 'عدد' },
    { key: 'cip_tables', label: 'میز CIP', type: 'number', unit: 'عدد' },
    { key: 'info_desks', label: 'میز اطلاعات', type: 'number', unit: 'عدد' },
    { key: 'sample_stations', label: 'ایستگاه نمونهٔ محصول', type: 'number', unit: 'عدد' },
    { key: 'storage', label: 'انبار و آبدارخانه', type: 'select', options: [{ value: 'none', label: 'ندارد' }, { value: 'combined', label: 'با هم' }, { value: 'separate', label: 'جداگانه' }] },
  ] },
  { key: 'build', title: 'ساخت و متریال', fields: [
    { key: 'floor_type', label: 'نوع کف', type: 'select', options: opts('هم‌سطح با کف سالن', 'استیکر', 'پلکسی‌گلاس', 'موکت', 'کفپوش', 'پارکت', 'کف لایت') },
    { key: 'body_material', label: 'متریال بدنه', type: 'multi', options: opts('MDF روکش‌دار', 'مولتی استایل', 'یونولیت', 'چلنیوم', 'ستون پلاست') },
  ] },
  { key: 'display', title: 'نمایش محصول و گرافیک', fields: [
    { key: 'product_stands', label: 'استند محصول', type: 'number', unit: 'عدد' },
    { key: 'product_sizes', label: 'ابعاد و وزن محصولات', type: 'text', hint: 'حداقل و حداکثر' },
    { key: 'showcases', label: 'ویترین', type: 'number', unit: 'عدد' },
    { key: 'lightboxes', label: 'لایت‌باکس', type: 'number', unit: 'عدد' },
    { key: 'posters', label: 'پوستر', type: 'number', unit: 'عدد' },
  ] },
  { key: 'equipment', title: 'تجهیزات', fields: [
    { key: 'equipment', label: 'تجهیزات لازم', type: 'multi', wide: true, options: opts('LCD', 'ویدئو پروژکتور', 'DVD Player', 'یخچال', 'آبسردکن', 'صندلی Info', 'مانکن', 'گل طبیعی', 'گل مصنوعی') },
  ] },
];

const FIELDS: BriefField[] = BRIEF_FORM.flatMap((group) => group.fields);
export type BriefFormValues = Record<string, string | number | boolean | string[]>;

/** Keeps only known fields, with values of the right kind. Anything else is dropped. */
export function normalizeBriefForm(input: unknown): BriefFormValues {
  const raw = (input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const out: BriefFormValues = {};
  for (const field of FIELDS) {
    const value = raw[field.key];
    if (value === undefined || value === null || value === '') continue;
    if (field.type === 'number') {
      const n = typeof value === 'number' ? value : Number(String(value).replace(/[٫,]/g, '.').replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))));
      if (Number.isFinite(n) && n >= 0 && n <= 100000) out[field.key] = n;
    } else if (field.type === 'bool') {
      if (typeof value === 'boolean') out[field.key] = value;
    } else if (field.type === 'select') {
      if (typeof value === 'string' && field.options?.some((o) => o.value === value)) out[field.key] = value;
    } else if (field.type === 'multi') {
      const allowed = new Set(field.options?.map((o) => o.value));
      const list = (Array.isArray(value) ? value : []).filter((v): v is string => typeof v === 'string' && allowed.has(v));
      if (list.length) out[field.key] = [...new Set(list)];
    } else if (typeof value === 'string' && value.trim()) {
      out[field.key] = value.trim().slice(0, field.type === 'textarea' ? 4000 : 300);
    }
  }
  return out;
}

export function briefCompleteness(form: BriefFormValues): { filled: number; total: number; missingRequired: string[] } {
  const filled = FIELDS.filter((f) => form[f.key] !== undefined).length;
  return { filled, total: FIELDS.length, missingRequired: FIELDS.filter((f) => f.required && form[f.key] === undefined).map((f) => f.label) };
}

/** The brief as text, the way every skill reads it. Empty fields are listed as unknown, so the model does not fill them in. */
export function briefFormToText(form: BriefFormValues): string {
  if (Object.keys(form).length === 0) return '';
  const lines: string[] = [];
  for (const group of BRIEF_FORM) {
    lines.push(`#### ${group.title}`);
    for (const field of group.fields) {
      const value = form[field.key];
      let text: string;
      if (value === undefined) text = 'مشخص نشده';
      else if (field.type === 'bool') text = value ? 'بله' : 'خیر';
      else if (field.type === 'select') text = field.options?.find((o) => o.value === value)?.label ?? String(value);
      else if (Array.isArray(value)) text = value.join('، ');
      else text = `${value}${field.unit ? ` ${field.unit}` : ''}`;
      lines.push(`- ${field.label}: ${text}`);
    }
  }
  return lines.join('\n');
}

const FACADES: Record<string, 1 | 2 | 3 | 4> = { island: 4, three: 3, two: 2, l: 2, one: 1 };

/**
 * Booth parameters the form states as fact. They override whatever the model
 * proposes: a dimension the client gave is not the model's to change.
 */
export function takeoffFromBrief(form: BriefFormValues): { params: Partial<TakeoffParams>; notes: string[] } {
  const params: Partial<TakeoffParams> = {};
  const notes: string[] = [];
  const num = (key: string): number | undefined => (typeof form[key] === 'number' ? (form[key] as number) : undefined);
  if (num('length') !== undefined) params.width = num('length');
  if (num('width') !== undefined) params.depth = num('width');
  if (num('height_allowed') !== undefined) params.height = num('height_allowed');
  else if (Object.keys(form).length) notes.push('ارتفاع مجاز در بریف نیامده است؛ متره با ارتفاع پیش‌فرض ۳ متر حساب شد و باید پس از دریافت ضوابط سالن بازبینی شود');
  if (typeof form.position === 'string' && FACADES[form.position]) params.facades = FACADES[form.position];
  if (form.objective === 'export' || form.objective === 'consumer') params.objective = form.objective;
  if (num('info_desks') !== undefined) params.registration = (num('info_desks') as number) > 0;
  if (num('sample_stations') !== undefined) { params.sampling = (num('sample_stations') as number) > 0; params.taste_stations = Math.min(6, num('sample_stations') as number); }
  if (form.vip === 'none') params.vip_count = 0;
  // Equipment is priced only when the brief asks for it.
  if (Object.keys(form).length) {
    const equipment = Array.isArray(form.equipment) ? form.equipment : [];
    const gear: string[] = [];
    if (equipment.includes('LCD')) gear.push('tv');
    if (equipment.includes('ویدئو پروژکتور')) gear.push('projection');
    if (equipment.includes('یخچال')) gear.push('fridge');
    if ((num('conference_seats') ?? 0) > 0 || (num('lounge_sets') ?? 0) > 0) gear.push('seating');
    if ((num('product_stands') ?? 0) > 0) gear.push('counter');
    if ((num('info_desks') ?? 0) > 0) gear.push('tablet');
    params.gear = gear;
  }
  return { params, notes };
}
