// What every page needs (the full Patchbook and the Split tracks app): the language, translated
// page text, messages, talking to the server and the confirm dialog.
import { translator, normLang } from '#i18n/i18n.js';

// Language: Portuguese unless this browser picked English in Settings.
export let lang = 'pt';
try { lang = normLang(localStorage.getItem('patchbook.lang')); } catch {}
export const t = translator(lang);
export const LOCALE = lang === 'pt' ? 'pt-BR' : 'en';
/** Singular/plural: tn(n, '1 change', '{n} changes'). */
export const tn = (n, one, many, vars = {}) => t(n === 1 ? one : many, { n, ...vars });

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const when = (iso) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---- fixed page text ---------------------------------------------------------
// Elements marked data-i18n keep their English text as the key (whitespace collapsed).
for (const el of document.querySelectorAll('[data-i18n]')) {
  el.dataset.i18nSrc = el.innerHTML.replace(/\s+/g, ' ').trim();
  el.innerHTML = t(el.dataset.i18nSrc);
}
for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.placeholder);
document.documentElement.lang = LOCALE;
$('langSel').value = lang;
$('langSel').addEventListener('change', () => {
  try { localStorage.setItem('patchbook.lang', $('langSel').value); } catch {}
  location.reload();
});

export function toast(text, good = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('good', good);
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), good ? 3500 : 8000);
}

export async function api(method, url, body) {
  const headers = { 'x-lang': lang, ...(body ? { 'content-type': 'application/json' } : {}) };
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t('Request failed ({code})', { code: res.status }));
  return data;
}

/** Asks before doing something; resolves true for OK. `items` are HTML lines, `warn` the red note. */
export function confirmDialog({ title, lead, items, ok, warn = '' }) {
  const dlg = $('confirmDialog');
  $('confirmTitle').textContent = title;
  $('confirmLead').textContent = lead;
  $('confirmList').innerHTML = items.map((i) => `<li>${i}</li>`).join('');
  $('confirmWarn').textContent = warn;
  $('confirmOk').textContent = ok;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}
