// Lists every translatable string in client/src with its location.
// Usage: node i18n/extract.mjs [--missing]   (--missing: only keys absent from it.json)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babel from '@babel/core';
import { looksTextual, isTranslatablePosition, normKey, templateKey, TEXT_ATTRS } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const dict = JSON.parse(fs.readFileSync(path.join(here, 'it.json'), 'utf8'));
const onlyMissing = process.argv.includes('--missing');
const found = new Map();
const add = (key, kind, file, line) => {
  if (onlyMissing && dict[key] !== undefined) return;
  if (!found.has(key)) found.set(key, { kind, at: [] });
  found.get(key).at.push(`${path.basename(file)}:${line}`);
};

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.(jsx?|mjs)$/.test(e.name) ? [path.join(d, e.name)] : []);
}

for (const file of walk(srcDir)) {
  const code = fs.readFileSync(file, 'utf8');
  const ast = babel.parseSync(code, { filename: file, parserOpts: { plugins: ['jsx'] }, babelrc: false, configFile: false });
  babel.traverse(ast, {
    JSXText(p) {
      if (/[A-Za-z]{2}/.test(p.node.value)) add(normKey(p.node.value), 'jsx', file, p.node.loc.start.line);
    },
    StringLiteral(p) {
      if (p.parentPath.node.type === 'JSXAttribute' && !TEXT_ATTRS.has(p.parentPath.node.name.name)) return;
      if (looksTextual(p.node.value) && isTranslatablePosition(p)) add(normKey(p.node.value), 'str', file, p.node.loc.start.line);
    },
    TemplateLiteral(p) {
      const key = templateKey(p.node);
      if (looksTextual(key.replace(/\{\}/g, '')) && isTranslatablePosition(p)) add(key, 'tpl', file, p.node.loc.start.line);
    },
  });
}
const out = [...found.entries()].map(([k, v]) => `${v.kind}\t${JSON.stringify(k)}\t${v.at.slice(0, 3).join(' ')}`);
console.log(out.join('\n'));
console.error(`${found.size} keys`);
