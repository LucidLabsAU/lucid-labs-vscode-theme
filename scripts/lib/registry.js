'use strict';

/**
 * Reads VS Code's colour registry out of its TypeScript source and proposes a
 * template value for each colour the templates lack. Used by sync-registry.js.
 */

/**
 * @typedef {{ id: string, defaults: string, deprecated: boolean, needsTransparency: boolean }} RegistryColour
 * @typedef {{ colours: Map<string, RegistryColour>, variables: Map<string, string> }} Registry
 */

/**
 * Split source on top-level commas, starting just after an opening bracket and
 * stopping at its match. Strings and comments are skipped as units.
 *
 * @param {string} src
 * @param {number} start index just past the opening bracket
 * @returns {string[]}
 */
function splitArgs(src, start) {
  const args = [];
  let depth = 0;
  let current = '';
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i === 0) break;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1;
      current += src.slice(i, j + 1);
      i = j;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch) && depth-- === 0) break;
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

/**
 * @param {string[]} sources TypeScript file contents
 * @returns {Registry}
 */
function parseRegistry(sources) {
  /** @type {Registry} */
  const registry = { colours: new Map(), variables: new Map() };
  const call = /(?:\bconst\s+(\w+)(?:\s*:[^=]+)?\s*=\s*)?\bregisterColor\(/g;
  for (const src of sources) {
    for (const match of src.matchAll(call)) {
      const args = splitArgs(src, match.index + match[0].length);
      const id = /^(['"`])([\w.-]+)\1$/.exec(args[0] || '');
      if (!id) continue;
      registry.colours.set(id[2], {
        id: id[2],
        defaults: args[1] || 'null',
        needsTransparency: args[3] === 'true',
        deprecated: Boolean(args[4]),
      });
      if (match[1]) registry.variables.set(match[1], id[2]);
    }
  }
  return registry;
}

/**
 * Scale a template value's alpha: `{{accent}}80` at 0.5 becomes `{{accent}}40`.
 *
 * @param {string} value
 * @param {number} factor
 */
function scaleAlpha(value, factor) {
  const match = /^(\{\{[^}]+\}\})([0-9A-Fa-f]{2})?$/.exec(value);
  if (!match) return value;
  const alpha = (match[2] ? parseInt(match[2], 16) : 255) * factor;
  return match[1] + Math.round(alpha).toString(16).padStart(2, '0').toUpperCase();
}

/**
 * Follow a colour's upstream default to a colour the template already maps, so
 * the new key inherits the brand's treatment of its closest relative.
 *
 * @param {string} expr
 * @param {'dark' | 'light'} variant
 * @param {Registry} registry
 * @param {Map<string, string>} mapped
 * @param {number} [depth]
 * @returns {string | null}
 */
function inheritValue(expr, variant, registry, mapped, depth = 0) {
  if (depth > 10) return null;
  const follow = (/** @type {string} */ next) => inheritValue(next, variant, registry, mapped, depth + 1);
  const text = expr.trim();

  if (text.startsWith('{')) {
    const prop = splitArgs(text, 1).find((p) => new RegExp(`^${variant}\\s*:`).test(p));
    return prop ? follow(prop.slice(prop.indexOf(':') + 1)) : null;
  }
  if (text === 'Color.transparent' || /^['"]#0{8}['"]$/.test(text)) return '{{background}}00';

  const fn = /^(transparent|lighten|darken|opaque|lessProminent)\(/.exec(text);
  if (fn) {
    const args = splitArgs(text, fn[0].length);
    const base = follow(args[0] || 'null');
    const factor = Number(args[1]);
    return base && fn[1] === 'transparent' && factor >= 0 && factor <= 1 ? scaleAlpha(base, factor) : base;
  }

  const literal = /^['"]([\w.-]+)['"]$/.exec(text);
  const id = literal ? literal[1] : registry.variables.get(text);
  if (!id) return null;
  const known = mapped.get(id);
  if (known) return known;
  const parent = registry.colours.get(id);
  return parent ? follow(parent.defaults) : null;
}

/**
 * Last resort when upstream has no themeable default: judge by the key's name.
 *
 * @param {string} id
 * @returns {string}
 */
function valueFromName(id) {
  if (/background/i.test(id)) return /hover/i.test(id) ? '{{backgroundHover}}' : '{{backgroundPanel}}';
  if (/border|separator|divider|outline/i.test(id)) return '{{accent}}30';
  if (/error|deleted|removed|fail/i.test(id)) return '{{error}}';
  if (/warning/i.test(id)) return '{{warning}}';
  if (/success|added|passed/i.test(id)) return '{{success}}';
  if (/foreground/i.test(id)) return '{{foreground}}';
  return '{{accent}}';
}

/**
 * @param {string} id
 * @param {'dark' | 'light'} variant
 * @param {Registry} registry
 * @param {Map<string, string>} mapped
 * @param {Record<string, string | { dark: string, light: string }>} overrides
 * @returns {{ value: string, source: 'override' | 'inherited' | 'name' }}
 */
function proposeValue(id, variant, registry, mapped, overrides) {
  const override = overrides[id];
  if (override) return { value: typeof override === 'string' ? override : override[variant], source: 'override' };

  const colour = registry.colours.get(id);
  const inherited = colour ? inheritValue(colour.defaults, variant, registry, mapped) : null;
  let value = inherited || valueFromName(id);
  if (colour?.needsTransparency && value.endsWith('}}')) value += '30';
  return { value, source: inherited ? 'inherited' : 'name' };
}

/**
 * Insert a key after its closest existing relative, else at the end of `colors`.
 *
 * @param {string} template JSONC text
 * @param {string} id
 * @param {string} value
 * @returns {string}
 */
function insertKey(template, id, value) {
  const lines = template.split('\n');
  const end = lines.findIndex((line) => line.includes('"tokenColors"'));
  const group = id.split('.')[0];
  let at = -1;
  let last = -1;
  for (let i = 0; i < (end < 0 ? lines.length : end); i++) {
    const key = /^    "([\w.-]+)":\s*"/.exec(lines[i]);
    if (!key) continue;
    last = i;
    if (key[1].split('.')[0] === group) at = i;
  }
  const index = at < 0 ? last : at;
  // The anchor may be the final entry, with no trailing comma of its own.
  lines[index] = lines[index].replace(/"(\s*)(\/\/.*)?$/, '",$1$2');
  lines.splice(index + 1, 0, `    "${id}": "${value}",`);
  return lines.join('\n');
}

/**
 * @param {string} template JSONC text
 * @param {string} id
 * @returns {string}
 */
function removeKey(template, id) {
  return template
    .split('\n')
    .filter((line) => !line.startsWith(`    "${id}":`))
    .join('\n');
}

module.exports = { splitArgs, parseRegistry, inheritValue, valueFromName, proposeValue, insertKey, removeKey };
