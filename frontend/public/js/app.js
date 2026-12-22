import { api, auth, errorText, onSession } from './api.js';
import { h, mount } from './dom.js';
import { matchRoute, ROLE_LABELS, safeRedirectPath } from './helpers.js';
import { loginPage } from './pages/login.js';
import { projectsPage, projectPage } from './pages/projects.js';
import { brandsPage, brandPage } from './pages/brands.js';
import { skillsPage, usersPage } from './pages/admin.js';
import { pricingPage } from './pages/pricing.js';

const config = window.__APP_CONFIG__;
const root = document.getElementById('app');

/** Session state for the whole app. `status` is loading until the first restore answers. */
export const state = { status: 'loading', user: null, brand: null, system: null };

/**
 * Routes. `access` is the guard:
 *   'guest'      only signed-out visitors (sign-in pages)
 *   'user'       any signed-in user
 *   [roles]      only these roles
 * Every non-guest route is rendered inside `shell`, whose content area is the
 * outlet: a new page becomes protected by being listed here, nothing else.
 */
const ROUTES = [
  { path: '/login', access: 'guest', page: loginPage },
  { path: '/b/:slug/login', access: 'guest', page: loginPage },
  { path: '/projects', access: 'user', page: projectsPage },
  { path: '/projects/:id', access: 'user', page: projectPage },
  { path: '/brands', access: ['admin'], page: brandsPage },
  { path: '/brands/:id', access: ['admin', 'brand_admin'], page: brandPage },
  { path: '/skills', access: ['admin'], page: skillsPage },
  { path: '/pricing', access: ['admin'], page: pricingPage },
  { path: '/users', access: ['admin', 'brand_admin'], page: usersPage },
];
const HOME = '/projects';
const BRAND_SLUG_KEY = 'bx.brandSlug'; // not sensitive: only remembers which sign-in page to return to

export function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  render();
}
/** <a> that routes inside the app without a page load. */
export function link(href, attrs, ...children) {
  return h('a', { href, ...attrs, onclick: (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(href);
  } }, ...children);
}
const loginPath = () => {
  let slug = null;
  try { slug = localStorage.getItem(BRAND_SLUG_KEY); } catch { /* storage unavailable */ }
  return slug ? `/b/${encodeURIComponent(slug)}/login` : '/login';
};

function applyBrandTheme(brand) {
  const style = document.documentElement.style;
  if (brand?.theme?.primary) style.setProperty('--primary', brand.theme.primary); else style.removeProperty('--primary');
}

function navItems(user) {
  const items = [{ href: '/projects', label: 'پروژه‌ها' }];
  if (user.role === 'admin') items.push({ href: '/brands', label: 'برندها' }, { href: '/skills', label: 'Skillهای عمومی' }, { href: '/pricing', label: 'قیمت‌ها' });
  if (user.role === 'brand_admin') items.push({ href: `/brands/${user.brandId}`, label: 'دانش برند' });
  if (user.role === 'admin' || user.role === 'brand_admin') items.push({ href: '/users', label: 'کاربران' });
  return items;
}

/** Frame of every signed-in page. `outlet` is where the current route's page goes. */
function shell(outlet) {
  const { user, brand, system } = state;
  const path = location.pathname;
  let signingOut = false;
  const logoutButton = h('button', { class: 'btn outline small', type: 'button', onclick: async () => {
    if (signingOut) return;
    signingOut = true;
    logoutButton.disabled = true;
    // A deliberate sign-out goes to the sign-in page without a "return to" address.
    const target = loginPath();
    leaving = true;
    try { await auth.logout(); } finally { leaving = false; }
    navigate(target, { replace: true });
  } }, 'خروج');
  return h('div', { class: 'shell' },
    h('header', { class: 'topbar' },
      link(HOME, { class: 'brandmark', 'aria-label': 'Architecture Studio' }, h('img', { class: 'nav-logo', src: '/bextudio-logo.png', alt: 'Bextudio' })),
      h('nav', { class: 'nav grow', 'aria-label': 'اصلی' }, navItems(user).map((item) => link(item.href, { 'aria-current': path === item.href || path.startsWith(`${item.href}/`) ? 'page' : null }, item.label))),
      system?.llm?.mode === 'mock' ? h('span', { class: 'badge warn', title: 'کلید OpenRouter تنظیم نشده است' }, 'حالت نمونه، بدون مدل') : system?.llm ? h('span', { class: 'badge ok ltr' }, system.llm.model) : null,
      h('div', { class: 'ds-caption' }, `${user.name} · ${ROLE_LABELS[user.role] ?? user.role}`),
      logoutButton),
    h('main', { class: 'page', id: 'outlet' }, outlet));
}

