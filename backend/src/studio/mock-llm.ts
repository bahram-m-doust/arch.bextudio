import { CATALOGUE } from './touchpoints.ts';
import type { LlmClient, LlmRequest } from './llm.ts';

/**
 * Stand-in for the model, used when no API key is set and in tests.
 * It returns fixed, clearly labelled sample output with the right shape, so
 * the whole process can be exercised without a network call. It does not
 * read the brand knowledge; real content needs OPENROUTER_API_KEY.
 */
const TAG = '[خروجی نمونه، بدون مدل]';

export class MockLlm implements LlmClient {
  name = 'mock';
  calls: LlmRequest[] = [];

  async completeJson(request: LlmRequest): Promise<Record<string, unknown>> {
    this.calls.push(request);
    const b = request.brandName;
    switch (request.phase) {
      case 'brief':
        return { summary: `${TAG} بریف ${b} به مسئلهٔ طراحی تبدیل شد.`, unknowns: [{ question: 'ابعاد دقیق غرفه و تعداد ضلع باز چیست؟', why: 'چیدمان و متره به آن وابسته است', assumption: '۱۲ در ۱۰ متر با دو ضلع باز' }], assumptions: ['مخاطب اصلی خریدار تجاری است'], brand_refs: ['K1'] };
      case 'experience':
        return { audiences: [{ name: 'خریدار تجاری', need: 'ارزیابی سریع قابلیت برند' }], journey: [
          { stage: 'pre', step: 'دعوت', touchpoints: [{ name: 'دعوت‌نامهٔ دیجیتال', layer: 'digital', purpose: 'تعیین وقت', fallback: 'تماس تلفنی' }] },
          { stage: 'during', step: 'بازدید', touchpoints: [{ name: 'پیشخوان پذیرایی', layer: 'physical', purpose: 'گفت‌وگو', fallback: '' }, { name: 'دیوار محصول با کد اسکن', layer: 'phygital', purpose: 'جزئیات محصول', fallback: 'بروشور چاپی' }] },
          { stage: 'post', step: 'پیگیری', touchpoints: [{ name: 'ایمیل خلاصهٔ بازدید', layer: 'digital', purpose: 'ادامهٔ مذاکره', fallback: 'پیامک' }] },
        ], brand_refs: ['K1'] };
      case 'ideas':
        return { ideas: ['مسیر', 'میدان', 'کارگاه'].map((title) => ({ title, concept: `${TAG} ایدهٔ «${title}» برای ${b}`, experience: 'مخاطب با محصول کار می‌کند', risks: 'ازدحام در ساعت اوج', brand_refs: ['K1'] })),
          critique: ['مسیر', 'میدان', 'کارگاه'].map((idea, i) => ({ idea, strengths: 'روشن و قابل ساخت', weaknesses: 'نیاز به میزبان آموزش‌دیده', score: 8 - i })), recommended: 'مسیر: بالاترین امتیاز و کمترین ریسک' };
      case 'space':
        return { params: { width: 12, depth: 10, height: 3, objective: 'export', facades: 2, scenario: 'original', roof: true, wall: true, sampling: true, registration: true, vip_count: null, taste_stations: 3, extra_hosts: 0 },
          zones: [{ name: 'پذیرش', area_sqm: 18, purpose: 'ثبت و خوشامد', x: 0, y: 0, w: 4, d: 3 }, { name: 'نمایش محصول', area_sqm: 42, purpose: 'دیوار محصول و ویترین', x: 0, y: 0, w: 6, d: 4 }, { name: 'مذاکره', area_sqm: 24, purpose: 'جلسه با خریدار' }], rationale: `${TAG} دو ضلع باز برای دیده شدن از دو راهرو.` };
      case 'items':
        // Base items in, conditional out, brand-level only where the sample brand document can stand as evidence.
        return { summary: `${TAG} برنامهٔ اقلام بر اساس فهرست مرجع.`, items: CATALOGUE.items.map((item, i) => ({ id: item.id, decision: item.level === 'base' ? 'include' : item.level === 'brand' && i % 2 === 0 ? 'include' : item.level === 'brand' ? 'hold' : 'exclude', reason: `${TAG} تصمیم نمونه`, quantity: item.level === 'base' ? '۱ سری' : '', brand_refs: item.level === 'brand' && i % 4 === 0 ? ['K1'] : [], visual_en: item.owner.includes('identity') ? `branded ${item.item.replace(/_/g, ' ')}` : '' })) };
      case 'scene':
        return mockScene(request.user);
      case 'identity':
        return { etudes: ['آرام', 'پرانرژی', 'صنعتی'].map((title) => ({ title, mood: `${TAG} ${title}`, materials: 'چوب و فلز', colors: 'رنگ‌های اصلی برند', lighting: 'نور خطی گرم', image_prompt: `exhibition booth, ${title}, brand colors, eye-level view` })),
          rules_checked: [{ rule: 'استفاده از رنگ اصلی برند', status: 'respected', note: 'در سردر و پیشخوان', brand_refs: ['K1'] }] };
      case 'detail':
        return { content: [{ touchpoint: 'دیوار محصول', copy: `${TAG} معرفی کوتاه محصول ${b}` }], host_scenario: [{ moment: 'ورود', action: 'خوشامد و پرسیدن هدف بازدید', line: 'خوش آمدید؛ دنبال چه محصولی هستید؟' }], equipment_notes: 'تبلت ثبت‌نام نزدیک ورودی' };
      case 'docs':
        return { rubric: ['وفاداری به برند', 'انسجام تجربه', 'پوشش سه لایه', 'ساخت‌پذیری', 'دسترس‌پذیری', 'ریسک فناوری'].map((criterion) => ({ criterion, score: 4, finding: `${TAG} مورد مشخصی دیده نشد` })), blockers: [], verdict: `${TAG} قابل ارسال برای تأیید` };
      case 'measure':
        return { learnings: [{ insight: `${TAG} بدون سنجهٔ ثبت‌شده نتیجه‌ای قابل اتکا نیست`, evidence: 'سنجه‌ای وارد نشده', proposed_brand_row: 'ثبت تعداد بازدید و مذاکره در هر رویداد' }] };
      default:
        return {};
    }
  }
}

