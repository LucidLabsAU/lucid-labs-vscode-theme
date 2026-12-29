#!/usr/bin/env node

/**
 * Bring the templates level with a VS Code release's colour registry: map
 * colours it added, drop colours it removed, regenerate every theme, bump
 * every extension and refresh the counts quoted in the docs.
 *
 * New colours take, in order: a value from registry-overrides.json, the value
 * of the colour they default to upstream, or a guess from their name. A guessed
 * or inherited foreground that is hard to read falls back to {{foreground}}.
 *
 * Usage:
 *   node scripts/sync-registry.js                    # latest stable release
 *   node scripts/sync-registry.js --version 1.151.1
 *   node scripts/sync-registry.js --source <dir>     # an unpacked source tree (needs --version)
 *   node scripts/sync-registry.js --summary <file>   # write a Markdown summary when something changed
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseJsonc } = require('./lib/jsonc');
const { parseRegistry, proposeValue, insertKey, removeKey } = require('./lib/registry');
const { contrastRatio } = require('./check-contrast');

const ROOT = path.join(__dirname, '..');
const EXTENSIONS_DIR = path.join(ROOT, 'extensions');
const DOCS = ['README.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
/** @type {('dark' | 'light')[]} */
const VARIANTS = ['dark', 'light'];

// A larger swing than this means the parser no longer understands upstream.
const MAX_ADDED = 80;
const MAX_REMOVED = 40;
const MIN_READABLE = 3;

/** @param {string} variant */
const templatePath = (variant) => path.join(ROOT, 'templates', `base-${variant}.jsonc`);

/** @returns {Promise<string>} */
async function latestVersion() {
  const res = await fetch('https://update.code.visualstudio.com/api/releases/stable');
  if (!res.ok) throw new Error(`VS Code release list returned ${res.status}`);
  const [version] = /** @type {string[]} */ (await res.json());
  return version;
}

/**
 * @param {string} version
 * @param {string} dir
 */
async function downloadSource(version, dir) {
  const res = await fetch(`https://codeload.github.com/microsoft/vscode/tar.gz/refs/tags/${version}`);
  if (!res.ok) throw new Error(`VS Code ${version} source returned ${res.status}`);
  const archive = path.join(dir, 'vscode.tar.gz');
  fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', archive, '-C', dir, '--strip-components=1']);
  fs.rmSync(archive);
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function readSources(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts') && !/[\\/]test([\\/]|$)/.test(path.relative(dir, e.parentPath)))
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .filter((src) => src.includes('registerColor('));
}

/**
 * Every colour id a release accepts beyond the statically registered ones:
 * those contributed by built-in extensions, and upstream's own variable list,
 * which also covers ids that are built at runtime.
 *
 * @param {string} dir
 */
function readOtherIds(dir) {
  const contributed = new Set();
  for (const ext of fs.readdirSync(path.join(dir, 'extensions'))) {
    const manifest = path.join(dir, 'extensions', ext, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    for (const colour of JSON.parse(fs.readFileSync(manifest, 'utf8')).contributes?.colors || []) contributed.add(colour.id);
  }
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'build/lib/stylelint/vscode-known-variables.json'), 'utf8'));
  return { contributed, variables: new Set(list.colors) };
}

/** @param {string} script @param {string[]} [args] */
const run = (script, args = []) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], { stdio: ['ignore', 'ignore', 'inherit'] });

/**
 * Worst contrast of a foreground key against its own background across every
 * generated theme of a variant.
 *
 * @param {string} id
 * @param {string} variant
 */
function worstContrast(id, variant) {
  const partner = id.replace(/foreground$/i, (word) => (word[0] === 'F' ? 'Background' : 'background'));
  let worst = Infinity;
  for (const ext of fs.readdirSync(EXTENSIONS_DIR)) {
    const dir = path.join(EXTENSIONS_DIR, ext, 'themes');
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const theme = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (theme.type !== variant || !theme.colors?.[id]) continue;
      // A see-through background shows the side bar, not its own colour.
      const own = theme.colors[partner];
      const background = own && own.length === 7 ? own : theme.colors['sideBar.background'];
      worst = Math.min(worst, contrastRatio(theme.colors[id].slice(0, 7), background));
    }
  }
  return worst;
}

