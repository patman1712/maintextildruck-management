
import { Router, type Request } from 'express';
import db from '../db.js';
import crypto from 'crypto';
import { sendShopContactMessage, DEFAULT_SHOP_CONTACT_RECIPIENT } from '../services/email.js';
import { validateVoucherForShop } from '../services/vouchers.js';
import {
  categoryAccessFromRequest,
  filterProductsByCategoryAccess,
  hasCategoryAccess,
  issueCategoryAccessToken,
  verifyCategoryPassword
} from '../services/shopCategoryAccess.js';
import { readCategoryFeaturedConfig, readBlockSoldOutProductDetailsConfig, readHomeTopProductsConfig, type CategoryFeaturedProductsConfig } from '../services/designFeatures.js';
import { decorateWithStock } from '../services/stock.js';
import { parsePickupOptions } from '../services/pickup.js';

const router = Router();

/**
 * Sitzungs-Token für Checkout-Reservierungen aus dem Request lesen.
 * Damit wird die EIGENE kurzeitige Reservierung eines Kunden beim Durchsuchen
 * des Shops nicht als "ausverkauft" angezeigt (nur fremde Reservierungen zählen).
 */
function stockTokenFromRequest(req: Request): string | null {
  const header = req.headers['x-stock-token'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Ermittelt für jeden übergebenen Kategorien-Datensatz (optional) die
 * "featured_products" – die Produkte der Kategorie gemäß der im Custom-Design
 * hinterlegten Feature-Konfiguration. Alle Abfragen sind gebündelt (keine
 * Abfrage pro Kategorie) und berücksichtigen die Kategorie-Passwortsperre.
 */
function attachFeaturedProducts(
  shopId: string,
  categories: any[],
  config: CategoryFeaturedProductsConfig,
  protectedCategoryIds: Set<string>,
  excludeSoldOut = false,
  excludeStockToken: string | null = null
): void {
  const products = db.prepare(`
    SELECT
      spa.id as assignment_id,
      spa.price,
      spa.category_id,
      spa.sort_order,
      spa.created_at,
      spa.stock_enabled,
      spa.stock_quantity,
      cp.id as product_id,
      cp.name,
      cp.description
    FROM shop_product_assignments spa
    JOIN customer_products cp ON spa.product_id = cp.id
    WHERE spa.shop_id = ? AND (spa.is_active = 1 OR spa.is_active IS NULL)
  `).all(shopId) as any[];

  // Zentrale Bestandsberechnung (verfügbar = Gesamtbestand − Verkäufe − Reservierungen).
  decorateWithStock(shopId, products, excludeStockToken);

  if (products.length === 0) {
    categories.forEach((c) => { c.featured_products = []; });
    return;
  }

  const assignmentIds = products.map((p) => p.assignment_id);
  const placeholders = assignmentIds.map(() => '?').join(',');

  // Zusätzliche Kategoriezuordnungen (Junction-Tabelle, gebündelt).
  const mappings = db.prepare(`
    SELECT spac.shop_product_assignment_id, spac.category_id
    FROM shop_product_assignment_categories spac
    WHERE spac.shop_product_assignment_id IN (${placeholders})
  `).all(...assignmentIds) as any[];

  // Hauptbilder: bevorzugt zugewiesene Shop-Bilder, sonst Produkt-Ansichtsbilder.
  const assignedImages = db.prepare(`
    SELECT spi.shop_product_assignment_id, cpf.file_url, cpf.thumbnail_url
    FROM shop_product_images spi
    JOIN customer_product_files cpf ON spi.customer_product_file_id = cpf.id
    WHERE cpf.type = 'view' AND spi.shop_product_assignment_id IN (${placeholders})
    ORDER BY spi.sort_order ASC, spi.created_at ASC
  `).all(...assignmentIds) as any[];

  const assignmentHasImage = new Set(assignedImages.map((img: any) => img.shop_product_assignment_id));
  const productIdsNeedingFallback = products
    .filter((p) => !assignmentHasImage.has(p.assignment_id))
    .map((p) => p.product_id);

  let fallbackImages: any[] = [];
  if (productIdsNeedingFallback.length > 0) {
    const productPlaceholders = productIdsNeedingFallback.map(() => '?').join(',');
    fallbackImages = db.prepare(`
      SELECT product_id, file_url, thumbnail_url
      FROM customer_product_files
      WHERE product_id IN (${productPlaceholders}) AND type = 'view'
      ORDER BY created_at ASC
    `).all(...productIdsNeedingFallback) as any[];
  }

  const imageFor = (p: any): string => {
    const assigned = assignedImages.find((img: any) => img.shop_product_assignment_id === p.assignment_id);
    if (assigned) return assigned.thumbnail_url || assigned.file_url || '';
    const fallback = fallbackImages.find((img: any) => img.product_id === p.product_id);
    return fallback ? (fallback.thumbnail_url || fallback.file_url || '') : '';
  };

  // Kategoriezuordnungen je Assignment bündeln (Primärkategorie + Junction-Tabelle).
  const categoriesByAssignment = new Map<string, Set<string>>();
  const addMapping = (assignmentId: string, categoryId: string | null | undefined) => {
    if (!categoryId) return;
    const set = categoriesByAssignment.get(assignmentId) || new Set<string>();
    set.add(categoryId);
    categoriesByAssignment.set(assignmentId, set);
  };
  for (const p of products) addMapping(p.assignment_id, p.category_id);
  for (const m of mappings) addMapping(m.shop_product_assignment_id, m.category_id);

  // Produkte je Kategorie gruppieren. Jedes Produkt wird pro Kategorie nur EINMAL
  // aufgenommen: Die Primärkategorie steht zugleich in `shop_product_assignment_categories`,
  // wodurch das Produkt sonst doppelt in derselben Kategorie landen würde
  // (Deduplizierung über die eindeutige Produkt-ID).
  const byCategory = new Map<string, Map<string, any>>();
  for (const p of products) {
    const item = {
      id: p.product_id,
      name: p.name || '',
      image: imageFor(p),
      price: Number(p.price) || 0,
      available: p.available !== false,
      sold_out: p.sold_out === true,
      stock_total: p.stock_total,
      stock_sold: p.stock_sold,
      stock_reserved: p.stock_reserved,
      stock_available: p.stock_available,
      description: p.description || '',
      _sort_order: Number(p.sort_order) || 0,
      _created_at: p.created_at || '',
    };
    const categoryIds = categoriesByAssignment.get(p.assignment_id);
    if (!categoryIds) continue;
    for (const categoryId of categoryIds) {
      let bucket = byCategory.get(categoryId);
      if (!bucket) {
        bucket = new Map<string, any>();
        byCategory.set(categoryId, bucket);
      }
      if (!bucket.has(item.id)) bucket.set(item.id, item);
    }
  }

  const compare = (a: any, b: any): number => {
    let result = 0;
    if (config.sort === 'price_asc') result = a.price - b.price;
    else if (config.sort === 'price_desc') result = b.price - a.price;
    else if (config.sort === 'newest') result = String(b._created_at).localeCompare(String(a._created_at));
    else if (config.sort === 'oldest') result = String(a._created_at).localeCompare(String(b._created_at));
    if (result === 0) result = a._sort_order - b._sort_order;
    if (result === 0) result = String(a.id).localeCompare(String(b.id));
    return result;
  };

  categories.forEach((category) => {
    // Passwortgeschützte Kategorie ohne gültigen Zugriff: keine Produkte ausliefern.
    if (protectedCategoryIds.has(category.id)) {
      category.featured_products = [];
      return;
    }
    let list = Array.from(byCategory.get(category.id)?.values() ?? []);
    // Ausverkaufte Produkte ausblenden: über die Feature-Option `available_only`
    // und/oder die Funktion `block_sold_out_product_details` (Mega-Menü).
    if (config.available_only || excludeSoldOut) list = list.filter((p) => p.available);
    list.sort(compare);
    category.featured_products = list.slice(0, config.limit);
  });
}

// 🔧 Helper: Normalisiert hero_images (Backward-Compat für alte String-Arrays)
// Altes Format: ["url1", "url2"] → Neues Format: [{url, link_type, link_target, sort_order}, ...]
function normalizeHeroImages(raw: any): any[] {
  if (!raw || !Array.isArray(raw)) return [];
  return raw.map((item: any, idx: number) => {
    if (typeof item === 'string') {
      return { url: item, link_type: 'none', link_target: null, sort_order: idx };
    }
    if (item && typeof item === 'object') {
      return {
        url: item.url || '',
        link_type: item.link_type || 'none',
        link_target: item.link_target ?? null,
        sort_order: item.sort_order ?? idx,
      };
    }
    return { url: '', link_type: 'none', link_target: null, sort_order: idx };
  }).sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
}

// 🔧 Helper: Füllt Footer-/Rechtstext-Felder mit den globalen Standardtexten,
// wenn der Shop selbst keinen eigenen Inhalt hinterlegt hat (Shop-Override).
function mergeGlobalShopContent(shop: any): any {
  if (!shop) return shop;
  try {
    const globalContent = db.prepare("SELECT * FROM global_shop_content WHERE id = 'main'").get() as any;
    if (globalContent) {
      // Liste der Felder, die geerbt werden können
      const contentFields = [
        'footer_logo_url', 'contact_phone', 'contact_email', 'contact_address', 'opening_hours',
        'social_instagram', 'social_tiktok', 'social_whatsapp',
        'impressum_text', 'privacy_text', 'agb_text', 'revocation_text', 'shipping_info_text', 'about_us_text', 'contact_text'
      ];

      contentFields.forEach(field => {
        // Globalen Inhalt nur nutzen, wenn der Shop selbst leer ist
        if (!shop[field] && globalContent[field]) {
          shop[field] = globalContent[field];
        }
      });
    }
  } catch (e) {
    console.error('Error fetching global content:', e);
    // Ohne globale Inhalte fortfahren, falls Tabelle fehlt oder Fehler auftritt
  }
  return shop;
}

// 🔧 Helper: Behandelt "leer" (auch leeres Quill-HTML) als NULL, damit der globale Text greift.
function emptyLegalTextToNull(value: any): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (trimmed === '' || trimmed === '<p><br></p>' || trimmed === '<p></p>') return null;
  return String(value);
}

// 🔐 Sicherheits-Helper: Das Client-Secret des shop-eigenen PayPal-Accounts darf
// niemals über öffentliche Endpunkte (Storefront) ausgeliefert werden. Es wird
// entfernt und nur vermerkt, ob bereits eines hinterlegt ist (has_secret).
function hideShopPaypalSecret(shop: any): any {
  if (shop && shop.paypal_config && typeof shop.paypal_config === 'object') {
    const { client_secret, ...rest } = shop.paypal_config;
    shop.paypal_config = { ...rest, has_secret: !!client_secret };
  }
  return shop;
}

// List all shops
router.get('/', (req, res) => {
  try {
    const shops = db.prepare('SELECT * FROM shops ORDER BY created_at DESC').all() as any[];
    
    // Parse JSON fields for all shops
    shops.forEach(shop => {
        if (shop.dhl_config) shop.dhl_config = JSON.parse(shop.dhl_config);
        if (shop.paypal_config) shop.paypal_config = JSON.parse(shop.paypal_config);
        if (shop.invoice_company) { try { shop.invoice_company = JSON.parse(shop.invoice_company); } catch { /* ungültiges JSON ignorieren */ } }
        if (shop.hero_images) shop.hero_images = normalizeHeroImages(JSON.parse(shop.hero_images));
        hideShopPaypalSecret(shop);
    });

    res.json({ success: true, data: shops });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get shop by ID or Slug
router.get('/:id', (req, res) => {
  try {
    const { id } = req.params;
    let shop;
    if (id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)) {
        // Assume UUID/ID
        shop = db.prepare('SELECT * FROM shops WHERE id = ?').get(id) as any;
    } else {
        // Assume slug OR custom domain
        // First check by domain_slug
        shop = db.prepare('SELECT * FROM shops WHERE domain_slug = ?').get(id) as any;
        
        // If not found, check by custom_domain
        if (!shop) {
             shop = db.prepare('SELECT * FROM shops WHERE custom_domain = ?').get(id) as any;
        }
    }

    if (!shop) {
      return res.status(404).json({ success: false, error: 'Shop not found' });
    }
    
    // Parse JSON fields
    if (shop.dhl_config) shop.dhl_config = JSON.parse(shop.dhl_config);
    if (shop.paypal_config) shop.paypal_config = JSON.parse(shop.paypal_config);
    if (shop.invoice_company) { try { shop.invoice_company = JSON.parse(shop.invoice_company); } catch { /* ungültiges JSON ignorieren */ } }
    if (shop.hero_images) shop.hero_images = JSON.parse(shop.hero_images);
    hideShopPaypalSecret(shop);

    // Merge Global Content (Footer/Legal)
    mergeGlobalShopContent(shop);

    res.json({ success: true, data: shop });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get public categories for a shop
router.get('/:id/categories', (req, res) => {
  try {
    // Kategorien inkl. (optionaler) Produktlisten dürfen nicht gecacht werden,
    // damit Bestandsänderungen sofort sichtbar sind (Mega-Menü/Ausverkauft).
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    const { id } = req.params;
    let shopId = id;
    
    // Resolve slug if needed
    if (!id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)) {
        const shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id) as { id: string } | undefined;
        if (!shop) return res.status(404).json({ success: false, error: 'Shop not found' });
        shopId = shop.id;
    }

    const access = categoryAccessFromRequest(req);
    const categories = db.prepare('SELECT * FROM shop_categories WHERE shop_id = ? ORDER BY sort_order ASC').all(shopId) as any[];

    const data = categories.map(category => {
      const { password_hash, ...safeCategory } = category;
      return {
        ...safeCategory,
        is_password_protected: Boolean(password_hash),
        // Aus der Navigation ausgeblendet, aber weiterhin über den Direktlink erreichbar.
        is_hidden: category.is_hidden === 1 || category.is_hidden === true,
        access_granted: !password_hash || hasCategoryAccess(category.id, access)
      };
    });

    // Optionale Produktdaten pro Kategorie – nur wenn das Custom Design das Feature
    // aktiviert hat UND aktuell aktiv ist. Sonst bleibt die Antwort unverändert.
    const shopFeatureRow = db.prepare('SELECT custom_template_enabled, custom_template_features FROM shops WHERE id = ?').get(shopId) as any;
    if (shopFeatureRow && Number(shopFeatureRow.custom_template_enabled) === 1) {
      const featuredConfig = readCategoryFeaturedConfig(shopFeatureRow);
      if (featuredConfig) {
        // Bei aktiviertem Feature "block_sold_out_product_details" dürfen ausverkaufte
        // Produkte nicht in den dynamischen Kategorie-Mega-Menüs erscheinen.
        const excludeSoldOut = !!readBlockSoldOutProductDetailsConfig(shopFeatureRow);
        const protectedCategoryIds = new Set(
          categories
            .filter(c => c.password_hash && !hasCategoryAccess(c.id, access))
            .map(c => c.id)
        );
        attachFeaturedProducts(shopId, data, featuredConfig, protectedCategoryIds, excludeSoldOut, stockTokenFromRequest(req));
      }
    }

    res.json({ success: true, data });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/categories/:slug/unlock', (req, res) => {
  try {
    const { id, slug } = req.params;
    let shopId = id;
    if (!id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/i)) {
      const shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id) as { id: string } | undefined;
      if (!shop) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
      shopId = shop.id;
    }

    const category = db.prepare(
      'SELECT id, password_hash FROM shop_categories WHERE shop_id = ? AND slug = ?'
    ).get(shopId, slug) as { id: string; password_hash: string | null } | undefined;
    if (!category) return res.status(404).json({ success: false, error: 'Kategorie nicht gefunden.' });
    if (!category.password_hash) return res.json({ success: true, token: null });

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyCategoryPassword(password, category.password_hash)) {
      return res.status(401).json({ success: false, error: 'Das Passwort ist nicht korrekt.' });
    }

    const token = issueCategoryAccessToken(category.id);
    res.json({ success: true, token, expiresIn: 12 * 60 * 60 });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get public products for a shop
router.get('/:id/products', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    const { id } = req.params;
    const limit = req.query.limit ? parseInt(req.query.limit as string) : null;
    const featuredOnly = req.query.featured_only === 'true';
    const homeTopRequested = req.query.home_top === 'true';
    let shopId = id;

    // Resolve slug if needed
    if (!id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)) {
        const shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id) as { id: string } | undefined;
        if (!shop) return res.status(404).json({ success: false, error: 'Shop not found' });
        shopId = shop.id;
    }

    // Optionale Startseiten-Auswahl (Feature "home_top_products"): nur wenn das
    // Custom Design dieses Feature aktiviert hat. Sonst verhält sich die Route
    // exakt wie bisher (featured_only / Standard-Sortierung) – andere Shops bleiben
    // unverändert.
    const shopFeatureRow = db.prepare(
        'SELECT custom_template_enabled, custom_template_features FROM shops WHERE id = ?'
    ).get(shopId) as any;
    const homeTopConfig = homeTopRequested && shopFeatureRow && Number(shopFeatureRow.custom_template_enabled) === 1
        ? readHomeTopProductsConfig(shopFeatureRow)
        : null;

    // Join with customer_products to get details, and shop_categories for filtering
    let query = `
      SELECT 
        spa.id as assignment_id,
        spa.price,
        spa.is_featured,
        spa.personalization_enabled,
        spa.category_id,
        spa.sort_order,
        spa.variants,
        spa.personalization_options,
        spa.stock_enabled,
        spa.stock_quantity,
        cp.id as product_id,
        cp.name,
        cp.product_number,
        cp.description,
        cp.manufacturer_info,
        cp.color,
        cp.size,
        cp.weight,
        sc.name as category_name,
        sc.slug as category_slug
      FROM shop_product_assignments spa
      JOIN customer_products cp ON spa.product_id = cp.id
      LEFT JOIN shop_categories sc ON spa.category_id = sc.id
      WHERE spa.shop_id = ? AND (spa.is_active = 1 OR spa.is_active IS NULL)
      ${featuredOnly && !homeTopConfig ? 'AND spa.is_featured = 1' : ''}
      ORDER BY ${homeTopConfig ? 'spa.price DESC, cp.name ASC' : 'spa.sort_order ASC, cp.name ASC'}
    `;

    if (limit && !homeTopConfig) {
        query += ` LIMIT ${limit}`;
    }

    let products = db.prepare(query).all(shopId) as any[];

    console.log(`Fetched ${products.length} active products for shop ${shopId}`);

    // Zentrale Bestandsberechnung: verfügbar = Gesamtbestand − Verkäufe − Reservierungen.
    // `available` ist ein echter Boolean und wird bei jeder Anfrage frisch berechnet.
    decorateWithStock(shopId, products, stockTokenFromRequest(req));

    // Feature "home_top_products": Auswahl der teuersten VERFÜGBAREN Produkte über
    // ALLE Kategorien hinweg, absteigend nach tatsächlichem Preis. Ausverkaufte
    // Produkte werden ausgeblendet, sodass nach einem Verkauf automatisch das
    // nächste verfügbare Produkt nachrückt. Die Kategorie-Zugriffssperre wird vor
    // der Begrenzung angewendet, damit gesperrte Produkte keine Plätze belegen.
    if (homeTopConfig) {
        const access = categoryAccessFromRequest(req);
        const visible = filterProductsByCategoryAccess(shopId, products, access);
        products = visible
            .filter((p: any) => p.available !== false)
            .slice(0, homeTopConfig.limit);
    }

    // Fetch files for these products.
    // Logic: Use shop_product_images if available, otherwise fallback to customer_product_files.
    // To do this efficiently in one query is tricky, so we iterate or do a complex join.
    // For now, we iterate, as we did in the management API.
    
    // 1. Get all assigned images for these shop products
    const assignmentIds = products.map((p: any) => p.assignment_id);
    
    // NEW: Fetch all category assignments for these products
    let categoryMappings: any[] = [];
    if (assignmentIds.length > 0) {
        const placeholders = assignmentIds.map(() => '?').join(',');
        categoryMappings = db.prepare(`
            SELECT spac.shop_product_assignment_id, spac.category_id, sc.slug
            FROM shop_product_assignment_categories spac
            JOIN shop_categories sc ON spac.category_id = sc.id
            WHERE spac.shop_product_assignment_id IN (${placeholders})
        `).all(...assignmentIds);
    }

    if (assignmentIds.length > 0) {
        const placeholders = assignmentIds.map(() => '?').join(',');
        const assignedImages = db.prepare(`
            SELECT cpf.*, spi.shop_product_assignment_id, spi.sort_order, spi.personalization_option_id, spi.personalization_option_ids, spi.variant_ids, spi.size_restrictions, spi.attribute_restrictions
            FROM shop_product_images spi
            JOIN customer_product_files cpf ON spi.customer_product_file_id = cpf.id
            WHERE spi.shop_product_assignment_id IN (${placeholders})
              AND cpf.type = 'view'
            ORDER BY spi.sort_order ASC, spi.created_at ASC
        `).all(...assignmentIds) as any[];

        // Parse JSON for option_ids, variant_ids, and size_restrictions
        assignedImages.forEach((img: any) => {
             try {
                 img.personalization_option_ids = img.personalization_option_ids ? JSON.parse(img.personalization_option_ids) : [];
                 // Fallback for migration
                 if (img.personalization_option_ids.length === 0 && img.personalization_option_id) {
                     img.personalization_option_ids = [img.personalization_option_id];
                 }
             } catch (e) {
                 img.personalization_option_ids = [];
             }
             try {
                 img.variant_ids = img.variant_ids ? JSON.parse(img.variant_ids) : [];
             } catch (e) {
                 img.variant_ids = [];
             }
             try {
                 img.size_restrictions = img.size_restrictions ? JSON.parse(img.size_restrictions) : [];
             } catch (e) {
                 img.size_restrictions = [];
             }
             try {
                 img.attribute_restrictions = img.attribute_restrictions ? JSON.parse(img.attribute_restrictions) : {};
             } catch (e) {
                 img.attribute_restrictions = {};
             }
        });

        // 2. Get all fallback images (if no assigned images)
        // We only need this for assignments that have NO entries in assignedImages
        const assignmentsWithImages = new Set(assignedImages.map((img: any) => img.shop_product_assignment_id));
        
        const productIdsNeedingFallback = products
            .filter((p: any) => !assignmentsWithImages.has(p.assignment_id))
            .map((p: any) => p.product_id);
            
        let fallbackImages: any[] = [];
        if (productIdsNeedingFallback.length > 0) {
            const productPlaceholders = productIdsNeedingFallback.map(() => '?').join(',');
            fallbackImages = db.prepare(`
                SELECT * FROM customer_product_files 
                WHERE product_id IN (${productPlaceholders}) 
                  AND type = 'view'
                ORDER BY created_at ASC
            `).all(...productIdsNeedingFallback);
        }

        // 3. Attach images AND categories to products
        products.forEach((p: any) => {
            // Attach images
            if (assignmentsWithImages.has(p.assignment_id)) {
                p.files = assignedImages.filter((img: any) => img.shop_product_assignment_id === p.assignment_id);
            } else {
                p.files = fallbackImages.filter((img: any) => img.product_id === p.product_id);
            }
            
            // Attach extra categories
            const myCategories = categoryMappings.filter((m: any) => m.shop_product_assignment_id === p.assignment_id);
            p.category_ids = myCategories.map((m: any) => m.category_id);
            p.category_slugs = myCategories.map((m: any) => m.slug);
            
            // Ensure the primary category is included if not already (legacy fallback)
            if (p.category_id && !p.category_ids.includes(p.category_id)) {
                p.category_ids.push(p.category_id);
                if (p.category_slug && !p.category_slugs.includes(p.category_slug)) {
                    p.category_slugs.push(p.category_slug);
                }
            }

            // 🔴 KRITISCHER FIX: Wenn Junction-Tabelle leer ist (myCategories.length === 0)
            // ODER category_slugs trotzdem leer bleiben, dann Fallback aus spa.category_slug!
            if (p.category_slugs.length === 0 && p.category_slug) {
                p.category_slugs = [p.category_slug];
            }
            if (p.category_ids.length === 0 && p.category_id) {
                p.category_ids = [p.category_id];
            }
        });
    } else {
        products.forEach((p: any) => {
            p.files = [];
            p.category_ids = p.category_id ? [p.category_id] : [];
            p.category_slugs = p.category_slug ? [p.category_slug] : [];
        });
    }

    const access = categoryAccessFromRequest(req);
    res.json({ success: true, data: filterProductsByCategoryAccess(shopId, products, access) });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Search public products for a shop
router.get('/:id/search', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    const { id } = req.params;
    const query = req.query.q as string;
    let shopId = id;

    if (!query || query.length < 2) {
        return res.json({ success: true, data: [] });
    }

    // Resolve slug if needed
    if (!id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)) {
        const shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id) as { id: string } | undefined;
        if (!shop) return res.status(404).json({ success: false, error: 'Shop not found' });
        shopId = shop.id;
    }

    // Search query
    const sql = `
      SELECT 
        spa.id as assignment_id,
        spa.price,
        spa.is_featured,
        spa.personalization_enabled,
        spa.category_id,
        spa.stock_enabled,
        spa.stock_quantity,
        cp.id as product_id,
        cp.name,
        cp.product_number,
        cp.description,
        cp.color,
        cp.size
      FROM shop_product_assignments spa
      JOIN customer_products cp ON spa.product_id = cp.id
      WHERE spa.shop_id = ? 
      AND (spa.is_active = 1 OR spa.is_active IS NULL)
      AND (
          cp.name LIKE ? OR 
          cp.product_number LIKE ? OR
          cp.description LIKE ?
      )
      ORDER BY cp.name ASC
      LIMIT 20
    `;

    const searchTerm = `%${query}%`;
    const products = db.prepare(sql).all(shopId, searchTerm, searchTerm, searchTerm) as any[];

    // Zentrale Bestandsberechnung (gleiche Logik wie alle anderen Shopbereiche).
    decorateWithStock(shopId, products, stockTokenFromRequest(req));

    // Fetch images for these products (simplified for search results)
    const productIds = products.map((p: any) => p.product_id);
    if (productIds.length > 0) {
        const placeholders = productIds.map(() => '?').join(',');
        
        // Try to get one image per product (nur Ansichtsbilder, keine Druckdaten)
        const images = db.prepare(`
            SELECT product_id, file_url, thumbnail_url 
            FROM customer_product_files 
            WHERE product_id IN (${placeholders})
              AND type = 'view'
            GROUP BY product_id
        `).all(...productIds) as any[];

        products.forEach((p: any) => {
            const img = images.find((i: any) => i.product_id === p.product_id);
            if (img) {
                p.files = [{
                    file_url: img.file_url,
                    thumbnail_url: img.thumbnail_url
                }];
            } else {
                p.files = [];
            }
        });
    }

    const access = categoryAccessFromRequest(req);
    res.json({ success: true, data: filterProductsByCategoryAccess(shopId, products, access) });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get shipping config for a shop (public)
router.get('/:id/shipping-config', (req, res) => {
  try {
    const { id } = req.params;
    let shopId = id;

    // Resolve slug if needed
    if (!id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)) {
        const shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id) as { id: string } | undefined;
        if (!shop) return res.status(404).json({ success: false, error: 'Shop not found' });
        shopId = shop.id;
    }

    const config = db.prepare('SELECT packaging_weight, shipping_tiers, pickup_enabled, pickup_fee, pickup_email_template, pickup_options FROM shop_shipping_config WHERE shop_id = ?').get(shopId) as any;
    
    // 🚚 Eigene Versandkosten für diesen Shop? Dann keine Standardpreise verwenden.
    const shippingSettings = db.prepare('SELECT custom_shipping_enabled, free_shipping_threshold FROM shops WHERE id = ?').get(shopId) as any;
    const customShippingEnabled = Number(shippingSettings?.custom_shipping_enabled || 0) === 1;
    const freeShippingThreshold = (shippingSettings?.free_shipping_threshold === null || shippingSettings?.free_shipping_threshold === undefined)
        ? null
        : Number(shippingSettings.free_shipping_threshold);

    // Parse shop tiers
    let shopTiers = [];
    if (config && config.shipping_tiers) {
        try {
            shopTiers = JSON.parse(config.shipping_tiers);
        } catch (e) {
            shopTiers = [];
        }
    }

    // Get global config
    const globalConfig = db.prepare("SELECT shipping_tiers, packaging_weight, pickup_enabled, pickup_fee, pickup_email_template, pickup_options FROM global_shipping_config WHERE id = 'main'").get() as any;
    let globalTiers = [];
    if (globalConfig && globalConfig.shipping_tiers) {
        try {
            globalTiers = JSON.parse(globalConfig.shipping_tiers);
        } catch (e) {
            globalTiers = [];
        }
    }

    // Determine final tiers.
    // Eigene Versandkosten aktiv → ausschließlich die Shop-Staffel (kein Fallback auf Standard).
    // Sonst: Shop-Staffel hat Vorrang, ansonsten gelten die globalen Standardpreise.
    const finalTiers = customShippingEnabled
        ? shopTiers
        : ((shopTiers.length > 0) ? shopTiers : globalTiers);

    let packagingWeight = 0;
    if (customShippingEnabled) {
        packagingWeight = config && config.packaging_weight ? (parseFloat(config.packaging_weight) || 0) : 0;
    } else if (config && config.packaging_weight && parseFloat(config.packaging_weight) > 0) {
        packagingWeight = parseFloat(config.packaging_weight);
    } else if (globalConfig && globalConfig.packaging_weight) {
        packagingWeight = parseFloat(globalConfig.packaging_weight);
    }

    const shopPickupOn = !!(config && (config.pickup_enabled === true || config.pickup_enabled === 1 || Number(config.pickup_enabled) > 0));
    const globalPickupOn = !!(globalConfig && (globalConfig.pickup_enabled === true || globalConfig.pickup_enabled === 1 || Number(globalConfig.pickup_enabled) > 0));

    let pickupEnabled = false;
    let pickupFee = 0;
    if (shopPickupOn) {
        pickupEnabled = true;
        pickupFee = Number(config.pickup_fee || (customShippingEnabled ? 0 : globalConfig?.pickup_fee) || 0);
    } else if (!customShippingEnabled && globalPickupOn) {
        pickupEnabled = true;
        pickupFee = Number(globalConfig.pickup_fee || 0);
    }

    // Individuelle Abhol-/Übergabeoptionen: Shop hat Vorrang, sonst (sofern keine
    // eigenen Versandkosten) die globalen Optionen. Bestandsdaten werden aus den
    // alten Einzelfeldern synthetisiert.
    const shopPickupOptions = parsePickupOptions(config || {});
    const globalPickupOptions = parsePickupOptions(globalConfig || {});
    const pickupOptions = shopPickupOptions.length > 0
        ? shopPickupOptions
        : (customShippingEnabled ? [] : globalPickupOptions);
    const anyOptionEnabled = pickupOptions.some(o => o.enabled);
    const firstEnabledOption = pickupOptions.find(o => o.enabled);

    res.json({ 
        success: true, 
        data: {
            packaging_weight: packagingWeight,
            shipping_tiers: finalTiers,
            pickup_enabled: pickupEnabled || anyOptionEnabled,
            pickup_fee: firstEnabledOption ? firstEnabledOption.fee : pickupFee,
            pickup_options: pickupOptions,
            custom_shipping_enabled: customShippingEnabled,
            free_shipping_threshold: freeShippingThreshold
        } 
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 🎟️ Gutscheincode prüfen (öffentlich, für Warenkorb/Checkout).
// Der Rabatt bezieht sich nur auf den Warenwert (subtotal), nie auf die Versandkosten.
router.post('/:id/voucher/validate', (req, res) => {
  try {
    const { id } = req.params;
    const shopRow = id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)
      ? db.prepare('SELECT id FROM shops WHERE id = ?').get(id)
      : db.prepare('SELECT id FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id);
    const shop = shopRow as any;
    if (!shop) return res.status(404).json({ success: false, valid: false, error: 'Shop nicht gefunden.' });

    const subtotal = Math.max(0, Number(req.body?.subtotal) || 0);
    const result = validateVoucherForShop({
      shopId: shop.id,
      code: String(req.body?.code || ''),
      subtotal,
      customerEmail: req.body?.email || null,
      customerId: req.body?.customerId || null,
    });

    if (!result.ok) {
      return res.json({ success: true, valid: false, error: result.error });
    }

    res.json({
      success: true,
      valid: true,
      code: result.voucher.code,
      discount_type: result.voucher.discount_type === 'fixed' ? 'fixed' : 'percent',
      discount_value: Number(result.voucher.discount_value || 0),
      discount: Math.min(result.discount, subtotal),
    });
  } catch (error: any) {
    res.status(500).json({ success: false, valid: false, error: error.message });
  }
});

// Kontaktformular: sendet eine Nachricht an die Shop-E-Mail (Fallback: Firmenadresse)
const contactRateLimit = new Map<string, number>();
const CONTACT_RATE_LIMIT_MS = 30 * 1000;

/**
 * Entfernt abgelaufene Rate-Limit-Einträge, damit die Map bei langer Laufzeit
 * nicht unbegrenzt wächst (ein Eintrag pro jemals gesehener IP-Adresse).
 */
function pruneContactRateLimit(): void {
  if (contactRateLimit.size < 500) return;
  const cutoff = Date.now() - CONTACT_RATE_LIMIT_MS;
  for (const [key, timestamp] of contactRateLimit) {
    if (timestamp < cutoff) contactRateLimit.delete(key);
  }
}

router.post('/:id/contact', async (req, res) => {
  try {
    const { id } = req.params;

    const shopId = id.match(/^[0-9a-f]{8}-[0-9a-f]{4}-/)
      ? db.prepare('SELECT id, name, notification_email, logo_url, email_logo_url, primary_color, secondary_color FROM shops WHERE id = ?').get(id)
      : db.prepare('SELECT id, name, notification_email, logo_url, email_logo_url, primary_color, secondary_color FROM shops WHERE domain_slug = ? OR custom_domain = ?').get(id, id);

    const shop = shopId as any;
    if (!shop) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const body = req.body as any;
    const firstName = String(body?.firstName || '').trim().slice(0, 100);
    const lastName = String(body?.lastName || '').trim().slice(0, 100);
    const email = String(body?.email || '').trim().slice(0, 200);
    const subject = String(body?.subject || '').trim().slice(0, 200);
    const message = String(body?.message || '').trim().slice(0, 5000);

    if (!message) {
      return res.status(400).json({ success: false, error: 'Bitte gib eine Nachricht ein.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Bitte gib eine gültige E-Mail-Adresse ein.' });
    }

    // Einfaches Rate-Limit gegen Spam (pro IP)
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
    const lastSent = contactRateLimit.get(ip) || 0;
    if (Date.now() - lastSent < CONTACT_RATE_LIMIT_MS) {
      return res.status(429).json({ success: false, error: 'Bitte warte einen Moment, bevor du erneut sendest.' });
    }

    // Empfänger: Shop-eigene E-Mail → globale Shop-Kontaktadresse → Firmen-Fallback
    const globalContent = db.prepare("SELECT * FROM global_shop_content WHERE id = 'main'").get() as any;
    const recipient =
      (shop.notification_email || '').trim() ||
      (globalContent?.contact_email || '').trim() ||
      (globalContent?.order_notification_email || '').trim() ||
      DEFAULT_SHOP_CONTACT_RECIPIENT;

    // Branding für die optionale Shop-Mailvorlage (email.html)
    const footerParts: string[] = [];
    if (globalContent?.company_name) footerParts.push(globalContent.company_name);
    if (globalContent?.company_address) footerParts.push(globalContent.company_address);
    if (globalContent?.contact_email) footerParts.push(globalContent.contact_email);

    const sent = await sendShopContactMessage({
      to: recipient,
      shopId: shop.id,
      shopName: shop.name || 'Onlineshop',
      firstName,
      lastName,
      email,
      subject,
      message,
      replyTo: email,
      branding: {
        logo_url: shop.logo_url || '',
        email_logo_url: shop.email_logo_url || '',
        primary_color: shop.primary_color || '',
        secondary_color: shop.secondary_color || '',
        footer_text: footerParts.join(' | '),
      },
    });

    if (!sent) {
      return res.status(500).json({ success: false, error: 'Die Nachricht konnte nicht versendet werden. Bitte später erneut versuchen.' });
    }

    pruneContactRateLimit();
    contactRateLimit.set(ip, Date.now());
    res.json({ success: true, data: { recipient } });
  } catch (error: any) {
    console.error('Shop contact form error:', error);
    res.status(500).json({ success: false, error: 'Die Nachricht konnte nicht versendet werden.' });
  }
});

// Create new shop
router.post('/', (req, res) => {
  try {
    const body = req.body as any;
    const { customer_id, name, domain_slug, custom_domain, logo_url, primary_color, secondary_color, template, dhl_config, paypal_config } = body;
    const id = crypto.randomUUID();

    db.prepare(`
      INSERT INTO shops (id, customer_id, name, domain_slug, custom_domain, logo_url, primary_color, secondary_color, template, dhl_config, paypal_config)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      customer_id,
      name,
      domain_slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      custom_domain || null,
      logo_url,
      primary_color || '#000000',
      secondary_color || '#ffffff',
      template || 'standard',
      dhl_config ? JSON.stringify(dhl_config) : null,
      paypal_config ? JSON.stringify(paypal_config) : null
    );

    const shop: any = db.prepare('SELECT * FROM shops WHERE id = ?').get(id);
    
    // Parse JSON fields before returning
    if (shop) {
        if (shop.dhl_config) shop.dhl_config = JSON.parse(shop.dhl_config);
        if (shop.paypal_config) shop.paypal_config = JSON.parse(shop.paypal_config);
        if (shop.invoice_company) { try { shop.invoice_company = JSON.parse(shop.invoice_company); } catch { /* ungültiges JSON ignorieren */ } }
        if (shop.hero_images) shop.hero_images = normalizeHeroImages(JSON.parse(shop.hero_images));
        hideShopPaypalSecret(shop);
    }

    res.json({ success: true, data: shop });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Update shop
router.put('/:id', (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body as any;
    const { 
        name, domain_slug, custom_domain, logo_url, email_logo_url,
        notification_email,
        primary_color, secondary_color, template, 
        dhl_config, paypal_config,
        invoice_company,
        donations_enabled,
        vouchers_enabled,
        custom_shipping_enabled,
        free_shipping_threshold,
        order_number_circle, next_order_number,
        invoice_number_circle, next_invoice_number,
        hero_enabled,
        guest_checkout_enabled,
        hero_images,
        welcome_text,
        footer_logo_url, contact_phone, contact_email, contact_address, opening_hours,
        social_instagram, social_tiktok, social_whatsapp,
        impressum_text, privacy_text, agb_text, revocation_text, shipping_info_text, about_us_text, contact_text
    } = body;

    // 🎟️ Gutschein-Freigabe darf NUR ein Administrator ändern.
    // Ohne x-user-id Header (internes Admin-Frontend) bleibt die Änderung erlaubt.
    const voucherRequesterId = req.headers['x-user-id'] as string | undefined;
    let canEditVouchers = true;
    if (voucherRequesterId) {
        const requester = db.prepare('SELECT role FROM users WHERE id = ?').get(voucherRequesterId) as any;
        canEditVouchers = !!requester && requester.role === 'admin';
    }
    const existingShop = db.prepare('SELECT vouchers_enabled, custom_shipping_enabled, free_shipping_threshold, paypal_config, invoice_company FROM shops WHERE id = ?').get(id) as any;
    const resolvedVouchersEnabled = canEditVouchers
        ? (vouchers_enabled ? 1 : 0)
        : Number(existingShop?.vouchers_enabled || 0);

    // 🚚 Eigene Versandkosten + "versandkostenfrei ab" darf ebenfalls NUR ein Administrator ändern.
    const resolvedCustomShipping = canEditVouchers
        ? (custom_shipping_enabled ? 1 : 0)
        : Number(existingShop?.custom_shipping_enabled || 0);
    const resolvedFreeShippingThreshold = canEditVouchers
        ? (free_shipping_threshold === null || free_shipping_threshold === undefined || free_shipping_threshold === ''
            ? null
            : Number(free_shipping_threshold))
        : (existingShop?.free_shipping_threshold ?? null);

    // 💳 Shop-eigener PayPal-Account. Das Client-Secret wird nur überschrieben,
    // wenn tatsächlich ein neues eingegeben wurde – so bleibt ein bereits
    // hinterlegtes Secret erhalten, ohne es erneut übertragen zu müssen.
    let paypalConfigJson: string | null = null;
    if (paypal_config) {
        const incoming = typeof paypal_config === 'string' ? JSON.parse(paypal_config) : { ...paypal_config };
        delete incoming.has_secret;
        const hasNewSecret = incoming.client_secret && String(incoming.client_secret).trim() !== '';
        if (!hasNewSecret) {
            try {
                const prev = existingShop?.paypal_config ? JSON.parse(existingShop.paypal_config) : null;
                if (prev?.client_secret) incoming.client_secret = prev.client_secret;
                else delete incoming.client_secret;
            } catch {
                delete incoming.client_secret;
            }
        }
        paypalConfigJson = JSON.stringify(incoming);
    }

    // 🧾 Eigene Rechnungs-Firmendaten des Shops (JSON) oder null = globaler Standard.
    // 🎟️ Nur ein Administrator darf diese (finanziell/rechtlich relevanten) Daten ändern.
    const resolvedInvoiceCompanyJson = canEditVouchers
        ? (invoice_company ? JSON.stringify(invoice_company) : null)
        : (existingShop?.invoice_company ?? null);

    const query = `
      UPDATE shops 
      SET name = ?, domain_slug = ?, custom_domain = ?, logo_url = ?, email_logo_url = ?,
          notification_email = ?,
          primary_color = ?, secondary_color = ?, template = ?, 
          dhl_config = ?, paypal_config = ?,
          invoice_company = ?,
          donations_enabled = ?,
          vouchers_enabled = ?,
          custom_shipping_enabled = ?,
          free_shipping_threshold = ?,
          order_number_circle = ?, next_order_number = ?,
          invoice_number_circle = ?, next_invoice_number = ?,
          hero_enabled = ?,
          guest_checkout_enabled = ?,
          hero_images = ?,
          welcome_text = ?,
          about_us_text = ?, impressum_text = ?, privacy_text = ?, agb_text = ?,
          revocation_text = ?, shipping_info_text = ?, contact_text = ?
      WHERE id = ?
    `;

    const stmt = db.prepare(query);
    stmt.run(
      name,
      domain_slug,
      custom_domain || null,
      logo_url,
      email_logo_url || null,
      notification_email || null,
      primary_color,
      secondary_color,
      template,
      dhl_config ? JSON.stringify(dhl_config) : null,
      paypalConfigJson,
      resolvedInvoiceCompanyJson,
      donations_enabled ? 1 : 0,
      resolvedVouchersEnabled,
      resolvedCustomShipping,
      resolvedFreeShippingThreshold,
      order_number_circle || null,
      next_order_number || 1,
      invoice_number_circle || null,
      next_invoice_number || 1,
      hero_enabled === false || hero_enabled === 0 ? 0 : 1,
      guest_checkout_enabled === false || guest_checkout_enabled === 0 ? 0 : 1,
      hero_images ? JSON.stringify(hero_images) : null,
      welcome_text || null,
      emptyLegalTextToNull(about_us_text),
      emptyLegalTextToNull(impressum_text),
      emptyLegalTextToNull(privacy_text),
      emptyLegalTextToNull(agb_text),
      emptyLegalTextToNull(revocation_text),
      emptyLegalTextToNull(shipping_info_text),
      emptyLegalTextToNull(contact_text),
      id
    );

    const shop: any = db.prepare('SELECT * FROM shops WHERE id = ?').get(id);

    // Parse JSON fields before returning
    if (shop) {
        if (shop.dhl_config) shop.dhl_config = JSON.parse(shop.dhl_config);
        if (shop.paypal_config) shop.paypal_config = JSON.parse(shop.paypal_config);
        if (shop.invoice_company) { try { shop.invoice_company = JSON.parse(shop.invoice_company); } catch { /* ungültiges JSON ignorieren */ } }
        if (shop.hero_images) shop.hero_images = normalizeHeroImages(JSON.parse(shop.hero_images));
        hideShopPaypalSecret(shop);
        // Hinweis: Hier bewusst KEIN mergeGlobalShopContent -> der Admin-Editor soll die
        // rohen Shop-Werte sehen (leer = globaler Standardtext), damit keine Overrides entstehen.
    }

    res.json({ success: true, data: shop });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Delete shop
router.delete('/:id', (req, res) => {
  try {
    const { id } = req.params;
    db.prepare('DELETE FROM shops WHERE id = ?').run(id);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
