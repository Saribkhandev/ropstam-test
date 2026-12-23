# Made-to-measure curtain product page

A Shopify Online Store 2.0 product page, built on Dawn 16.2.0, for curtains priced by size. The customer enters a width, picks a drop and a fabric, and sees the price update as they type. The number of fabric panels is worked out behind the scenes and saved on the order for manufacturing, but never shown on the storefront.

It uses a vanilla JavaScript custom element (`<curtain-configurator>`) and no third-party libraries.

## Where things are

| File | Purpose |
|---|---|
| `sections/curtain-configurator.liquid` | The product section, with fabric swatches as blocks |
| `assets/curtain-pricing.js` | Pricing rules as pure functions |
| `assets/curtain-configurator.js` | The custom element: inputs, live price, add to cart |
| `assets/curtain-configurator.css` | BEM styles, with space reserved so updates cause no layout shift |
| `templates/product.curtain.json` | Product template |
| `snippets/line-item-options.liquid` | Cart line options, without the internal panel option |
| `setup/` | Store setup script, its data, and the exported metaobject schema |
| `tests/` | Tests for the pricing rules and cart payload |

Changes to Dawn's own files are small: the three cart views use `line-item-options`, the cart settings gain "Internal variant option", the default cart type is now the drawer, and the English locale has new strings.

## Set up a fresh store

### Option A: script

You need Node 20 or later and Shopify CLI with the `store execute` command (tested on 5.2.9).

```sh
shopify theme push --store your-store.myshopify.com

shopify store auth --store your-store.myshopify.com --scopes read_products,write_products,read_metaobject_definitions,write_metaobject_definitions,read_metaobjects,write_metaobjects,read_publications,write_publications

node setup/setup-store.mjs your-store.myshopify.com
```

This creates the metaobject definition, three tiers, the product metafield, and a published product with 27 priced variants. Publish the theme so the product can use the `curtain` template.

### Option B: Shopify admin

1. **Metaobject definition.** Go to Settings > Custom data > Metaobjects > Add definition. Name it `Curtain Pricing Tier` with type `curtain_pricing_tier`, turn on Storefront API access, and add these required fields:

   | Key | Type |
   |---|---|
   | `min_width` | Integer |
   | `max_width` | Integer |
   | `panels_required` | Integer |
   | `base_price` | Decimal |
   | `price_per_drop_tier` | Decimal |

2. **Tiers.** Go to Content > Metaobjects and add three entries:

   | min_width | max_width | panels_required | base_price | price_per_drop_tier |
   |---|---|---|---|---|
   | 50 | 120 | 1 | 80 | 15 |
   | 121 | 240 | 2 | 140 | 25 |
   | 241 | 360 | 3 | 200 | 35 |

3. **Product metafield.** Go to Settings > Custom data > Products > Add definition. Name it `Curtain pricing tiers`, set the namespace and key to `custom.curtain_pricing_tiers`, choose type Metaobject > Curtain Pricing Tier, and select "List of entries".
4. **Product.** Create a product with these options, in this order:
   - `Colour`: Ivory, Sage, Navy
   - `Drop`: 150cm, 200cm, 250cm (shortest first)
   - `Fabric Panels`: 1, 2, 3
5. **Variant prices.** Enter the prices from the table in the next section. They are the same for every colour.
6. **Connect it.** In the product's metafields, select all three tiers. Set the theme template to `curtain`.

The exported schema is in [setup/metaobject-schema.json](setup/metaobject-schema.json).

### Changing prices or fabrics

- **Prices:** edit the tier entries, then run the setup script again. It updates variant prices and never overwrites tiers. Add `--check` to only see what is out of date.
- **Fabrics:** add the value to the product's `Colour` option, run the script again to price its variants, then add a Fabric swatch block with the same name in the theme editor.

## How the price is calculated

```
price = base_price + price_per_drop_tier × (drop position − 1)
```

1. The width selects the tier where `min_width ≤ width ≤ max_width`.
2. The tier gives the panel count, base price and drop price.
3. The drop position is its place in the product's `Drop` option. The shortest drop is position 1, so it is included in the base price.

| Width | Panels | 150cm | 200cm | 250cm |
|---|---|---|---|---|
| 50–120cm | 1 | 80 | 95 | 110 |
| 121–240cm | 2 | 140 | 165 | 190 |
| 241–360cm | 3 | 200 | 235 | 270 |

Example: 180cm wide with a 200cm drop is in the second tier, so 140 + 25 × (2 − 1) = **165**, using 2 panels.

The allowed width range comes from the tiers, so extending a tier extends the input. Widths must be whole centimetres. Calculations are done in cents to avoid rounding errors.

## Cart decisions

**The price is a real variant price.** Shopify's Ajax Cart API ignores any price sent by the browser and always charges the variant price. So each combination of colour, drop and panel count is a variant, priced with the formula above. The page calculates the price, finds the matching variant, and adds that variant. The amount shown is the amount charged.

**A mismatch blocks the sale.** If a tier has been edited but the variant prices have not been updated, the page marks that combination unavailable instead of showing one price and charging another. The theme editor shows the reason.

**The payload is JSON**, sent to `/cart/add.js`:

```json
{
  "id": 51684329521249,
  "quantity": 1,
  "properties": {
    "Width": "180cm",
    "Drop": "200cm",
    "_fabric_panels": "2"
  },
  "sections": ["cart-drawer", "cart-icon-bubble"],
  "sections_url": "/products/made-to-measure-linen-curtain"
}
```

- `Width` and `Drop` are visible to the customer in the cart and on the order.
- `_fabric_panels` starts with an underscore, so the storefront hides it while the order keeps it. The variant SKU carries it too, for example `CURTAIN-SAGE-200-2P`.
- Values are strings with units, so they read clearly on the order.
- Different widths become separate cart lines, because Shopify only merges lines with identical properties.

**The cart refreshes in the same request.** `sections` asks Shopify to return the updated cart markup with the add response (bundled section rendering). Dawn's own `renderContents()` then displays it. The drawer and notification cart types both work, and the page cart type redirects to the cart.

**Panels are hidden in the cart.** Dawn lists every variant option on a cart line, which would show "Fabric Panels: 2". The `line-item-options` snippet leaves that option out of the drawer, cart page and notification. It also avoids showing Drop twice.

## Known limits

- Checkout and order emails show the variant title, for example "Sage / 200cm / 2". A theme cannot change that. Email templates can be edited in the admin.
- A request sent directly to the cart API could pair a wide width with a cheaper variant. Preventing that needs a Shopify Function that validates the cart.
- A variant has one price, so two tiers with the same panel count must have the same prices. The setup script stops with an error if they differ.
- In a market with a different currency, the page shows Shopify's converted variant price and skips the mismatch check.
- A market that adjusts prices in the store's own currency would trigger the mismatch block.
- Curtain products must use the `curtain` template. Dawn's default product template and quick add would show the panel option or not work.
- New storefront text is in English only. Other languages fall back to English.

## Tests

```sh
node --test tests/*.test.mjs
shopify theme check
```

Theme check reports many existing Dawn translation issues. The only new ones are the untranslated strings listed above.
