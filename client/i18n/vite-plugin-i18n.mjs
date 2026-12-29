// Build-time Italian translation for the React client, with no change to the
// source files (so upstream updates merge cleanly). Set UI_LANG=en to build the
// original English UI.
//   - JSX text is replaced at build time when the dictionary has it.
//   - Every JSX child expression and every text attribute (title, placeholder,
//     aria-label, alt, label) is wrapped in __t(), which translates the string
//     at render time (see runtime.js).
//   - 'en-US' passed to toLocale*String becomes 'it-IT'.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babel from '@babel/core';

const here = path.dirname(fileURLToPath(import.meta.url));
const TEXT_ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label']);
const RUNTIME_FILE = path.join(here, 'runtime.js');

export default function i18nPlugin() {
  const lang = (process.env.UI_LANG || 'it').toLowerCase();
  const enabled = lang === 'it';
  let dict = {};
  const load = () => { dict = JSON.parse(fs.readFileSync(path.join(here, 'it.json'), 'utf8')); };

  return {
    name: 'pfm-i18n',
    enforce: 'pre',
    buildStart() { if (enabled) { load(); this.addWatchFile(path.join(here, 'it.json')); } },
    transformIndexHtml(html) { return enabled ? html.replace('<html lang="en">', '<html lang="it">') : html; },
    async transform(code, id) {
      if (!enabled || !/\/src\/.*\.jsx$/.test(id.split('?')[0].split(path.sep).join('/'))) return null;
      if (Object.keys(dict).length === 0) load();
      const t = babel.types;
      // Relative import keeps the build portable (Windows paths, Docker).
      let RUNTIME = path.relative(path.dirname(id.split('?')[0]), RUNTIME_FILE).split(path.sep).join('/');
      if (!RUNTIME.startsWith('.')) RUNTIME = './' + RUNTIME;
      const plugin = () => ({
        visitor: {
          Program: {
            exit(p) {
              if (p.node.body.some(n => n.type === 'ImportDeclaration' && n.source.value === RUNTIME)) return;
              p.unshiftContainer('body', t.importDeclaration(
                [t.importSpecifier(t.identifier('__t'), t.identifier('__t'))], t.stringLiteral(RUNTIME)));
            },
          },
          // English plurals written as  {n} printer{n !== 1 ? 's' : ''} went offline
          // become  {n} {n !== 1 ? 'stampanti' : 'stampante'} {n !== 1 ? 'sono andate…' : 'è andata…'}
          // using the "_plural" (word before) and "_pluralNext" (text after) tables.
          'JSXElement|JSXFragment'(p) {
            const plural = dict._plural || {};
            const next = dict._pluralNext || {};
            const kids = p.node.children;
            for (let i = 1; i < kids.length; i++) {
              const c = kids[i];
              if (c.type !== 'JSXExpressionContainer' || c.expression.type !== 'ConditionalExpression') continue;
              const ce = c.expression;
              const lit = n => n.type === 'StringLiteral' ? n.value : null;
              const a = lit(ce.consequent), b = lit(ce.alternate);
              if (!((a === 's' && b === '') || (a === '' && b === 's'))) continue;
              const prev = kids[i - 1];
              if (prev.type !== 'JSXText') continue;
              const m = prev.value.match(/^([\s\S]*?)((?:[A-Za-z-]+ ){0,2}[A-Za-z-]+)$/);
              if (!m) continue;
              let phrase = null, rest = '';
              const words = m[2].split(' ');
              for (let k = 0; k < words.length; k++) {
                const cand = words.slice(k).join(' ');
                if (Array.isArray(plural[cand])) { phrase = cand; rest = m[1] + words.slice(0, k).join(' ') + (k ? ' ' : ''); break; }
              }
              if (!phrase) continue;
              const [sing, plur] = plural[phrase];
              const pick = (pl, sg) => t.conditionalExpression(ce.test, t.stringLiteral(a === 's' ? pl : sg), t.stringLiteral(a === 's' ? sg : pl));
              prev.value = rest;
              c.expression = pick(plur, sing);
              const after = kids[i + 1];
              if (after && after.type === 'JSXText') {
                const key = after.value.replace(/\s+/g, ' ').trim();
                if (Array.isArray(next[key])) {
                  const lead = /^\s/.test(after.value) ? ' ' : '';
                  kids[i + 1] = t.jsxExpressionContainer(pick(lead + next[key][1], lead + next[key][0]));
                }
              }
            }
          },
          JSXText(p) {
            const raw = p.node.value;
            const key = raw.replace(/\s+/g, ' ').trim();
            // "jsx:<text>" lets static JSX text differ from the same word shown at runtime.
            const it = key && (dict['jsx:' + key] ?? dict[key]);
            if (typeof it !== 'string' || it === '') return;
            const lead = raw.match(/^\s*/)[0].replace(/\n\s*/g, ' ');
            const trail = raw.match(/\s*$/)[0].replace(/\n\s*/g, ' ');
            // Keep JSX whitespace semantics: a leading/trailing run that holds a
            // newline collapses to nothing, a plain space stays a space.
            const l = /\n/.test(raw.match(/^\s*/)[0]) ? '' : lead;
            const r = /\n/.test(raw.match(/\s*$/)[0]) ? '' : trail;
            p.replaceWith(t.jsxExpressionContainer(t.stringLiteral(l + it + r)));
            p.skip();
          },
          JSXExpressionContainer(p) {
            const e = p.node.expression;
            if (e.type === 'JSXEmptyExpression' || e.type === 'JSXElement' || e.type === 'JSXFragment') return;
            if (e.type === 'CallExpression' && e.callee.type === 'Identifier' && e.callee.name === '__t') return;
            const parent = p.parentPath.node;
            const isChild = parent.type === 'JSXElement' || parent.type === 'JSXFragment';
            const isTextAttr = parent.type === 'JSXAttribute' && TEXT_ATTRS.has(parent.name.name);
            if (!isChild && !isTextAttr) return;
            if (e.type === 'StringLiteral') {
              const it = dict[e.value.replace(/\s+/g, ' ').trim()];
              if (typeof it === 'string' && it !== '' && isTextAttr) { p.node.expression = t.stringLiteral(it); p.skip(); return; }
            }
            p.node.expression = t.callExpression(t.identifier('__t'), [e]);
          },
          JSXAttribute(p) {
            const v = p.node.value;
            if (!v || v.type !== 'StringLiteral' || !TEXT_ATTRS.has(p.node.name.name)) return;
            const it = dict[v.value.replace(/\s+/g, ' ').trim()];
            // Expression container: JSX attribute strings do not process escapes like \u2026.
            // skip(): the new container must not be translated a second time below.
            if (typeof it === 'string' && it !== '') { p.node.value = t.jsxExpressionContainer(t.stringLiteral(it)); p.skip(); }
          },
          StringLiteral(p) {
            if (p.node.value !== 'en-US') return;
            const call = p.parentPath.node;
            const c = call.type === 'CallExpression' && call.callee.type === 'MemberExpression' && call.callee.property.name;
            if (c && /^toLocale/.test(c)) p.replaceWith(t.stringLiteral('it-IT'));
          },
          // Dates, times and numbers follow the UI language, not the browser:
          // toLocale*String(), toLocale*String(undefined | [], ...) -> 'it-IT'.
          CallExpression(p) {
            const cal = p.node.callee;
            if (cal.type !== 'MemberExpression' || !/^toLocale(Date|Time)?String$/.test(cal.property.name || '')) return;
            const a0 = p.node.arguments[0];
            if (!a0) { p.node.arguments.push(t.stringLiteral('it-IT')); return; }
            const isDefault = a0 && ((a0.type === 'Identifier' && a0.name === 'undefined') || (a0.type === 'ArrayExpression' && a0.elements.length === 0));
            if (isDefault) p.node.arguments[0] = t.stringLiteral('it-IT');
          },
        },
      });
      const res = await babel.transformAsync(code, {
        filename: id, babelrc: false, configFile: false, sourceMaps: true,
        parserOpts: { plugins: ['jsx'] }, plugins: [plugin],
      });
      return { code: res.code, map: res.map };
    },
  };
}
