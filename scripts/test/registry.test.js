'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { parseRegistry, proposeValue, insertKey, removeKey } = require('../lib/registry');

const SOURCE = `
export const BASE = registerColor('base.background', { dark: '#111', light: '#fff' }, localize('b', "Base, with (brackets)."));
export const CHILD: ColorIdentifier = registerColor(
	'child.background', // a comment, with a comma
	{ dark: transparent(BASE, 0.5), light: BASE }, localize('c', 'It\\'s a child'));
registerColor('clear.background', Color.transparent, 'x');
registerColor('fresh.errorForeground', null, 'x');
registerColor('see.background', null, 'x', true);
registerColor('old.background', BASE, 'x', false, localize('d', 'Gone'));
`;
const registry = parseRegistry([SOURCE]);
const mapped = new Map([['base.background', '{{accent}}80']]);
const propose = (id, variant = 'dark', overrides = {}) => proposeValue(id, variant, registry, mapped, overrides);

test('parseRegistry finds every call and flags deprecated colours', () => {
  assert.strictEqual(registry.colours.size, 6);
  assert.deepStrictEqual([...registry.colours.values()].filter((c) => c.deprecated).map((c) => c.id), ['old.background']);
});

test('a new colour inherits the mapping of its upstream default', () => {
  assert.deepStrictEqual(propose('child.background', 'light'), { value: '{{accent}}80', source: 'inherited' });
});

test('transparent() scales the inherited alpha', () => {
  assert.strictEqual(propose('child.background').value, '{{accent}}40');
});

test('a transparent default stays transparent', () => {
  assert.strictEqual(propose('clear.background').value, '{{background}}00');
});

test('a colour with no usable default is mapped by name', () => {
  assert.deepStrictEqual(propose('fresh.errorForeground'), { value: '{{error}}', source: 'name' });
});

test('a colour that must be see-through gets an alpha', () => {
  assert.strictEqual(propose('see.background').value, '{{backgroundPanel}}30');
});

test('overrides win and may differ per variant', () => {
  const overrides = { 'child.background': { dark: '{{info}}', light: '{{error}}' } };
  assert.deepStrictEqual(propose('child.background', 'light', overrides), { value: '{{error}}', source: 'override' });
});

const TEMPLATE = '{\n  "colors": {\n    "a.one": "{{x}}",\n    "b.one": "{{x}}"\n  },\n  "tokenColors": []\n}';

test('insertKey places a key beside its group and repairs the comma', () => {
  assert.match(insertKey(TEMPLATE, 'a.two', '{{y}}'), /"a\.one": "\{\{x\}\}",\n {4}"a\.two": "\{\{y\}\}",\n {4}"b\.one"/);
  assert.match(insertKey(TEMPLATE, 'c.one', '{{y}}'), /"b\.one": "\{\{x\}\}",\n {4}"c\.one"/);
});

test('removeKey drops only the exact key', () => {
  const out = removeKey(TEMPLATE, 'a.one');
  assert.ok(!out.includes('a.one') && out.includes('b.one'));
});
