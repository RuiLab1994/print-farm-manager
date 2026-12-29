// Runtime half of the build-time translation (see i18n/vite-plugin-i18n.mjs).
// The plugin wraps every string that reaches the screen (JSX children and the
// title / placeholder / aria-label / alt / label attributes) in __t(). __t only
// changes strings, and only ones found in the dictionary: an exact phrase, or a
// pattern such as "Failed: {}" whose {} parts are translated in turn.
// Logic values in the code are never touched, so comparisons keep working.
import dict from './it.json';

const exact = new Map();
const patterns = [];
// Italian texts already produced (by the build step, e.g. a translated `label` prop that
// a component renders again): never translate them a second time ("Camera" is both an
// Italian result and an English key).
const translated = new Set();
for (const [en, it] of Object.entries(dict)) {
  if (en.startsWith('//') || en.startsWith('jsx:') || typeof it !== 'string' || it === '') continue;
  if (en.includes('{}')) {
    const parts = en.split('{}').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    patterns.push({ re: new RegExp('^' + parts.join('(.*?)') + '$', 's'), it, literal: en.replace(/\{\}/g, '').length });
  } else {
    exact.set(en, it);
    translated.add(it);
  }
}
// Longer fixed text first, so "Delete G-code {}" wins over "Delete {}".
patterns.sort((a, b) => b.literal - a.literal);

const cache = new Map();

function fill(template, groups) {
  let i = 0;
  return template.replace(/\{(\d*)\}/g, (_, n) => {
    const v = groups[n === '' ? i++ : Number(n)];
    return v === undefined ? '' : translate(v);
  });
}

function translate(s) {
  const lead = s.match(/^\s*/)[0];
  const trail = s.slice(lead.length).match(/\s*$/)[0];
  const key = s.replace(/\s+/g, ' ').trim();
  if (key === '' || translated.has(key)) return s;
  let out = exact.get(key);
  if (out === undefined) {
    for (const p of patterns) {
      const m = key.match(p.re);
      if (m) { out = fill(p.it, m.slice(1)); break; }
    }
  }
  return out === undefined ? s : lead + out + trail;
}

export function __t(v) {
  if (typeof v !== 'string') return v;
  let r = cache.get(v);
  if (r === undefined) {
    r = translate(v);
    if (cache.size > 5000) cache.clear();
    cache.set(v, r);
  }
  return r;
}