async function main() {
  const args = process.argv.slice(2);
  const option = (/** @type {string} */ name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const source = option('--source');
  if (source && !option('--version')) throw new Error('--source needs --version');
  const version = option('--version') || (await latestVersion());

  const temp = source ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-registry-'));
  const dir = source || /** @type {string} */ (temp);
  let registry, other;
  try {
    if (temp) await downloadSource(version, temp);
    registry = parseRegistry(readSources(path.join(dir, 'src/vs')));
    other = readOtherIds(dir);
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
  }

  const overrides = JSON.parse(fs.readFileSync(path.join(__dirname, 'registry-overrides.json'), 'utf8'));
  const current = [...registry.colours.values()].filter((c) => !c.deprecated).map((c) => c.id);
  const wanted = new Set([...current, ...other.contributed]);
  /** @param {string} id */
  const exists = (id) =>
    registry.colours.has(id) || other.contributed.has(id) || other.variables.has(`--vscode-${id.replace(/\./g, '-')}`);

  /** @type {Record<string, string>} */
  const templates = {};
  /** @type {Map<string, Record<string, { value: string, source: string }>>} */
  const added = new Map();
  const removed = new Set();
  let total = 0;

  for (const variant of VARIANTS) {
    let text = fs.readFileSync(templatePath(variant), 'utf8');
    const colours = /** @type {{ colors: Record<string, string> }} */ (parseJsonc(text)).colors;
    const mapped = new Map(Object.entries(colours));
    const missing = [...wanted].filter((id) => !mapped.has(id));
    const gone = [...mapped.keys()].filter((id) => !exists(id) || registry.colours.get(id)?.deprecated);
    if (missing.length > MAX_ADDED || gone.length > MAX_REMOVED) {
      throw new Error(`Implausible change for ${variant}: ${missing.length} added, ${gone.length} removed. Check the registry parser.`);
    }
    for (const id of missing) {
      const proposal = proposeValue(id, variant, registry, mapped, overrides);
      text = insertKey(text, id, proposal.value);
      added.set(id, { ...added.get(id), [variant]: proposal });
    }
    for (const id of gone) {
      text = removeKey(text, id);
      removed.add(id);
    }
    total = Object.keys(/** @type {{ colors: object }} */ (parseJsonc(text)).colors).length;
    if (total !== mapped.size + missing.length - gone.length) throw new Error(`Template edit for ${variant} lost or duplicated keys`);
    templates[variant] = text;
  }

  if (added.size === 0 && removed.size === 0) {
    console.log(`Templates already match VS Code ${version}.`);
    return;
  }

  const save = () => VARIANTS.forEach((variant) => fs.writeFileSync(templatePath(variant), templates[variant]));
  save();
  run('generate.js');

  for (const [id, proposals] of added) {
    if (!/foreground$/i.test(id)) continue;
    for (const variant of VARIANTS) {
      const proposal = proposals[variant];
      if (!proposal || proposal.source === 'override' || worstContrast(id, variant) >= MIN_READABLE) continue;
      templates[variant] = insertKey(removeKey(templates[variant], id), id, '{{foreground}}');
      proposals[variant] = { value: '{{foreground}}', source: 'contrast' };
    }
  }
  save();

  const release = version.split('.').slice(0, 2).join('.');
  for (const doc of DOCS) {
    const file = path.join(ROOT, doc);
    const text = fs
      .readFileSync(file, 'utf8')
      .replace(/VS Code \d+\.\d+ colour registry/g, `VS Code ${release} colour registry`)
      .replace(/\d+( (?:UI|VS Code)? ?colour keys)/g, `${total}$1`);
    fs.writeFileSync(file, text);
  }

  const counts = [added.size && `${added.size} added`, removed.size && `${removed.size} removed`].filter(Boolean).join(', ');
  run('bump-versions.js', ['--minor', '-m', `Track the VS Code ${release} colour registry (${counts})`]);
  run('generate.js');

  const summary = [
    `Brings the templates level with the VS Code ${version} colour registry: ${counts}, ${total} keys in total.`,
    '',
    ...(added.size ? ['| Added | Dark | Light | Mapped by |', '| --- | --- | --- | --- |'] : []),
    ...[...added].map(([id, p]) => {
      const sources = [...new Set(VARIANTS.map((v) => p[v]?.source).filter(Boolean))].join(', ');
      return `| \`${id}\` | \`${p.dark?.value ?? 'unchanged'}\` | \`${p.light?.value ?? 'unchanged'}\` | ${sources} |`;
    }),
    ...(removed.size ? ['', `Removed: ${[...removed].map((id) => `\`${id}\``).join(', ')}`] : []),
    '',
    'To change a mapping, edit the templates directly.',
    '',
  ].join('\n');
  console.log(summary);
  const summaryFile = option('--summary');
  if (summaryFile) fs.writeFileSync(summaryFile, summary);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
