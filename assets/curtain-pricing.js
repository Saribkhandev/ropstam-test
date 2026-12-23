/**
 * Pure pricing rules for made-to-measure curtains. No DOM access, so the storefront element, the store setup
 * script and the tests all run this same file.
 *
 * price = base_price + price_per_drop_tier × (drop position − 1)
 */
(() => {
  // Prices are compared in cents, as Liquid reports them, to avoid floating point drift.
  const toCents = (amount) => Math.round(Number(amount) * 100);

  const normalizeTier = (tier) => ({
    minWidth: Number(tier.min_width),
    maxWidth: Number(tier.max_width),
    panels: Number(tier.panels_required),
    baseCents: toCents(tier.base_price),
    dropStepCents: toCents(tier.price_per_drop_tier),
  });

  const getWidthRange = (tiers) => ({
    min: Math.min(...tiers.map((tier) => tier.minWidth)),
    max: Math.max(...tiers.map((tier) => tier.maxWidth)),
  });

  /** Returns `{ status, width?, tier? }`. Only the `ok` status can be priced. */
  const resolveWidth = (rawValue, tiers) => {
    const value = String(rawValue ?? '').trim();
    if (value === '') return { status: 'empty' };
    if (!/^\d+$/.test(value)) return { status: 'not_whole' };

    const width = Number(value);
    const { min, max } = getWidthRange(tiers);
    if (width < min) return { status: 'too_small', width };
    if (width > max) return { status: 'too_large', width };

    const tier = tiers.find(({ minWidth, maxWidth }) => width >= minWidth && width <= maxWidth);
    return tier ? { status: 'ok', width, tier } : { status: 'no_tier', width };
  };

  /** `dropIndex` is zero-based: the shortest drop is included in the base price. */
  const calculatePrice = (tier, dropIndex) => tier.baseCents + tier.dropStepCents * dropIndex;

  const findVariant = (variants, { colour, drop, panels }) =>
    variants.find(
      (variant) => variant.colour === colour && variant.drop === drop && Number(variant.panels) === panels
    );

  /** Keys starting with an underscore are stored on the order but hidden from the customer. */
  const buildLineItem = ({ variantId, width, drop, panels }) => ({
    id: variantId,
    quantity: 1,
    properties: {
      Width: `${width}cm`,
      Drop: drop,
      _fabric_panels: String(panels),
    },
  });

  globalThis.CurtainPricing = {
    normalizeTier,
    getWidthRange,
    resolveWidth,
    calculatePrice,
    findVariant,
    buildLineItem,
  };
})();
