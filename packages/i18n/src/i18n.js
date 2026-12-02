// Translations. The English text is the key (gettext style): t('Sync from WING') gives the Portuguese
// when the language is pt, and the English itself otherwise or when no translation exists yet.
// Placeholders: t('{n} channels patched', { n: 12 }). A placeholder value of { t: 'blank' } is
// translated too. Shared by the server (findings, warnings, errors) and the browser.
// Desk terms (Bus, Main, DCA, Routing → Outputs, WLIVE REC…) stay in English, as on the WING screen.
import { PT } from './pt.js';

export const LANGS = { pt: 'Português', en: 'English' };
export const DEFAULT_LANG = 'pt';
const DICTS = { pt: PT, en: {} };

export const normLang = (l) => (l && DICTS[String(l).slice(0, 2)] ? String(l).slice(0, 2) : DEFAULT_LANG);

export function translator(lang) {
  const dict = DICTS[normLang(lang)];
  const t = (s, vars) => {
    if (s == null) return '';
    const str = dict[s] ?? s;
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, (_, k) => {
      const v = vars[k];
      if (v == null) return '';
      return typeof v === 'object' && 't' in v ? t(v.t, v.vars) : String(v);
    });
  };
  return t;
}

/** A message stored for later (change history): English text for old readers, plus what to translate. */
export function msg(s, vars) {
  return { text: translator('en')(s, vars), msg: { s, v: vars ?? null } };
}

/** Shows a stored message in the reader's language (older entries only have English text). */
export function showMsg(t, c) {
  return c?.msg ? t(c.msg.s, c.msg.v ?? undefined) : c?.text ?? '';
}

/** An Error whose message is translated later for each reader (it carries the stored message). */
export function msgError(s, vars) {
  const m = msg(s, vars);
  return Object.assign(new Error(m.text), { msg: m.msg });
}

/** An error's message in the reader's language (a msgError), or as it is. */
export const showError = (t, err) => (err.msg ? t(err.msg.s, err.msg.v ?? undefined) : err.message);
