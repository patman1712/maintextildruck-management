/**
 * Optionale Feature-Konfiguration eines Custom Designs.
 *
 * Quelle ist eine optionale `manifest.json` im Wurzelverzeichnis des Design-ZIPs:
 *   { "features": { "category_featured_products": { ... } } }
 *
 * Fehlt die Datei oder das jeweilige Feature, gilt das Feature als deaktiviert.
 * Bestehende Designs (Standard-Shopdesign, Oldschool Hockey) verhalten sich dann
 * exakt wie bisher. Unbekannte Features werden ignoriert – es findet keine
 * beliebige Codeausführung über die Konfigurationsdatei statt.
 */

export const MAX_FEATURED_PRODUCTS = 12;
export const DEFAULT_FEATURED_LIMIT = 3;

export const MAX_HOME_TOP_PRODUCTS = 12;
export const DEFAULT_HOME_TOP_PRODUCTS = 12;

export const FEATURED_SORT_VALUES = ['price_desc', 'price_asc', 'newest', 'oldest'] as const;
export type FeaturedSort = (typeof FEATURED_SORT_VALUES)[number];

export interface CategoryFeaturedProductsConfig {
  enabled: boolean;
  limit: number;
  sort: FeaturedSort;
  available_only: boolean;
}

/**
 * Optionale Funktion "home_top_products" (Produktauswahl der Startseite).
 *
 * Bei aktivierter Funktion zeigt die Startseite die teuersten VERFÜGBAREN
 * Produkte über ALLE Kategorien hinweg, absteigend nach tatsächlichem Preis.
 * Ausverkaufte Produkte werden ausgeblendet, sodass nach einem Verkauf das
 * nächste verfügbare Produkt automatisch nachrückt. Die bestehende
 * {{#products}}-Schleife der Startseite wird unverändert weiterverwendet.
 */
export interface HomeTopProductsConfig {
  enabled: boolean;
  limit: number;
}

/**
 * Optionale Funktion "block_sold_out_product_details".
 *
 * Bei aktivierter Funktion bleiben ausverkaufte Produkte in den Produktlisten
 * sichtbar, sind aber nicht mehr über ihre Produktdetailseite erreichbar
 * (Weiterleitung zur Kategorie) und erscheinen nicht in den dynamischen
 * Kategorie-Mega-Menüs.
 */
export interface BlockSoldOutProductDetailsConfig {
  enabled: boolean;
}

/**
 * Optionale Funktion "enforce_stock_limit".
 *
 * Bei aktivierter Funktion begrenzt der Shop die Warenkorbmenge strikt auf den
 * aktuell verfügbaren Lagerbestand: auf der Produktdetailseite, im Slide-in-
 * Warenkorb und auf der Warenkorbseite ist die Menge nicht über den Bestand
 * hinaus erhöhbar, bereits gespeicherte Warenkörbe mit ungültigen Mengen werden
 * beim Laden korrigiert (inkl. Kundeninformation), und bei Bestand 0 werden
 * sämtliche Kaufmöglichkeiten deaktiviert.
 *
 * Standardmäßig deaktiviert – Standard-Designs, Oldschool Hockey und andere
 * Custom-Designs bleiben ohne explizite Aktivierung unverändert.
 */
export interface EnforceStockLimitConfig {
  enabled: boolean;
}

export interface DesignFeatures {
  category_featured_products?: CategoryFeaturedProductsConfig;
  home_top_products?: HomeTopProductsConfig;
  block_sold_out_product_details?: BlockSoldOutProductDetailsConfig;
  enforce_stock_limit?: EnforceStockLimitConfig;
}

