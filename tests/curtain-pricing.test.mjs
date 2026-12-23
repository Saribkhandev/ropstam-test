import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import '../assets/curtain-pricing.js';

const { normalizeTier, resolveWidth, calculatePrice, findVariant, buildLineItem } = globalThis.CurtainPricing;
const data = JSON.parse(readFileSync(new URL('../setup/curtain-data.json', import.meta.url), 'utf8'));
const tiers = data.tiers.map(normalizeTier);

test('width boundaries resolve to the right panel count', () => {
  const expected = { 50: 1, 120: 1, 121: 2, 180: 2, 240: 2, 241: 3, 360: 3 };
  for (const [width, panels] of Object.entries(expected)) {
    const result = resolveWidth(width, tiers);
    assert.equal(result.status, 'ok', `${width}cm`);
    assert.equal(result.tier.panels, panels, `${width}cm`);
  }
});

test('invalid widths are rejected with a specific status', () => {
  const expected = [
    ['', 'empty'],
    ['   ', 'empty'],
    [undefined, 'empty'],
    ['49', 'too_small'],
    ['0', 'too_small'],
    ['361', 'too_large'],
    ['120.5', 'not_whole'],
    ['-100', 'not_whole'],
    ['1e2', 'not_whole'],
    ['abc', 'not_whole'],
  ];
  for (const [value, status] of expected) assert.equal(resolveWidth(value, tiers).status, status, `"${value}"`);
});

test('a width between two tiers is not priced', () => {
  assert.equal(resolveWidth('150', [tiers[0], tiers[2]]).status, 'no_tier');
});

test('tier order does not matter', () => {
  assert.equal(resolveWidth('180', [...tiers].reverse()).tier.panels, 2);
});

test('price is the base plus one drop price per step after the shortest', () => {
  const prices = tiers.map((tier) => [0, 1, 2].map((dropIndex) => calculatePrice(tier, dropIndex)));
  assert.deepEqual(prices, [
    [8000, 9500, 11000],
    [14000, 16500, 19000],
    [20000, 23500, 27000],
  ]);
});

test('decimal prices do not drift', () => {
  const tier = normalizeTier({ ...data.tiers[0], base_price: '19.99', price_per_drop_tier: '0.1' });
  assert.equal(calculatePrice(tier, 2), 2019);
});

test('the variant is matched on fabric, drop and hidden panel count', () => {
  const variants = [
    { id: 1, colour: 'Ivory', drop: '200cm', panels: '1' },
    { id: 2, colour: 'Ivory', drop: '200cm', panels: '2' },
    { id: 3, colour: 'Navy', drop: '200cm', panels: '2' },
  ];
  assert.equal(findVariant(variants, { colour: 'Ivory', drop: '200cm', panels: 2 }).id, 2);
  assert.equal(findVariant(variants, { colour: 'Ivory', drop: '250cm', panels: 2 }), undefined);
});

test('the cart payload has visible dimensions and a private panel count', () => {
  assert.deepEqual(buildLineItem({ variantId: 42, width: 180, drop: '200cm', panels: 2 }), {
    id: 42,
    quantity: 1,
    properties: { Width: '180cm', Drop: '200cm', _fabric_panels: '2' },
  });
});
