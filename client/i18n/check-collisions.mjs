// Safety check: lists dictionary keys that ALSO appear somewhere a translation is
// never applied (comparisons, object keys, case labels, non-text attributes...).
// Such a key could be a logic value, so translating it might break behavior.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babel from '@babel/core';
import { isTranslatablePosition, normKey, TEXT_ATTRS } from './rules.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const dict = JSON.parse(fs.readFileSync(path.join(here, 'it.json'), 'utf8'));
const keys = new Set(process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8').split('\n').map(l => l.split('\t')[1]).filter(Boolean).map(s => JSON.parse(s)) : Object.keys(dict));
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.(jsx?|mjs)$/.test(e.name) ? [path.join(d, e.name)] : []);
let n = 0;
for (const file of walk(path.join(here, '..', 'src'))) {
  const ast = babel.parseSync(fs.readFileSync(file, 'utf8'), { filename: file, parserOpts: { plugins: ['jsx'] }, babelrc: false, configFile: false });
  babel.traverse(ast, { StringLiteral(p) {
    const k = normKey(p.node.value);
    if (!keys.has(k)) return;
    const textAttr = p.parentPath.node.type === 'JSXAttribute' && TEXT_ATTRS.has(p.parentPath.node.name.name);
    if (textAttr || (p.parentPath.node.type !== 'JSXAttribute' && isTranslatablePosition(p))) return;
    n++; console.log(`${JSON.stringify(k)}\t${path.basename(file)}:${p.node.loc.start.line}\t${p.parentPath.node.type}`);
  } });
}
console.error(`${n} collisions`);
