// Light theme for the React client (fork, docs/web-app.md "Theme"), with no change to the
// colours written in the source files.
//
// The UI is styled with hard-coded dark hex colours in inline style objects. At build
// time every lowercase #rrggbb inside a JS string or template literal under src/ becomes
// var(--t-rrggbb, #rrggbb): with no variable defined (dark theme, the default) the
// fallback is exactly the original colour. For the light theme, a stylesheet defines
// --t-rrggbb under [data-theme="light"] for every colour found in src/, with its lightness
// flipped (dark backgrounds become light, light text becomes dark), keeping hue and
// saturation. Saturated mid-tone accents (solid buttons, status blues and greens) keep
// their colour so white text on them stays readable.
//
// Left untouched: form values (value= / defaultValue=), uppercase hex (spool colours and
// other data), 3- and 8-digit hex.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babel from '@babel/core';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');
const HEX = /#([0-9a-f]{6})(?![0-9a-fA-F])/g;
const VALUE_ATTRS = new Set(['value', 'defaultValue']);
export const PEARL = '#e4e8ee';

function hexToHsl(hex) {
  const n = parseInt(hex, 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const f = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) { r = g = b = l; } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3);
  }
  return '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

// The light-theme value of one dark-theme colour.
export function lightOf(hex) {
  const [h, s, l] = hexToHsl(hex);
  // Saturated mid-tone accents keep their colour (button fills, status colours).
  if (s > 0.45 && l >= 0.33 && l <= 0.5) return '#' + hex;
  // Neumorphic light theme (2026-12-30, approved mockup): every neutral or blue-grey
  // dark surface becomes the same pearl grey, so cards stand out by their shadows
  // (index.css) rather than by colour; dark neutral borders become a soft grey line.
  // Tinted status surfaces (green, red, amber...) keep a pale tint below.
  const blueGrey = h >= 0.52 && h <= 0.72;
  if (l < 0.2 && (s < 0.3 || blueGrey)) return PEARL;
  if (l >= 0.12 && l < 0.3 && (s < 0.3 || (blueGrey && s < 0.5))) return '#d3d9e2';
  // Page and card backgrounds: very light, barely tinted.
  if (l < 0.12) return hslToHex(h, Math.min(s, 0.25), 0.965 - l * 0.4);
  let nl = 1 - l;
  // Dark tinted surfaces become pale, not pastel-saturated.
  const ns = l < 0.25 ? Math.min(s, 0.3) : s;
  // Dim text on dark (#475569) must stay dim but readable on white.
  if (l > 0.3 && l < 0.5) nl = Math.min(nl, 0.6);
  return hslToHex(h, ns, Math.max(0.12, Math.min(0.97, nl)));
}

function collectColours() {
  const found = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(jsx|js|css)$/.test(e.name)) for (const m of fs.readFileSync(p, 'utf8').matchAll(HEX)) found.add(m[1]);
    }
  };
  walk(SRC);
  // index.html body colours too.
  ['0a0f1a', 'e2e8f0'].forEach(c => found.add(c));
  return [...found].sort();
}

export function lightThemeCss() {
  const vars = collectColours().map(c => `--t-${c}:${lightOf(c)};`).join('');
  return `[data-theme="light"]{${vars}color-scheme:light;}`;
}

function replaceIn(str) {
  return str.replace(HEX, (_, h) => `var(--t-${h}, #${h})`);
}

export default function themePlugin() {
  return {
    name: 'pfm-theme',
    enforce: 'pre',
    transformIndexHtml(html) {
      return html.replace('</head>', `<style id="pfm-theme">${lightThemeCss()}</style></head>`);
    },
    async transform(code, id) {
      const file = id.split('?')[0].split(path.sep).join('/');
      if (!/\/src\/.*\.jsx?$/.test(file) || !HEX.test(code)) return null; // index.css is written with var() directly
      HEX.lastIndex = 0;
      const plugin = () => ({
        visitor: {
          StringLiteral(p) {
            if (p.parent.type === 'ImportDeclaration') return;
            // A form value (value={x || '#000000'} on a colour input) is data, not a style.
            const attr = p.findParent(q => q.isJSXAttribute());
            if (attr && VALUE_ATTRS.has(attr.node.name.name)) return;
            if (p.parent.type === 'ObjectProperty' && p.parent.key === p.node) return;
            const v = replaceIn(p.node.value);
            if (v !== p.node.value) { p.replaceWith(babel.types.stringLiteral(v)); p.skip(); }
          },
          TemplateElement(p) {
            const attr = p.findParent(q => q.isJSXAttribute());
            if (attr && VALUE_ATTRS.has(attr.node.name.name)) return;
            const raw = replaceIn(p.node.value.raw);
            if (raw !== p.node.value.raw) p.node.value = { raw, cooked: replaceIn(p.node.value.cooked ?? p.node.value.raw) };
          },
        },
      });
      const out = await babel.transformAsync(code, {
        filename: id, babelrc: false, configFile: false, sourceMaps: true,
        parserOpts: { plugins: ['jsx'] }, plugins: [plugin],
      });
      return out ? { code: out.code, map: out.map } : null;
    },
  };
}
