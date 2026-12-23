/**
 * Creates the curtain metaobject, tiers, metafield and product on a store, then keeps variant prices in step with
 * the tiers. Safe to re-run: tiers that already exist are never overwritten.
 *
 *   node setup/setup-store.mjs your-store.myshopify.com [--check]
 *
 * --check only reports what is out of sync. Requires `shopify store auth` first (see README).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../assets/curtain-pricing.js';

const { normalizeTier, calculatePrice, findVariant } = globalThis.CurtainPricing;
const data = JSON.parse(readFileSync(new URL('./curtain-data.json', import.meta.url), 'utf8'));
const { metaobject, metafield, product: productData } = data;
const { colour, drop, panels } = productData.options;

const store = process.argv[2];
const checkOnly = process.argv.includes('--check');
if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(store ?? '')) {
  console.error('Usage: node setup/setup-store.mjs your-store.myshopify.com [--check]');
  process.exit(1);
}

const workDir = mkdtempSync(join(tmpdir(), 'curtain-setup-'));
process.on('exit', () => rmSync(workDir, { recursive: true, force: true }));

function graphql(query, variables = {}) {
  const files = ['query.graphql', 'variables.json', 'result.json'].map((name) => join(workDir, name));
  const [queryFile, variableFile, outputFile] = files;
  rmSync(outputFile, { force: true });
  writeFileSync(queryFile, query);
  writeFileSync(variableFile, JSON.stringify(variables));

  const args = ['store', 'execute', '--store', store, '--query-file', queryFile, '--variable-file', variableFile];
  args.push('--output-file', outputFile, '--json', '--no-input');
  if (query.trimStart().startsWith('mutation')) args.push('--allow-mutations');

  // On Windows `shopify` is a .cmd file, which only runs through a shell, so quote the arguments.
  const windows = process.platform === 'win32';
  const run = spawnSync('shopify', windows ? args.map((arg) => `"${arg}"`) : args, {
    shell: windows,
    encoding: 'utf8',
  });
  if (run.status !== 0) throw new Error(`Shopify CLI failed:\n${run.stderr || run.stdout || run.error}`);

  const result = JSON.parse(readFileSync(outputFile, 'utf8'));
  const payload = result.data ?? result;
  const userErrors = Object.values(payload).flatMap((value) => value?.userErrors ?? []);
  if (result.errors?.length || userErrors.length) {
    throw new Error(`Shopify rejected the request:\n${JSON.stringify(result.errors ?? userErrors, null, 2)}`);
  }
  return payload;
}

const PRODUCT_FIELDS = `
  id handle onlineStorePreviewUrl
  options { name optionValues { name } }
  variants(first: 250) { nodes { id price selectedOptions { name value } } }
  tiers: metafield(namespace: "${metafield.namespace}", key: "${metafield.key}") {
    references(first: 50) { nodes { ... on Metaobject { id handle fields { key value } } } }
  }`;

const readState = () =>
  graphql(
    `query State($type: String!, $product: ProductIdentifierInput!) {
      definition: metaobjectDefinitionByType(type: $type) { id }
      entries: metaobjects(type: $type, first: 50) { nodes { id handle fields { key value } } }
      metafieldDefinitions(ownerType: PRODUCT, namespace: "${metafield.namespace}", key: "${metafield.key}", first: 1) {
        nodes { id }
      }
      product: productByIdentifier(identifier: $product) { ${PRODUCT_FIELDS} }
      publications(first: 20) { nodes { id name } }
    }`,
    { type: metaobject.type, product: { handle: productData.handle } }
  );

const toTier = ({ handle, fields }) => ({
  handle,
  ...normalizeTier(Object.fromEntries(fields.map(({ key, value }) => [key, value]))),
});

/** One variant per fabric, drop and panel count, priced by the same function the storefront uses. */
function buildVariants(tiers, colours, drops) {
  const byPanels = new Map();
  for (const tier of tiers) {
    const other = byPanels.get(tier.panels);
    if (other && (other.baseCents !== tier.baseCents || other.dropStepCents !== tier.dropStepCents)) {
      throw new Error(
        `Tiers ${other.handle} and ${tier.handle} both need ${tier.panels} panel(s) but have different prices. A variant has one price, so each panel count needs one price.`
      );
    }
    byPanels.set(tier.panels, tier);
  }

  return colours.flatMap((colourValue) =>
    drops.flatMap((dropValue, dropIndex) =>
      [...byPanels.values()].map((tier) => ({
        colour: colourValue,
        drop: dropValue,
        panels: tier.panels,
        price: (calculatePrice(tier, dropIndex) / 100).toFixed(2),
      }))
    )
  );
}

const toVariantInput = (variant) => ({
  price: variant.price,
  optionValues: [
    { optionName: colour.name, name: variant.colour },
    { optionName: drop.name, name: variant.drop },
    { optionName: panels.name, name: String(variant.panels) },
  ],
  inventoryPolicy: 'CONTINUE',
  inventoryItem: {
    sku: `CURTAIN-${variant.colour}-${parseInt(variant.drop, 10)}-${variant.panels}P`.toUpperCase(),
    tracked: false,
  },
});

