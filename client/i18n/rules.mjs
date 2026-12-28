// Shared selection rules for the build-time Italian translation.
// Used by vite-plugin-i18n.mjs (applies the dictionary) and extract.mjs
// (lists every candidate string so the dictionary can be kept complete).
// Only strings that match a dictionary key exactly are ever replaced, and
// strings in comparisons, object keys, imports and non-text JSX attributes
// are never touched, so logic values cannot be changed by a translation.

export const TEXT_ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label']);

const SKIP_CALLEES = new Set(['fetch', 'require', 'URL', 'URLSearchParams', 'addEventListener',
  'removeEventListener', 'dispatchEvent', 'CustomEvent', 'getItem', 'setItem', 'removeItem',
  'querySelector', 'getElementById', 'append', 'set', 'get', 'has', 'open', 'setRequestHeader',
  'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'padStart', 'split', 'join',
  'replace', 'includes', 'startsWith', 'endsWith', 'indexOf', 'match', 'test', 'localeCompare']);

export function normKey(s) {
  return s.replace(/\s+/g, ' ').trim();
}

export function looksTextual(s) {
  const k = normKey(s);
  if (!/[A-Za-z]{2}/.test(k)) return false;
  if (/^(https?:|\/|#|\.\/|\.\.\/)/.test(k)) return false;
  if (/^[a-z0-9_.\-:]+$/.test(k)) return false; // identifiers, css keywords, enum values
  if (/^[A-Z0-9_]+$/.test(k) && k.length > 1 && !/^[A-Z][a-z]/.test(k)) return false; // CONSTANT_CASE statuses
  if (/(^|\s)\d+(px|ms|s|%|em|rem)\b/.test(k) && !/\s[a-z]{3,}\s/.test(k)) return false; // css values
  if (/^(rgba?|hsla?|var|calc|linear-gradient)\(/.test(k)) return false;
  if (/\b(solid|dashed|flex|grid|absolute|relative|ellipsis|nowrap|pointer|center)\b/.test(k) && !/[A-Z]/.test(k)) return false;
  return true;
}

function calleeName(call) {
  const c = call.callee;
  if (!c) return '';
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return '';
}

// Returns true when a StringLiteral / TemplateLiteral at `path` is in a position
// where replacing it could only change what the user reads.
export function isTranslatablePosition(path) {
  const p = path.parentPath;
  if (!p) return false;
  const pn = p.node;
  switch (pn.type) {
    case 'ImportDeclaration': case 'ExportNamedDeclaration': case 'ExportAllDeclaration':
    case 'SwitchCase': case 'TSLiteralType': case 'TaggedTemplateExpression':
      return false;
    case 'BinaryExpression':
      if (['===', '!==', '==', '!=', 'in', 'instanceof', '<', '>', '<=', '>='].includes(pn.operator)) return false;
      break;
    case 'ObjectProperty':
      if (pn.key === path.node) return false;
      break;
    case 'MemberExpression': case 'OptionalMemberExpression':
      if (pn.property === path.node) return false;
      break;
    case 'JSXAttribute':
      return TEXT_ATTRS.has(pn.name.name);
    case 'JSXExpressionContainer': {
      const gp = p.parentPath;
      if (gp && gp.node.type === 'JSXAttribute') return TEXT_ATTRS.has(gp.node.name.name);
      break;
    }
    case 'CallExpression': case 'NewExpression': case 'OptionalCallExpression':
      if (SKIP_CALLEES.has(calleeName(pn))) return false;
      break;
    default:
  }
  // Inside a style={{...}} object or a JSX attribute that is not text: never.
  let cur = path.parentPath;
  while (cur) {
    const n = cur.node;
    if (n.type === 'JSXAttribute') return TEXT_ATTRS.has(n.name.name);
    if (n.type === 'ObjectProperty' && n.key && (n.key.name || n.key.value) &&
        /(^style$|Style$|^color$|^bg$|^border|^background)/.test(n.key.name || n.key.value)) return false;
    if (n.type === 'CallExpression' && SKIP_CALLEES.has(calleeName(n))) return false;
    if (n.type === 'Program' || n.type.endsWith('Function') || n.type === 'FunctionDeclaration' ||
        n.type === 'ArrowFunctionExpression' || n.type === 'ClassMethod') break;
    cur = cur.parentPath;
  }
  return true;
}

export function templateKey(node) {
  return normKey(node.quasis.map(q => q.value.cooked).join('{}'));
}
