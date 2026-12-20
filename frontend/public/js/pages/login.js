import { ApiError, auth } from '../api.js';
import { alertBox, field, h, nextId } from '../dom.js';

/** Sign-in. On /b/<slug>/login it carries the brand's name and colour, and only that brand's users get in. */
export async function loginPage({ params }) {
  const config = window.__APP_CONFIG__;
  let brand = null;
  let brandMissing = false;
  if (params.slug) {
    try {
      brand = await auth.publicBrand(params.slug);
      document.documentElement.style.setProperty('--primary', brand.theme.primary);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 404) brandMissing = true; else throw error;
    }
  }
  if (brandMissing) {
    return h('div', { class: 'login', dir: 'ltr', lang: 'en' }, h('div', { class: 'card' }, h('div', { class: 'card-body' }, h('h1', { class: 'ds-h2' }, 'Brand not found'), h('p', { class: 'muted' }, 'Ask your brand administrator for the correct sign-in address.'))));
  }

  const email = h('input', { class: 'input ltr', id: nextId(), type: 'email', name: 'email', autocomplete: 'username', required: true });
  const password = h('input', { class: 'input ltr', id: nextId(), type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: 'btn', type: 'submit' }, 'Sign in');
  const message = h('div', {});

  const form = h('form', { class: 'stack', novalidate: true, onsubmit: async (event) => {
    event.preventDefault();
    if (!email.value || !password.value) { message.replaceChildren(alertBox('Enter your email and password.')); return; }
    submit.disabled = true;
    submit.textContent = 'Signing in…';
    message.replaceChildren();
    try {
      await auth.login(email.value, password.value, params.slug);
      // No navigation here: the guest guard redirects as soon as the session exists.
    } catch (error) {
      message.replaceChildren(alertBox(error instanceof ApiError && error.statusCode === 401 ? 'Incorrect email or password.' : 'Unable to sign in. Please try again.'));
      submit.disabled = false;
      submit.textContent = 'Sign in';
    }
  } }, message, field('Email', email), field('Password', password), submit);

  return h('div', { class: 'login', dir: 'ltr', lang: 'en' }, h('div', { class: 'card' }, h('div', { class: 'card-body' },
    h('img', { class: 'login-logo', src: '/bextudio-logo.png', alt: 'Bextudio — Powered by Kanoon Iran Novin' }),
    h('div', { class: 'login-heading' }, h('h1', { class: 'ds-h2', dir: 'auto' }, brand ? brand.theme.logoText || brand.name : config.appName)),
    form)));
}
