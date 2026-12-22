import { api, ApiError, errorText, fetchObjectUrl } from '../api.js';
import { alertBox, badge, h, mount } from '../dom.js';
import { formatDate, formatNumber } from '../helpers.js';

/**
 * Plan drawing and 3D view of the booth.
 * The API sends triangles (GET /projects/:id/scene3d): the designed scene when
 * there is one, the massing model otherwise. This file only draws them. The 3D
 * view is a small software rasteriser with a depth buffer, so parts hide each
 * other correctly from every angle; no library is loaded.
 */
const SVG = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) el.setAttribute(key, String(value));
  for (const child of children.flat()) if (child !== null && child !== undefined) el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return el;
};
const ZONE_COLORS = [[14, 143, 176], [124, 58, 237], [5, 150, 105], [217, 119, 6], [219, 39, 119], [37, 99, 235], [101, 163, 13], [220, 38, 38]];
const rgb = ([r, g, b]) => `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
const mix = (c, t) => c.map((v) => v + (255 - v) * t);
const m = (n) => formatNumber(Math.round(n * 100) / 100);
const JOB_MESSAGES = { MODEL_MISSING: 'اول فاز «فضا» را اجرا کنید.', SCENE_RUNNING: 'طراحی سه‌بعدی در حال انجام است.', CONTEXT_TOO_LARGE: 'دانش برند از سقف متن مدل بزرگ‌تر است؛ چیزی ارسال نشد.' };

/** Plan with dimensions. With a designed scene, the outline of every part below head height is drawn in its zone. */
export function planView(model, geo) {
  const { width: W, depth: D } = model.footprint;
  const U = 100; // one metre
  const pad = 90;
  const open = new Set(model.openSides);
  const edge = (side, x1, y1, x2, y2) => s('line', { x1, y1, x2, y2, stroke: open.has(side) ? '#9a9aa5' : '#17171c', 'stroke-width': open.has(side) ? 3 : 12, 'stroke-dasharray': open.has(side) ? '14 12' : null, 'stroke-linecap': 'square' });
  const designed = geo?.source === 'design';
  const parts = designed ? geo.meshes.filter((mesh) => mesh.kind === 'part').map((mesh) => {
    const n = mesh.v.length / 6; // the first half of the vertices is the bottom outline
    if (mesh.v[2] > 2.1) return null; // overhead
    const points = Array.from({ length: n }, (_, i) => `${mesh.v[i * 3] * U},${mesh.v[i * 3 + 1] * U}`).join(' ');
    return s('polygon', { points, fill: rgb(mesh.color), stroke: '#17171c', 'stroke-width': 1.5, 'stroke-opacity': 0.45 }, s('title', {}, mesh.label));
  }) : [];
  return s('svg', { viewBox: `${-pad} ${-pad} ${W * U + pad * 2} ${D * U + pad * 2 + 40}`, class: 'plan', role: 'img', 'aria-label': 'پلان غرفه با اندازه‌ها' },
    s('rect', { x: 0, y: 0, width: W * U, height: D * U, fill: '#f6f4ef' }),
    model.zones.map((zone, i) => {
      const c = ZONE_COLORS[i % ZONE_COLORS.length];
      return s('rect', { x: zone.x * U, y: zone.y * U, width: zone.w * U, height: zone.d * U, fill: rgb(mix(c, designed ? 0.9 : 0.8)), stroke: rgb(c), 'stroke-width': zone.enclosed && !designed ? 8 : 3, 'stroke-dasharray': designed ? '10 8' : null, rx: 6 });
    }),
    parts,
    model.zones.map((zone) => {
      const cx = (zone.x + zone.w / 2) * U;
      const cy = (zone.y + zone.d / 2) * U;
      const size = zone.w < 1.6 ? 20 : zone.w < 2.6 ? 24 : 30;
      const label = (y, fontSize, weight, fill, text, dir) => s('text', { x: cx, y, 'text-anchor': 'middle', 'font-size': fontSize, 'font-weight': weight, fill, direction: dir, stroke: '#ffffff', 'stroke-width': 5, 'paint-order': 'stroke', 'stroke-linejoin': 'round' }, text);
      return s('g', {}, label(cy - 4, size, 700, '#17171c', zone.name, null), label(cy + size, size - 6, 400, '#55555f', `${m(zone.w)} × ${m(zone.d)}`, 'ltr'));
    }),
    edge('back', 0, 0, W * U, 0), edge('front', 0, D * U, W * U, D * U), edge('left', 0, 0, 0, D * U), edge('right', W * U, 0, W * U, D * U),
    s('text', { x: (W * U) / 2, y: -34, 'text-anchor': 'middle', 'font-size': 30, fill: '#17171c' }, `${m(W)} متر`),
    s('text', { x: -34, y: (D * U) / 2, 'text-anchor': 'middle', 'font-size': 30, fill: '#17171c', transform: `rotate(-90 -34 ${(D * U) / 2})` }, `${m(D)} متر`),
    s('text', { x: (W * U) / 2, y: D * U + 62, 'text-anchor': 'middle', 'font-size': 26, fill: '#55555f' }, 'راهروی جلو'));
}

const LIGHT = (() => { const v = [-0.45, 0.55, 0.7]; const k = Math.hypot(...v); return v.map((x) => x / k); })();

/** Draws the triangles into the canvas with a depth buffer, then darkens the pixels where two parts meet. */
function render(canvas, geo, view) {
  const ctx = canvas.getContext('2d');
  const [W, H] = [canvas.width, canvas.height];
  const { width, depth, height } = geo.footprint;
  const [cy, sy, cp, sp] = [Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch)];
  const scale = Math.min(W, H * 1.5) / (Math.hypot(width, depth, height) * 1.15);
  // x to the right, y toward the viewer, z up; the camera looks down by `pitch`. Returns screen x, screen y, nearness.
  const project = (x, y, z) => {
    const [px, py, pz] = [x - width / 2, y - depth / 2, z - height / 2];
    const x1 = px * cy - py * sy;
    const y1 = px * sy + py * cy;
    return [W / 2 + x1 * scale, H / 2 - (pz * cp - y1 * sp) * scale, y1 * cp + pz * sp];
  };
  const toCamera = [sy * cp, cy * cp, sp];
  const image = ctx.createImageData(W, H);
  const pixels = image.data;
  const near = new Float32Array(W * H).fill(-Infinity);
  const owner = new Int16Array(W * H).fill(-1);

  geo.meshes.forEach((mesh, meshIndex) => {
    const count = mesh.v.length / 3;
    const pts = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) pts.set(project(mesh.v[i * 3], mesh.v[i * 3 + 1], mesh.v[i * 3 + 2]), i * 3);
    for (let k = 0; k < mesh.t.length; k += 3) {
      const [a, b, c] = [mesh.t[k] * 3, mesh.t[k + 1] * 3, mesh.t[k + 2] * 3];
      // Shade from the face normal in world space, turned toward the camera so both sides are lit alike.
      const [ux, uy, uz] = [mesh.v[b] - mesh.v[a], mesh.v[b + 1] - mesh.v[a + 1], mesh.v[b + 2] - mesh.v[a + 2]];
      const [vx, vy, vz] = [mesh.v[c] - mesh.v[a], mesh.v[c + 1] - mesh.v[a + 1], mesh.v[c + 2] - mesh.v[a + 2]];
      let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const len = Math.hypot(nx, ny, nz);
      if (len === 0) continue;
      if (nx * toCamera[0] + ny * toCamera[1] + nz * toCamera[2] < 0) [nx, ny, nz] = [-nx, -ny, -nz];
      const shade = 0.6 + 0.4 * Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / len);
      const [r, g, bl] = [mesh.color[0] * shade, mesh.color[1] * shade, mesh.color[2] * shade];

      const [x0, y0, d0, x1, y1, d1, x2, y2, d2] = [pts[a], pts[a + 1], pts[a + 2], pts[b], pts[b + 1], pts[b + 2], pts[c], pts[c + 1], pts[c + 2]];
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-6) continue;
      const [minX, maxX] = [Math.max(0, Math.floor(Math.min(x0, x1, x2))), Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)))];
      const [minY, maxY] = [Math.max(0, Math.floor(Math.min(y0, y1, y2))), Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)))];
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area;
          const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const d = w0 * d0 + w1 * d1 + w2 * d2;
          const i = y * W + x;
          if (d <= near[i]) continue;
          near[i] = d;
          owner[i] = meshIndex;
          pixels[i * 4] = r;
          pixels[i * 4 + 1] = g;
          pixels[i * 4 + 2] = bl;
          pixels[i * 4 + 3] = 255;
        }
      }
    }
  });
  // Outline: where the part under a pixel differs from its neighbour, or the surface steps back sharply.
  const step = Math.hypot(width, depth, height) * 0.02;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x;
    const edgeHere = owner[i] !== owner[i + 1] || owner[i] !== owner[i + W] || (owner[i] >= 0 && (Math.abs(near[i] - near[i + 1]) > step || Math.abs(near[i] - near[i + W]) > step));
    if (!edgeHere) continue;
    if (pixels[i * 4 + 3] === 0) { pixels[i * 4] = 40; pixels[i * 4 + 1] = 40; pixels[i * 4 + 2] = 48; pixels[i * 4 + 3] = 150; continue; }
    pixels[i * 4] *= 0.55; pixels[i * 4 + 1] *= 0.55; pixels[i * 4 + 2] *= 0.55;
  }
  ctx.putImageData(image, 0, 0);

  ctx.font = `600 ${Math.round(W / 62)}px Vazirmatn, sans-serif`;
  ctx.textAlign = 'center';
  ctx.direction = 'rtl';
  for (const label of view.labels ? geo.labels : []) {
    const [x, y] = project(label.x, label.y, label.z);
    const w = ctx.measureText(label.text).width + 16;
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(x - w / 2, y - 17, w, 24);
    ctx.fillStyle = '#17171c';
    ctx.fillText(label.text, x, y);
  }
}

export function modelSection(data, ctx) {
  const model = data.model;
  const job = data.sceneJob ?? null;
  const running = job?.status === 'running';
  const root = h('div', { class: 'stack' });
  const canvas = h('canvas', { class: 'model-canvas', width: 1100, height: 640, role: 'img', 'aria-label': 'نمای سه‌بعدی غرفه؛ با کشیدن می‌چرخد', tabindex: '0' });
  const planBox = h('div', {}, planView(model, null));
  const title = h('strong', {}, 'مدل سه‌بعدی');
  const message = h('div', {});
  const PRESETS = { iso: { yaw: -0.6, pitch: 0.5 }, front: { yaw: 0, pitch: 0.12 }, top: { yaw: 0, pitch: Math.PI / 2 - 0.001 } };
  const view = { ...PRESETS.iso, labels: false };
  let geo = null;
  let frame = 0;
  // Rasterize fewer pixels during a drag, then redraw sharply at rest.
  const paint = () => {
    if (!geo || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const width = last ? 660 : 1650;
      if (canvas.width !== width) {
        canvas.width = width;
        canvas.height = width * 32 / 55;
      }
      render(canvas, geo, last ? { ...view, labels: false } : view);
    });
  };
  const turn = (dYaw, dPitch) => { view.yaw += dYaw; view.pitch = Math.max(0.08, Math.min(Math.PI / 2 - 0.001, view.pitch + dPitch)); paint(); };

  let last = null;
  canvas.addEventListener('pointerdown', (e) => { last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (!last) return; turn((e.clientX - last[0]) * 0.008, (e.clientY - last[1]) * 0.006); last = [e.clientX, e.clientY]; });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, () => {
    if (!last) return;
    last = null;
    paint();
  });
  canvas.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key];
    if (step) { e.preventDefault(); turn(step[0], step[1]); }
  });

  api.get(`/projects/${ctx.projectId}/scene3d`).then((reply) => {
    geo = reply.data;
    title.textContent = geo.source === 'design' ? 'مدل سه‌بعدی طراحی‌شده' : 'مدل سه‌بعدی حجمی';
    mount(planBox, planView(model, geo));
    paint();
    if (document.fonts?.ready) document.fonts.ready.then(paint);
  }).catch((error) => mount(message, alertBox(errorText(error))));

  const preset = (key, label) => h('button', { class: 'btn outline small', type: 'button', onclick: () => { Object.assign(view, PRESETS[key]); paint(); } }, label);
  const names = h('button', { class: 'btn outline small', type: 'button', 'aria-pressed': 'false', onclick: () => { view.labels = !view.labels; names.setAttribute('aria-pressed', String(view.labels)); paint(); } }, 'نام زون‌ها');
  // One archive with the model and its materials: browsers block a second automatic download, and a ZIP keeps the pair together.
  const download = h('button', { class: 'btn outline small', type: 'button', onclick: async () => {
    try {
      const url = await fetchObjectUrl(`/projects/${ctx.projectId}/model.zip`);
      const link = h('a', { href: url, download: 'booth-model.zip' });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (error) { mount(message, alertBox(errorText(error))); }
  } }, 'دانلود مدل (ZIP: OBJ + MTL)');

  // ----- Detailed design: a background job on the server -----
  const etude = h('select', { class: 'select', 'aria-label': 'سبک ظاهری مدل', disabled: running },
    h('option', { value: '' }, ctx.etudes.length ? 'بدون اتود (فقط دانش برند)' : 'اتودی ساخته نشده؛ فقط دانش برند'),
    ctx.etudes.map((name, i) => h('option', { value: String(i), selected: job?.etude === name }, `اتود ${formatNumber(i + 1)}: ${name}`)));
  const start = h('button', { class: 'btn', type: 'button', disabled: running, onclick: async () => {
    start.disabled = true;
    try { ctx.onProject((await api.post(`/projects/${ctx.projectId}/scene`, { etude: etude.value === '' ? null : Number(etude.value) })).data); } catch (error) {
      mount(message, alertBox(error instanceof ApiError && JOB_MESSAGES[error.code] ? JOB_MESSAGES[error.code] : errorText(error)));
      start.disabled = false;
    }
  } }, running ? 'در حال طراحی…' : data.scene ? 'طراحی دوبارهٔ سه‌بعدی' : 'طراحی سه‌بعدی دقیق');
  if (running) {
    // The job runs on the server; the page asks again until it is over, and stops if this view is gone.
    setTimeout(async function poll() {
      if (!root.isConnected) return;
      try { ctx.onProject((await api.get(`/projects/${ctx.projectId}`)).data); } catch { setTimeout(poll, 6000); }
    }, 5000);
  }
  // Someone who does not run phases gets the state only, not the model's name or the errors the code found.
  const reader = () => (running ? h('p', { class: 'muted', role: 'status' }, 'مدل سه‌بعدی دقیق در حال ساخته شدن است.') : null);
  const status = !ctx.canRun ? reader() : !job ? h('p', { class: 'ds-caption' }, 'مدل فعلی حجمی است. «طراحی سه‌بعدی دقیق» مبلمان، سازه و متریال را روی همین چیدمان می‌سازد؛ کد هر قطعه را کنترل می‌کند.')
    : running ? h('p', { class: 'muted', role: 'status' }, `مدل ${job.model} در حال طراحی است (تلاش ${formatNumber(Math.max(1, job.attempts))} از ۳). ممکن است چند دقیقه طول بکشد؛ می‌توانید صفحه را ترک کنید.`)
    : job.status === 'done' ? h('div', { class: 'row' }, badge('طراحی کنترل و پذیرفته شد', 'ok'), h('span', { class: 'ds-caption' }, `${formatNumber(job.parts)} قطعه · ${formatNumber(job.attempts)} تلاش · `, h('span', { class: 'ltr' }, job.model), job.etude ? ` · اتود «${job.etude}»` : '', ` · ${formatDate(job.finishedAt)}`))
    : h('div', { class: 'alert warning' }, h('strong', {}, `طراحی پذیرفته نشد (${formatNumber(job.attempts)} تلاش، ${formatNumber(job.parts)} قطعه). ${data.scene ? 'مدل پذیرفته‌شدهٔ قبلی نمایش داده می‌شود.' : 'مدل حجمی نمایش داده می‌شود.'}`),
      h('details', {}, h('summary', {}, `خطاهایی که کد پیدا کرد (${formatNumber(job.errors.length)})`), h('ul', { class: 'stack-sm' }, job.errors.map((e) => h('li', {}, e)))));

  mount(root,
    ctx.canRun ? h('div', { class: 'tile' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, etude), start), status) : status,
    h('div', { class: 'model-grid' },
      h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, title, h('div', { class: 'row' }, preset('iso', 'سه‌بعدی'), preset('front', 'روبه‌رو'), preset('top', 'بالا'), names, download)), canvas),
      h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('strong', {}, 'پلان با اندازه')), h('div', { class: 'panel-body' }, planBox, h('p', { class: 'ds-caption' }, 'خط پر: دیوار. خط‌چین: ضلع باز به راهرو. اندازه‌ها به متر.')))),
    message,
    h('p', { class: 'ds-caption' }, model.source === 'model' ? 'جای زون‌ها پیشنهاد مدل است و کد درستی آن را بررسی کرده است. ' : model.source === 'code' ? 'جای زون‌ها را کد چیده است. ' : '', 'برای چرخاندن، روی مدل بکشید یا کلیدهای جهت را بزنید.'));
  return root;
}