function ensureDefinitions(state) {
  let definitionId = state.definition?.id;
  if (!definitionId) {
    definitionId = graphql(
      `mutation Create($definition: MetaobjectDefinitionCreateInput!) {
        metaobjectDefinitionCreate(definition: $definition) {
          metaobjectDefinition { id }
          userErrors { field message }
        }
      }`,
      { definition: metaobject }
    ).metaobjectDefinitionCreate.metaobjectDefinition.id;
    console.log(`Created metaobject definition "${metaobject.name}"`);
  }

  if (!state.metafieldDefinitions.nodes.length) {
    graphql(
      `mutation Create($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition { id }
          userErrors { field message }
        }
      }`,
      {
        definition: {
          ...metafield,
          ownerType: 'PRODUCT',
          pin: true,
          access: { storefront: 'PUBLIC_READ' },
          validations: [{ name: 'metaobject_definition_id', value: definitionId }],
        },
      }
    );
    console.log(`Created product metafield ${metafield.namespace}.${metafield.key}`);
  }
}

function ensureTiers(state) {
  return data.tiers.map(({ handle, ...values }) => {
    const existing = state.entries.nodes.find((entry) => entry.handle === handle);
    if (existing) return existing;

    const fields = Object.entries(values).map(([key, value]) => ({ key, value: String(value) }));
    const created = graphql(
      `mutation Create($metaobject: MetaobjectCreateInput!) {
        metaobjectCreate(metaobject: $metaobject) {
          metaobject { id handle fields { key value } }
          userErrors { field message }
        }
      }`,
      { metaobject: { type: metaobject.type, handle, fields } }
    ).metaobjectCreate.metaobject;
    console.log(`Created tier ${handle}`);
    return created;
  });
}

function createProduct(entries, publications) {
  const variants = buildVariants(entries.map(toTier), colour.values, drop.values);
  const panelValues = [...new Set(variants.map((variant) => String(variant.panels)))];
  const { id } = graphql(
    `mutation Create($input: ProductSetInput!) {
      productSet(synchronous: true, input: $input) {
        product { id }
        userErrors { field message }
      }
    }`,
    {
      input: {
        title: productData.title,
        handle: productData.handle,
        productType: productData.productType,
        descriptionHtml: productData.descriptionHtml,
        templateSuffix: productData.templateSuffix,
        status: 'ACTIVE',
        productOptions: [
          [colour.name, colour.values],
          [drop.name, drop.values],
          [panels.name, panelValues],
        ].map(([name, values], index) => ({
          name,
          position: index + 1,
          values: values.map((value) => ({ name: value })),
        })),
        variants: variants.map(toVariantInput),
        metafields: [
          {
            namespace: metafield.namespace,
            key: metafield.key,
            type: metafield.type,
            value: JSON.stringify(entries.map((entry) => entry.id)),
          },
        ],
      },
    }
  ).productSet.product;
  console.log(`Created product "${productData.title}" with ${variants.length} variants`);

  const onlineStore = publications.nodes.find(({ name }) => name === 'Online Store');
  if (!onlineStore) {
    console.warn('Online Store channel not found. Publish the product to it in the admin.');
    return;
  }
  graphql(
    `mutation Publish($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) { userErrors { field message } }
    }`,
    { id, input: [{ publicationId: onlineStore.id }] }
  );
  console.log('Published to the Online Store');
}

function syncVariants(product) {
  const tiers = (product.tiers?.references.nodes ?? []).map(toTier);
  if (!tiers.length) throw new Error(`${product.handle} has no tiers in ${metafield.namespace}.${metafield.key}.`);

  const valuesOf = (optionName) => {
    const option = product.options.find(({ name }) => name === optionName);
    if (!option) throw new Error(`${product.handle} has no "${optionName}" option.`);
    return option.optionValues.map(({ name }) => name);
  };
  valuesOf(panels.name);

  const current = product.variants.nodes.map(({ id, price, selectedOptions }) => {
    const value = (optionName) => selectedOptions.find(({ name }) => name === optionName)?.value;
    return { id, price, colour: value(colour.name), drop: value(drop.name), panels: value(panels.name) };
  });

  const missing = [];
  const outdated = [];
  for (const wanted of buildVariants(tiers, valuesOf(colour.name), valuesOf(drop.name))) {
    const variant = findVariant(current, wanted);
    if (!variant) missing.push(wanted);
    else if (Number(variant.price) !== Number(wanted.price)) outdated.push({ ...wanted, id: variant.id, was: variant.price });
  }

  outdated.forEach((v) => console.log(`  ${v.colour} / ${v.drop} / ${v.panels} panel(s): ${v.was} -> ${v.price}`));
  missing.forEach((v) => console.log(`  ${v.colour} / ${v.drop} / ${v.panels} panel(s): missing, ${v.price}`));
  console.log(
    `${tiers.length} tiers, ${current.length} variants, ${outdated.length} with an outdated price, ${missing.length} missing`
  );

  if (checkOnly) {
    if (outdated.length || missing.length) process.exitCode = 1;
    return;
  }
  if (outdated.length) {
    graphql(
      `mutation Update($id: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $id, variants: $variants) { userErrors { field message } }
      }`,
      { id: product.id, variants: outdated.map(({ id, price }) => ({ id, price })) }
    );
    console.log(`Updated ${outdated.length} prices`);
  }
  if (missing.length) {
    graphql(
      `mutation Create($id: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkCreate(productId: $id, variants: $variants) { userErrors { field message } }
      }`,
      { id: product.id, variants: missing.map(toVariantInput) }
    );
    console.log(`Created ${missing.length} variants`);
  }
}

try {
  const state = readState();
  if (state.product) {
    syncVariants(state.product);
  } else if (checkOnly) {
    console.log(`Product ${productData.handle} does not exist yet.`);
    process.exitCode = 1;
  } else {
    ensureDefinitions(state);
    createProduct(ensureTiers(state), state.publications);
  }
  console.log(`Product: https://${store}/products/${productData.handle}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