export interface NormalizedDesignFeatures {
  /** Nur bekannte, validierte Features. */
  features: DesignFeatures;
  /** Verständliche Hinweise zu ungültigen oder unbekannten Werten. */
  warnings: string[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeLimit = (value: unknown): number => {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_FEATURED_LIMIT;
  return Math.min(parsed, MAX_FEATURED_PRODUCTS);
};

const normalizeSort = (value: unknown): FeaturedSort =>
  typeof value === 'string' && (FEATURED_SORT_VALUES as readonly string[]).includes(value)
    ? (value as FeaturedSort)
    : 'price_desc';

const normalizeHomeTopLimit = (value: unknown): number => {
  if (value === undefined || value === null) return DEFAULT_HOME_TOP_PRODUCTS;
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_HOME_TOP_PRODUCTS;
  return Math.min(parsed, MAX_HOME_TOP_PRODUCTS);
};

/**
 * Validiert und normalisiert die Feature-Konfiguration aus einer manifest.json.
 * Begrenzt `limit` serverseitig auf maximal {@link MAX_FEATURED_PRODUCTS}.
 */
export function normalizeDesignFeatures(raw: unknown): NormalizedDesignFeatures {
  const warnings: string[] = [];
  const features: DesignFeatures = {};

  if (raw === null || raw === undefined) return { features, warnings };

  if (!isPlainObject(raw)) {
    warnings.push('manifest.json: Die Datei muss ein JSON-Objekt enthalten.');
    return { features, warnings };
  }

  if (!isPlainObject(raw.features)) {
    if (raw.features !== undefined) warnings.push('manifest.json: "features" muss ein Objekt sein.');
    return { features, warnings };
  }

  const rawFeatures = raw.features;

  const featured = rawFeatures.category_featured_products;
  if (featured !== undefined) {
    if (!isPlainObject(featured)) {
      warnings.push('manifest.json: "features.category_featured_products" muss ein Objekt sein – wird ignoriert.');
    } else {
      const limit = normalizeLimit(featured.limit);
      if (Number(featured.limit) > MAX_FEATURED_PRODUCTS) {
        warnings.push(`manifest.json: "limit" wurde auf maximal ${MAX_FEATURED_PRODUCTS} begrenzt.`);
      }
      if (featured.sort !== undefined && !(FEATURED_SORT_VALUES as readonly string[]).includes(String(featured.sort))) {
        warnings.push(`manifest.json: Unbekannte Sortierung "${String(featured.sort)}" – es wird "price_desc" verwendet.`);
      }
      features.category_featured_products = {
        enabled: featured.enabled === true,
        limit,
        sort: normalizeSort(featured.sort),
        available_only: featured.available_only === true,
      };
    }
  }

  const homeTop = rawFeatures.home_top_products;
  if (homeTop !== undefined) {
    if (!isPlainObject(homeTop)) {
      warnings.push('manifest.json: "features.home_top_products" muss ein Objekt sein – wird ignoriert.');
    } else {
      const limit = normalizeHomeTopLimit(homeTop.limit);
      if (Number(homeTop.limit) > MAX_HOME_TOP_PRODUCTS) {
        warnings.push(`manifest.json: "home_top_products.limit" wurde auf maximal ${MAX_HOME_TOP_PRODUCTS} begrenzt.`);
      }
      features.home_top_products = {
        enabled: homeTop.enabled === true,
        limit,
      };
    }
  }

  const blockSoldOut = rawFeatures.block_sold_out_product_details;
  if (blockSoldOut !== undefined) {
    if (!isPlainObject(blockSoldOut)) {
      warnings.push('manifest.json: "features.block_sold_out_product_details" muss ein Objekt sein – wird ignoriert.');
    } else {
      features.block_sold_out_product_details = { enabled: blockSoldOut.enabled === true };
    }
  }

  const enforceStock = rawFeatures.enforce_stock_limit;
  if (enforceStock !== undefined) {
    if (!isPlainObject(enforceStock)) {
      warnings.push('manifest.json: "features.enforce_stock_limit" muss ein Objekt sein – wird ignoriert.');
    } else {
      features.enforce_stock_limit = { enabled: enforceStock.enabled === true };
    }
  }

  for (const key of Object.keys(rawFeatures)) {
    if (
      key !== 'category_featured_products' &&
      key !== 'home_top_products' &&
      key !== 'block_sold_out_product_details' &&
      key !== 'enforce_stock_limit'
    ) {
      warnings.push(`manifest.json: Unbekanntes Feature "${key}" wird ignoriert.`);
    }
  }

  return { features, warnings };
}

/**
 * Liest die gespeicherte Feature-Konfiguration eines Shops und liefert die
 * aktive `category_featured_products`-Konfiguration – oder null, wenn das
 * Feature fehlt/ungültig/deaktiviert ist (Standardfall).
 */
export function readCategoryFeaturedConfig(shopRow: unknown): CategoryFeaturedProductsConfig | null {
  const raw = (shopRow as { custom_template_features?: string | null } | null | undefined)?.custom_template_features;
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const cfg = (parsed as { features?: { category_featured_products?: unknown } } | null)?.features?.category_featured_products;
  if (!isPlainObject(cfg) || cfg.enabled !== true) return null;

  return {
    enabled: true,
    limit: normalizeLimit(cfg.limit),
    sort: normalizeSort(cfg.sort),
    available_only: cfg.available_only === true,
  };
}

/**
 * Liest die gespeicherte Feature-Konfiguration eines Shops und liefert die
 * aktive `home_top_products`-Konfiguration – oder null, wenn das Feature
 * fehlt/deaktiviert ist (Standardfall, z. B. Standard-Shopdesigns).
 */
export function readHomeTopProductsConfig(shopRow: unknown): HomeTopProductsConfig | null {
  const raw = (shopRow as { custom_template_features?: string | null } | null | undefined)?.custom_template_features;
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const cfg = (parsed as { features?: { home_top_products?: unknown } } | null)?.features?.home_top_products;
  if (!isPlainObject(cfg) || cfg.enabled !== true) return null;

  return {
    enabled: true,
    limit: normalizeHomeTopLimit(cfg.limit),
  };
}

/**
 * Liest die gespeicherte Feature-Konfiguration eines Shops und liefert die
 * aktive `block_sold_out_product_details`-Konfiguration – oder null, wenn das
 * Feature fehlt/deaktiviert ist (Standardfall, z. B. Standard-Shopdesigns).
 */
export function readBlockSoldOutProductDetailsConfig(shopRow: unknown): BlockSoldOutProductDetailsConfig | null {
  const raw = (shopRow as { custom_template_features?: string | null } | null | undefined)?.custom_template_features;
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const cfg = (parsed as { features?: { block_sold_out_product_details?: unknown } } | null)
    ?.features?.block_sold_out_product_details;
  if (!isPlainObject(cfg) || cfg.enabled !== true) return null;

  return { enabled: true };
}

/**
 * Liest die gespeicherte Feature-Konfiguration eines Shops und liefert die
 * aktive `enforce_stock_limit`-Konfiguration – oder null, wenn das Feature
 * fehlt/deaktiviert ist (Standardfall, z. B. Standard-Shopdesigns).
 */
export function readEnforceStockLimitConfig(shopRow: unknown): EnforceStockLimitConfig | null {
  const raw = (shopRow as { custom_template_features?: string | null } | null | undefined)?.custom_template_features;
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const cfg = (parsed as { features?: { enforce_stock_limit?: unknown } } | null)?.features?.enforce_stock_limit;
  if (!isPlainObject(cfg) || cfg.enabled !== true) return null;

  return { enabled: true };
}