let renderToken = 0;
/** True while the user is signing out on purpose, so the guard does not add a "return to" address. */
let leaving = false;
async function render() {
  const token = ++renderToken;
  const path = location.pathname;
  if (path === '/') return navigate(state.status === 'authenticated' ? HOME : loginPath(), { replace: true });

  let route = null;
  let params = null;
  for (const candidate of ROUTES) {
    params = matchRoute(candidate.path, path);
    if (params) { route = candidate; break; }
  }
  if (!route) {
    return mount(root, h('div', { class: 'center-screen' }, h('div', { class: 'stack' }, h('h1', { class: 'ds-h2' }, 'صفحه پیدا نشد'), link('/', { class: 'btn outline' }, 'بازگشت به شروع'))));
  }
  if (state.status === 'loading') return mount(root, h('div', { class: 'center-screen', role: 'status' }, 'در حال بررسی نشست…'));
  if (state.status === 'error') {
    return mount(root, h('div', { class: 'center-screen' }, h('div', { class: 'stack' }, h('h1', { class: 'ds-h2' }, 'ارتباط با سرور برقرار نشد'), h('p', { class: 'muted' }, 'نشست شما بررسی نشد. اتصال را بررسی کنید.'), h('button', { class: 'btn', type: 'button', onclick: () => boot() }, 'تلاش دوباره'))));
  }

  // Guards.
  if (route.access === 'guest') {
    if (state.status === 'authenticated') return navigate(safeRedirectPath(new URLSearchParams(location.search).get('next'), HOME), { replace: true });
  } else {
    if (state.status !== 'authenticated') return navigate(`${loginPath()}?next=${encodeURIComponent(path + location.search)}`, { replace: true });
    if (Array.isArray(route.access) && !route.access.includes(state.user.role)) {
      return mount(root, shell(h('div', { class: 'empty stack' }, h('h1', { class: 'ds-h2' }, 'به این صفحه دسترسی ندارید'), h('div', {}, link(HOME, { class: 'btn outline' }, 'بازگشت به پروژه‌ها')))));
    }
  }

  const outlet = h('div', { class: 'stack' }, h('p', { class: 'muted', role: 'status' }, 'در حال بارگذاری…'));
  if (route.access === 'guest') mount(root, outlet); else mount(root, shell(outlet));
  try {
    const content = await route.page({ params, state, navigate, link, rerender: render, outlet });
    if (token === renderToken && content) mount(outlet, content);
  } catch (error) {
    if (token === renderToken) mount(outlet, h('div', { class: 'alert error', role: 'alert' }, errorText(error)));
  }
}

// One place reacts to every session change: sign-in, silent refresh, sign-out, a refresh that failed mid-request.
onSession((session) => {
  const wasAuthenticated = state.status === 'authenticated';
  if (session) {
    Object.assign(state, { status: 'authenticated', user: session.user, brand: session.brand });
    try { if (session.brand) localStorage.setItem(BRAND_SLUG_KEY, session.brand.slug); else localStorage.removeItem(BRAND_SLUG_KEY); } catch { /* storage unavailable */ }
    applyBrandTheme(session.brand);
    if (!wasAuthenticated) api.get('/system').then(({ data }) => { state.system = data; render(); }).catch(() => {});
  } else {
    Object.assign(state, { status: 'unauthenticated', user: null, brand: null, system: null });
    applyBrandTheme(null);
  }
  if (wasAuthenticated !== (state.status === 'authenticated') && !leaving) render();
});

async function boot() {
  state.status = 'loading';
  render();
  try {
    const session = await auth.restore();
    if (!session) state.status = 'unauthenticated';
  } catch {
    state.status = 'error';
  }
  render();
}

window.addEventListener('popstate', render);
document.title = config.appName;
boot();