/** A plain but valid scene built from the layout block in the prompt, so the 3D path can be exercised without a model. */
function mockScene(prompt: string): Record<string, unknown> {
  const match = /<<<LAYOUT\n([\s\S]*?)\nLAYOUT>>>/.exec(prompt);
  const layout = JSON.parse(match?.[1] ?? '{}') as { interior?: { x: [number, number]; y: [number, number]; max_top_z: number }; zones?: Array<{ zone: number; x: number; y: number; w: number; d: number; enclosed: boolean }> };
  const room = layout.interior ?? { x: [0, 1], y: [0, 1], max_top_z: 2.9 };
  const r = (n: number): number => Math.round(n * 1000) / 1000;
  const parts: Array<Record<string, unknown>> = [];
  for (const zone of layout.zones ?? []) {
    // Keep clear of the perimeter walls.
    const x0 = Math.max(zone.x, room.x[0]) + 0.05;
    const y0 = Math.max(zone.y, room.y[0]) + 0.05;
    const w = Math.min(zone.x + zone.w, room.x[1]) - 0.05 - x0;
    const d = Math.min(zone.y + zone.d, room.y[1]) - 0.05 - y0;
    const [cx, cy, k] = [x0 + w / 2, y0 + d / 2, zone.zone];
    if (zone.enclosed) {
      const t = 0.08;
      const h = Math.min(2.5, room.max_top_z);
      const door = Math.min(1, w * 0.4);
      parts.push({ id: `z${k}_wall_back`, type: 'box', label: 'پارتیشن پشت', zone: k, material: 'panel', x: r(x0), y: r(y0), z: 0, w: r(w), d: t, h },
        { id: `z${k}_wall_left`, type: 'box', label: 'پارتیشن چپ', zone: k, material: 'panel', x: r(x0), y: r(y0 + t), z: 0, w: t, d: r(d - 2 * t), h },
        { id: `z${k}_wall_right`, type: 'box', label: 'پارتیشن راست', zone: k, material: 'panel', x: r(x0 + w - t), y: r(y0 + t), z: 0, w: t, d: r(d - 2 * t), h },
        { id: `z${k}_wall_front`, type: 'box', label: 'پارتیشن جلو با درگاه', zone: k, material: 'panel', x: r(x0 + door), y: r(y0 + d - t), z: 0, w: r(w - door), d: t, h },
        { id: `z${k}_table_leg`, type: 'cylinder', label: 'پایهٔ میز', zone: k, material: 'metal', x: r(cx), y: r(cy), z: 0, r: 0.12, h: 0.72 },
        { id: `z${k}_table_top`, type: 'box', label: 'صفحهٔ میز', zone: k, material: 'wood', x: r(cx - 0.5), y: r(cy - 0.3), z: 0.72, w: 1, d: 0.6, h: 0.03, rot: 0 },
        { id: `z${k}_stool`, type: 'cylinder', label: 'چهارپایه', zone: k, material: 'accent', x: r(cx), y: r(cy - 0.75), z: 0, r: 0.17, h: 0.45 });
    } else {
      const cw = Math.max(0.5, Math.min(2, w * 0.5));
      parts.push({ id: `z${k}_counter`, type: 'box', label: 'پیشخوان', zone: k, material: 'wood', x: r(cx - cw / 2), y: r(cy - 0.25), z: 0, w: r(cw), d: 0.5, h: 1.02, rot: 0 },
        { id: `z${k}_counter_top`, type: 'box', label: 'صفحهٔ پیشخوان', zone: k, material: 'accent', x: r(cx - cw / 2), y: r(cy - 0.25), z: 1.02, w: r(cw), d: 0.5, h: 0.04, rot: 0 },
        { id: `z${k}_plinth`, type: 'prism', label: 'سکوی نمایش', zone: k, material: 'panel', z: 0, h: 0.4, points: [[r(x0), r(y0)], [r(x0 + 0.5), r(y0)], [r(x0 + 0.6), r(y0 + 0.3)], [r(x0 + 0.3), r(y0 + 0.5)], [r(x0), r(y0 + 0.4)]] },
        { id: `z${k}_display`, type: 'cylinder', label: 'نمونهٔ محصول', zone: k, material: 'accent', x: r(x0 + 0.25), y: r(y0 + 0.22), z: 0.4, r: 0.12, h: 0.3 });
    }
  }
  return { materials: [{ id: 'wood', name: 'چوب روشن', color: '#c8a37a', finish: 'چوب' }, { id: 'panel', name: 'پنل سفید', color: '#eceae4', finish: 'مات' }, { id: 'metal', name: 'فلز تیره', color: '#3a3a44', finish: 'فلز' }, { id: 'accent', name: 'رنگ تأکید', color: '#0e8fb0', finish: 'براق' }], parts, notes: `${TAG} صحنهٔ نمونه از روی چیدمان زون‌ها.` };
}
