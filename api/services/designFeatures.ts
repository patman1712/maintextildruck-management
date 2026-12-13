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

export const FEATURED_SORT_VALUES = ['price_desc', 'price_asc', 'newest', 'oldest'] as const;
export type FeaturedSort = (typeof FEATURED_SORT_VALUES)[number];

export interface CategoryFeaturedProductsConfig {
  enabled: boolean;
  limit: number;
  sort: FeaturedSort;
  available_only: boolean;
}

export interface DesignFeatures {
  category_featured_products?: CategoryFeaturedProductsConfig;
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

  for (const key of Object.keys(rawFeatures)) {
    if (key !== 'category_featured_products') {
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
