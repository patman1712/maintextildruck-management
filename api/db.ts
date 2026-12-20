import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs-extra';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure data directory exists
// In production (Railway), this should be a mounted volume path if persistence is needed across deployments
// e.g. /app/data
// Default to 'data' directory in project root if not specified
// CRITICAL: On Railway, we must use the absolute path /app/data if DATA_DIR is not set, 
// because process.cwd() might be /app but we want to be explicit about the volume mount point.
const DATA_DIR = process.env.DATA_DIR || (process.env.RAILWAY_ENVIRONMENT ? '/app/data' : path.join(process.cwd(), 'data'));
fs.ensureDirSync(DATA_DIR);

const dbPath = path.join(DATA_DIR, 'database.sqlite');
console.log(`Using database at: ${dbPath}`);

const db = new Database(dbPath);
db.pragma('temp_store = MEMORY');
db.pragma('foreign_keys = ON'); // Enable foreign key constraints

// --- Performance / Stabilität ---
// Auf Railway liegt die SQLite-Datei auf einem Netzwerk-Volume. Volltabellen-Scans
// blockieren den Node-Event-Loop (better-sqlite3 ist synchron) und legen Manager UND
// alle Shops gleichzeitig lahm. Ein großer Page-Cache hält die DB im RAM (kein
// Volume-Read pro Request); WAL + synchronous=NORMAL machen Writes günstiger.
// Bewusst KEIN mmap: mmap nutzt den verdrängbaren OS-Page-Cache und wird unter
// Memory-Druck auf dem Railway-Volume wieder langsam (jeder Request = Volume-Read).
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -65536');   // 64 MiB Page-Cache (negative Zahl = KiB)
db.pragma('busy_timeout = 5000');
try {
  const mode = String(db.pragma('journal_mode = WAL', { simple: true }) || '').toLowerCase();
  if (mode !== 'wal') {
    console.warn(`SQLite WAL nicht verfügbar (journal_mode=${mode || 'unbekannt'}) – nutze Standard-Journal.`);
  }
} catch (e: any) {
  console.warn('SQLite WAL-Aktivierung fehlgeschlagen – nutze Standard-Journal:', e?.message);
}

// Initialize tables
db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    address TEXT,
    shopware_url TEXT,
    shopware_version TEXT DEFAULT '6',
    shopware_access_key TEXT,
    shopware_secret_key TEXT,
    shopware_media_host TEXT,
    contact_person TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    customer_id TEXT, -- Link to customers table
    customer_name TEXT NOT NULL,
    customer_email TEXT,
    customer_phone TEXT,
    customer_address TEXT,
    customer_contact_person TEXT,
    deadline TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    order_number TEXT, -- Format: YYYY-XXXX
    processing INTEGER DEFAULT 0,
    produced INTEGER DEFAULT 0,
    production_status TEXT,
    invoiced INTEGER DEFAULT 0,
    invoiced_at DATETIME,
    invoiced_by TEXT,
    manual_invoice_reference TEXT,
    manual_invoice_note TEXT,
    steps TEXT,     -- stored as JSON string { processing: boolean, produced: boolean, invoiced: boolean }
    print_status TEXT DEFAULT 'pending', -- pending, ordered
    description TEXT,
    employees TEXT, -- stored as JSON string
    files TEXT,     -- stored as JSON string
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    customer_id TEXT,
    order_id TEXT,
    name TEXT NOT NULL,       -- Display name / Custom name
    original_name TEXT,       -- Original filename
    path TEXT NOT NULL,       -- URL/Path
    type TEXT NOT NULL,       -- print, vector, preview
    thumbnail TEXT,
    status TEXT DEFAULT 'active', -- NEW: status column
    print_status TEXT DEFAULT 'pending', -- pending, ordered, completed
    quantity INTEGER DEFAULT 1, -- NEW: quantity of prints needed
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS dtf_jobs (
    id TEXT PRIMARY KEY,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    pdf_urls TEXT,
    roll_width_mm INTEGER,
    roll_length_mm INTEGER,
    padding_mm INTEGER,
    files_json TEXT,
    pages_json TEXT,
    order_ids_json TEXT,
    stats_json TEXT,
    status TEXT DEFAULT 'completed', -- processing | completed | failed
    error TEXT
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'employee', -- 'admin' or 'employee'
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    website TEXT,
    customer_number TEXT,
    notes TEXT,
    email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    item_name TEXT NOT NULL,
    item_number TEXT,     -- Artikelnummer
    manual_order_number TEXT, -- Optional manual order reference
    color TEXT,
    size TEXT,
    quantity INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    status TEXT DEFAULT 'pending', -- pending, ordered, received
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_cancellations (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    cancellation_number TEXT NOT NULL,
    cancellation_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    cancellation_path TEXT,
    items_json TEXT NOT NULL,
    created_by TEXT,
    total_amount DECIMAL(10, 2) DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS faqs (
    id TEXT PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS downloads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    file_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Seed initial admin user if no users exist
const userCount = (db.prepare('SELECT COUNT(*) as count FROM users').get() as any).count;
if (userCount === 0) {
  console.log('Seeding initial admin user...');
  const adminId = Math.random().toString(36).substr(2, 9);
  const hashedPassword = bcrypt.hashSync('admin123', 10);
  
  db.prepare(`
    INSERT INTO users (id, username, password, name, role)
    VALUES (?, ?, ?, ?, ?)
  `).run(adminId, 'admin', hashedPassword, 'Administrator', 'admin');
  
  console.log('Admin user created. Username: admin, Password: admin123');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shopware_product_mappings (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    shopware_product_id TEXT NOT NULL,
    shopware_product_number TEXT,
    shopware_product_name TEXT,
    file_url TEXT NOT NULL,
    file_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    weight DECIMAL(10, 3) DEFAULT 0,
    FOREIGN KEY(customer_id) REFERENCES customers(id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS customer_products (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    name TEXT NOT NULL,
    product_number TEXT,
    source TEXT DEFAULT 'manual', -- 'manual' or 'shopware'
    shopware_product_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(customer_id) REFERENCES customers(id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS customer_product_files (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    file_url TEXT NOT NULL,
    file_name TEXT,
    thumbnail_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(product_id) REFERENCES customer_products(id) ON DELETE CASCADE
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS shops (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    name TEXT NOT NULL,
    domain_slug TEXT UNIQUE,
    logo_url TEXT,
    primary_color TEXT DEFAULT '#000000',
    secondary_color TEXT DEFAULT '#ffffff',
    template TEXT DEFAULT 'standard',
    dhl_config TEXT, -- JSON
    paypal_config TEXT, -- JSON
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(customer_id) REFERENCES customers(id)
  )
`);

try {
    const shopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
    if (!shopCols.some(col => col.name === 'donations_enabled')) {
        console.log('Migrating database: Adding donations_enabled to shops table');
        db.exec('ALTER TABLE shops ADD COLUMN donations_enabled BOOLEAN DEFAULT 0');
    }
} catch (error) {
    console.error('Migration error (donations_enabled):', error);
}

try {
    const custCols = db.prepare("PRAGMA table_info(customers)").all() as any[];
    if (!custCols.some(col => col.name === 'shopware_media_host')) {
        console.log('Migrating database: Adding shopware_media_host to customers table');
        db.exec('ALTER TABLE customers ADD COLUMN shopware_media_host TEXT');
    }
} catch (error) {
    console.error('Migration error (shopware_media_host):', error);
}

try {
  const donationCols = db.prepare("PRAGMA table_info(shop_donations)").all() as any[];
  if (!donationCols.some(col => col.name === 'payment_id')) {
    console.log('Migrating database: Adding payment_id to shop_donations table');
    db.exec("ALTER TABLE shop_donations ADD COLUMN payment_id TEXT");
  }
} catch (error) {
  console.error('Migration error (shop_donations payment_id):', error);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_categories (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT,
    image_url TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    parent_id TEXT, -- For nested categories
    password_hash TEXT,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY(parent_id) REFERENCES shop_categories(id) ON DELETE SET NULL
  )
`);

try {
  const shopCategoryCols = db.prepare("PRAGMA table_info(shop_categories)").all() as any[];
  if (!shopCategoryCols.some(col => col.name === 'password_hash')) {
    db.exec('ALTER TABLE shop_categories ADD COLUMN password_hash TEXT');
  }
  // Optionale Ausblendung aus der Navigation (Menüleiste/Seitenleiste). Die
  // Kategorie bleibt über ihren Direktlink erreichbar.
  if (!shopCategoryCols.some(col => col.name === 'is_hidden')) {
    db.exec('ALTER TABLE shop_categories ADD COLUMN is_hidden INTEGER DEFAULT 0');
  }
} catch (error) {
  console.error('Migration error (shop_categories password_hash):', error);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_category_access_tokens (
    token_hash TEXT PRIMARY KEY,
    category_id TEXT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(category_id) REFERENCES shop_categories(id) ON DELETE CASCADE
  )
`);

// Kurzzeitige Bestandsreservierungen (Warenkorb/Checkout-Holds).
// Verhindern, dass der letzte verfügbare Artikel (z. B. Bestand 1) gleichzeitig
// mehrfach in den Checkout/ zur Bestellung gelangt. Reservierungen laufen nach
// kurzer Zeit automatisch ab, damit kein Bestand dauerhaft blockiert bleibt.
db.exec(`
  CREATE TABLE IF NOT EXISTS shop_stock_reservations (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    assignment_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    session_token TEXT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_stock_reservations_lookup ON shop_stock_reservations(shop_id, assignment_id, expires_at)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_stock_reservations_token ON shop_stock_reservations(session_token)`);

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_product_assignment_categories (
    id TEXT PRIMARY KEY,
    shop_product_assignment_id TEXT NOT NULL,
    category_id TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_product_assignment_id) REFERENCES shop_product_assignments(id) ON DELETE CASCADE,
    FOREIGN KEY(category_id) REFERENCES shop_categories(id) ON DELETE CASCADE,
    UNIQUE(shop_product_assignment_id, category_id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS product_variables (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL, -- 'size' or 'color'
    variable_values TEXT NOT NULL, -- JSON string or comma-separated
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_variable_assignments (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    variable_id TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY(variable_id) REFERENCES product_variables(id) ON DELETE CASCADE
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS personalization_options (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL, -- 'text', 'number', 'logo'
    price_adjustment DECIMAL(10, 2) DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_product_assignments (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    category_id TEXT,
    price DECIMAL(10, 2),
    is_featured BOOLEAN DEFAULT 0,
    personalization_enabled BOOLEAN DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY(product_id) REFERENCES customer_products(id) ON DELETE CASCADE,
    FOREIGN KEY(category_id) REFERENCES shop_categories(id) ON DELETE SET NULL
  )
`);

// Migration for is_active and supplier_id
try {
    const shopProductAssignmentCols = db.prepare("PRAGMA table_info(shop_product_assignments)").all() as any[];
    const hasIsActive = shopProductAssignmentCols.some(col => col.name === 'is_active');
    if (!hasIsActive) {
        console.log('Migrating database: Adding is_active to shop_product_assignments table');
        db.exec('ALTER TABLE shop_product_assignments ADD COLUMN is_active BOOLEAN DEFAULT 1');
    }

    const hasSupplierId = shopProductAssignmentCols.some(col => col.name === 'supplier_id');
    if (!hasSupplierId) {
        console.log('Migrating database: Adding supplier_id to shop_product_assignments table');
        db.exec('ALTER TABLE shop_product_assignments ADD COLUMN supplier_id TEXT');
    }

    const hasDonationAmount = shopProductAssignmentCols.some(col => col.name === 'donation_amount');
    if (!hasDonationAmount) {
        console.log('Migrating database: Adding donation_amount to shop_product_assignments table');
        db.exec('ALTER TABLE shop_product_assignments ADD COLUMN donation_amount DECIMAL(10, 2) DEFAULT 0');
    }

    const hasStockEnabled = shopProductAssignmentCols.some(col => col.name === 'stock_enabled');
    if (!hasStockEnabled) {
        console.log('Migrating database: Adding stock_enabled to shop_product_assignments table');
        db.exec('ALTER TABLE shop_product_assignments ADD COLUMN stock_enabled INTEGER DEFAULT 0');
    }

    const hasStockQuantity = shopProductAssignmentCols.some(col => col.name === 'stock_quantity');
    if (!hasStockQuantity) {
        console.log('Migrating database: Adding stock_quantity to shop_product_assignments table');
        db.exec('ALTER TABLE shop_product_assignments ADD COLUMN stock_quantity INTEGER DEFAULT 0');
    }
} catch (error) {
    console.error('Migration error (is_active/supplier_id):', error);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_donations (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    order_item_id TEXT,
    order_number TEXT,
    order_date DATETIME,
    order_total_amount DECIMAL(10, 2),
    item_name TEXT,
    item_number TEXT,
    quantity INTEGER NOT NULL DEFAULT 1,
    item_total DECIMAL(10, 2) DEFAULT 0,
    donation_per_item DECIMAL(10, 2) NOT NULL DEFAULT 0,
    donation_total DECIMAL(10, 2) NOT NULL DEFAULT 0,
    paid INTEGER DEFAULT 0,
    paid_at DATETIME,
    paid_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE,
    FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
  )
`);

try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_shop_donations_shop_paid ON shop_donations(shop_id, paid)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_shop_donations_order ON shop_donations(order_id)');
} catch (e) {
    console.error('Migration error (shop_donations indexes):', e);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_donation_share_links (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    enabled INTEGER DEFAULT 1,
    password_hash TEXT,
    password_plain TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE
  )
`);

try {
  const cols = db.prepare("PRAGMA table_info(shop_donation_share_links)").all() as any[];
  if (!cols.some(col => col.name === 'password_plain')) {
    console.log('Migrating database: Adding password_plain to shop_donation_share_links table');
    db.exec("ALTER TABLE shop_donation_share_links ADD COLUMN password_plain TEXT");
  }
} catch (error) {
  console.error('Migration error (shop_donation_share_links password_plain):', error);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS donation_payments (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    paid_by TEXT,
    order_ids_json TEXT NOT NULL,
    total_orders INTEGER NOT NULL DEFAULT 0,
    total_donation DECIMAL(10, 2) NOT NULL DEFAULT 0,
    receipt_received INTEGER DEFAULT 0,
    receipt_received_at DATETIME,
    receipt_reference TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE
  )
`);

try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_donation_payments_shop ON donation_payments(shop_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_donation_payments_paid_at ON donation_payments(paid_at)');
} catch (e) {
  console.error('Migration error (donation_payments indexes):', e);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS shop_product_images (
    id TEXT PRIMARY KEY,
    shop_product_assignment_id TEXT NOT NULL,
    customer_product_file_id TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    personalization_option_ids TEXT, -- JSON array of option IDs
    variant_ids TEXT, -- JSON array of variant IDs (global variables)
    size_restrictions TEXT, -- JSON array of sizes
    attribute_restrictions TEXT, -- JSON object { [varId]: ["Value A", "Value B"] }
    FOREIGN KEY(shop_product_assignment_id) REFERENCES shop_product_assignments(id) ON DELETE CASCADE,
    FOREIGN KEY(customer_product_file_id) REFERENCES customer_product_files(id) ON DELETE CASCADE
  )
`);

// Migration for existing tables
try {
    const columns = db.prepare("PRAGMA table_info(shop_product_images)").all() as any[];
    if (!columns.some(c => c.name === 'attribute_restrictions')) {
        db.prepare("ALTER TABLE shop_product_images ADD COLUMN attribute_restrictions TEXT").run();
    }
} catch (e) {
    console.error("Migration failed:", e);
}

// Add variants column to shop_product_assignments
try {
  const shopProductImageCols = db.prepare("PRAGMA table_info(shop_product_images)").all() as any[];
  const hasPersonalizationOptionId = shopProductImageCols.some(col => col.name === 'personalization_option_id');
  if (!hasPersonalizationOptionId) {
    console.log('Migrating database: Adding personalization_option_id to shop_product_images table');
    db.exec('ALTER TABLE shop_product_images ADD COLUMN personalization_option_id TEXT');
  }

  const hasPersonalizationOptionIds = shopProductImageCols.some(col => col.name === 'personalization_option_ids');
  if (!hasPersonalizationOptionIds) {
    console.log('Migrating database: Adding personalization_option_ids to shop_product_images table');
    db.exec('ALTER TABLE shop_product_images ADD COLUMN personalization_option_ids TEXT');
    // Migrate existing data: Copy single ID to array if exists
    db.exec(`UPDATE shop_product_images SET personalization_option_ids = '["' || personalization_option_id || '"]' WHERE personalization_option_id IS NOT NULL`);
  }

  const shopProductAssignmentCols = db.prepare("PRAGMA table_info(shop_product_assignments)").all() as any[];
  const hasVariants = shopProductAssignmentCols.some(col => col.name === 'variants');
  if (!hasVariants) {
    console.log('Migrating database: Adding variants to shop_product_assignments table');
    db.exec('ALTER TABLE shop_product_assignments ADD COLUMN variants TEXT');
  }
  
  const hasPersonalizationOptions = shopProductAssignmentCols.some(col => col.name === 'personalization_options');
  if (!hasPersonalizationOptions) {
    console.log('Migrating database: Adding personalization_options to shop_product_assignments table');
    db.exec('ALTER TABLE shop_product_assignments ADD COLUMN personalization_options TEXT'); // JSON array of selected option IDs
  }

  const hasVariantIds = shopProductImageCols.some(col => col.name === 'variant_ids');
  if (!hasVariantIds) {
    console.log('Migrating database: Adding variant_ids to shop_product_images table');
    db.exec('ALTER TABLE shop_product_images ADD COLUMN variant_ids TEXT'); // JSON array of assigned variable IDs
  }

  const hasSizeRestrictions = shopProductImageCols.some(col => col.name === 'size_restrictions');
  if (!hasSizeRestrictions) {
    console.log('Migrating database: Adding size_restrictions to shop_product_images table');
    db.exec('ALTER TABLE shop_product_images ADD COLUMN size_restrictions TEXT'); // JSON array of allowed size strings
  }
  // Migration: Fix missing customer_id for shop orders
  try {
      const ordersWithMissingCustomer = db.prepare("SELECT count(*) as count FROM orders WHERE shop_id IS NOT NULL AND customer_id IS NULL").get() as any;
      if (ordersWithMissingCustomer.count > 0) {
          console.log(`Migrating database: Fixing ${ordersWithMissingCustomer.count} shop orders with missing customer_id`);
          const updates = db.prepare(`
              UPDATE orders 
              SET customer_id = (SELECT customer_id FROM shops WHERE shops.id = orders.shop_id)
              WHERE shop_id IS NOT NULL AND customer_id IS NULL
          `).run();
          console.log(`Fixed ${updates.changes} orders.`);
      }
  } catch (e) {
      console.error('Migration error (fix shop orders):', e);
  }

  // Migration: Populate shop_product_assignment_categories from existing category_id
  try {
      const assignmentCategoriesCount = db.prepare("SELECT count(*) as count FROM shop_product_assignment_categories").get() as any;
      if (assignmentCategoriesCount.count === 0) {
          console.log('Migrating database: Moving existing categories to shop_product_assignment_categories table');
          db.exec(`
              INSERT OR IGNORE INTO shop_product_assignment_categories (id, shop_product_assignment_id, category_id)
              SELECT 
                  lower(hex(randomblob(16))), -- generate UUID
                  id, 
                  category_id 
              FROM shop_product_assignments 
              WHERE category_id IS NOT NULL
          `);
      }
  } catch (e) {
      console.error('Migration error (category junction):', e);
  }
} catch (error) {
  console.error('Migration error (variants/personalization):', error);
}

// Migration: Add customer_id if it doesn't exist (for existing databases)
try {
  const columns = db.prepare("PRAGMA table_info(orders)").all() as any[];
  const hasCustomerId = columns.some(col => col.name === 'customer_id');
  if (!hasCustomerId) {
    console.log('Migrating database: Adding customer_id to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN customer_id TEXT');
  }

  const hasCustomerContact = columns.some(col => col.name === 'customer_contact_person');
  if (!hasCustomerContact) {
    console.log('Migrating database: Adding customer_contact_person to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN customer_contact_person TEXT');
  }

  const hasOrderNumber = columns.some(col => col.name === 'order_number');
  if (!hasOrderNumber) {
    console.log('Migrating database: Adding order_number to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN order_number TEXT');
  }

  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_number_unique ON orders(order_number) WHERE order_number IS NOT NULL");
  } catch (e) {
    console.log('Could not create unique index on orders.order_number (duplicates may exist):', e);
  }

  const hasPrintStatus = columns.some(col => col.name === 'print_status');
  if (!hasPrintStatus) {
    console.log('Migrating database: Adding print_status to orders table');
    db.exec("ALTER TABLE orders ADD COLUMN print_status TEXT DEFAULT 'pending'");
  }

  const orderItemColumns = db.prepare("PRAGMA table_info(order_items)").all() as any[];
  const hasItemNumber = orderItemColumns.some(col => col.name === 'item_number');
  if (!hasItemNumber) {
    console.log('Migrating database: Adding item_number to order_items table');
    db.exec('ALTER TABLE order_items ADD COLUMN item_number TEXT');
  }

  const hasManualOrderNumber = orderItemColumns.some(col => col.name === 'manual_order_number');
  if (!hasManualOrderNumber) {
    console.log('Migrating database: Adding manual_order_number to order_items table');
    db.exec('ALTER TABLE order_items ADD COLUMN manual_order_number TEXT');
  }

  console.log('Checking database schema for missing columns...');
  const customerColumns = db.prepare("PRAGMA table_info(customers)").all() as any[];
  const hasShopwareUrl = customerColumns.some(col => col.name === 'shopware_url');
  if (!hasShopwareUrl) {
    console.log('Migrating database: Adding shopware columns to customers table');
    db.exec('ALTER TABLE customers ADD COLUMN shopware_url TEXT');
    db.exec("ALTER TABLE customers ADD COLUMN shopware_version TEXT DEFAULT '6'");
    db.exec('ALTER TABLE customers ADD COLUMN shopware_access_key TEXT');
    db.exec('ALTER TABLE customers ADD COLUMN shopware_secret_key TEXT');
  } else {
    // Check if shopware_version exists
    const hasShopwareVersion = customerColumns.some(col => col.name === 'shopware_version');
    if (!hasShopwareVersion) {
        console.log('Migrating database: Adding shopware_version to customers table');
        db.exec("ALTER TABLE customers ADD COLUMN shopware_version TEXT DEFAULT '6'");
    }
  }

  const hasContactPerson = customerColumns.some(col => col.name === 'contact_person');
  if (!hasContactPerson) {
    console.log('Migrating database: Adding contact_person to customers table');
    db.exec('ALTER TABLE customers ADD COLUMN contact_person TEXT');
  }

  const customerProductColumns = db.prepare("PRAGMA table_info(customer_products)").all() as any[];
  const hasSupplierId = customerProductColumns.some(col => col.name === 'supplier_id');
  if (!hasSupplierId) {
    console.log('Migrating database: Adding supplier_id to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN supplier_id TEXT');
  }

  const customerProductFileColumns = db.prepare("PRAGMA table_info(customer_product_files)").all() as any[];
  const hasType = customerProductFileColumns.some(col => col.name === 'type');
  if (!hasType) {
    console.log('Migrating database: Adding type to customer_product_files table');
    db.exec("ALTER TABLE customer_product_files ADD COLUMN type TEXT DEFAULT 'print'");
  }

  const hasQuantity = customerProductFileColumns.some(col => col.name === 'quantity');
  if (!hasQuantity) {
    console.log('Migrating database: Adding quantity to customer_product_files table');
    db.exec("ALTER TABLE customer_product_files ADD COLUMN quantity INTEGER DEFAULT 1");
  }

  const hasApprovalToken = columns.some(col => col.name === 'approval_token');
  if (!hasApprovalToken) {
    console.log('Migrating database: Adding approval columns to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN approval_token TEXT');
    db.exec("ALTER TABLE orders ADD COLUMN approval_status TEXT DEFAULT 'pending'");
    db.exec('ALTER TABLE orders ADD COLUMN approved_by TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN approved_at DATETIME');
    db.exec('ALTER TABLE orders ADD COLUMN rejection_reason TEXT');
  }

  const hasApprovalComment = columns.some(col => col.name === 'approval_comment');
  if (!hasApprovalComment) {
    console.log('Migrating database: Adding approval_comment to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN approval_comment TEXT');
  }

  const hasShopwareOrderId = columns.some(col => col.name === 'shopware_order_id');
  if (!hasShopwareOrderId) {
    console.log('Migrating database: Adding shopware_order_id to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN shopware_order_id TEXT');
  }

  const hasSteps = columns.some(col => col.name === 'steps');
  if (!hasSteps) {
      console.log('Migrating database: Adding steps to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN steps TEXT'); // JSON string for { processing: boolean, produced: boolean, invoiced: boolean }
  }

  const hasInvoicedAt = columns.some(col => col.name === 'invoiced_at');
  if (!hasInvoicedAt) {
    console.log('Migrating database: Adding invoiced_at to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN invoiced_at DATETIME');
  }

  const hasInvoicedBy = columns.some(col => col.name === 'invoiced_by');
  if (!hasInvoicedBy) {
    console.log('Migrating database: Adding invoiced_by to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN invoiced_by TEXT');
  }

  const hasManualInvoiceReference = columns.some(col => col.name === 'manual_invoice_reference');
  if (!hasManualInvoiceReference) {
    console.log('Migrating database: Adding manual_invoice_reference to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN manual_invoice_reference TEXT');
  }

  const hasManualInvoiceNote = columns.some(col => col.name === 'manual_invoice_note');
  if (!hasManualInvoiceNote) {
    console.log('Migrating database: Adding manual_invoice_note to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN manual_invoice_note TEXT');
  }

  const hasProductionStatus = columns.some(col => col.name === 'production_status');
  if (!hasProductionStatus) {
    console.log('Migrating database: Adding production_status to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN production_status TEXT');
  }

  const hasDeletedAt = columns.some(col => col.name === 'deleted_at');
  if (!hasDeletedAt) {
    console.log('Migrating database: Adding deleted_at to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN deleted_at DATETIME');
  }

  const hasDeletedBy = columns.some(col => col.name === 'deleted_by');
  if (!hasDeletedBy) {
    console.log('Migrating database: Adding deleted_by to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN deleted_by TEXT');
  }

  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_orders_deleted_at ON orders(deleted_at)');
  } catch {}

  const fileColumns = db.prepare("PRAGMA table_info(files)").all() as any[];
  const hasPrintStatusFile = fileColumns.some(col => col.name === 'print_status');
  if (!hasPrintStatusFile) {
      console.log('Migrating database: Adding print_status to files table');
      db.exec("ALTER TABLE files ADD COLUMN print_status TEXT DEFAULT 'pending'");
  }

  const hasThumbnailFile = fileColumns.some(col => col.name === 'thumbnail');
  if (!hasThumbnailFile) {
      console.log('Migrating database: Adding thumbnail to files table');
      db.exec("ALTER TABLE files ADD COLUMN thumbnail TEXT");
  }

  const hasStatusFile = fileColumns.some(col => col.name === 'status');
  if (!hasStatusFile) {
      console.log('Migrating database: Adding status to files table');
      db.exec("ALTER TABLE files ADD COLUMN status TEXT DEFAULT 'active'");
  }

  const hasQuantityFile = fileColumns.some(col => col.name === 'quantity');
  if (!hasQuantityFile) {
      console.log('Migrating database: Adding quantity to files table');
      db.exec("ALTER TABLE files ADD COLUMN quantity INTEGER DEFAULT 1");
  }

  const customerProductCols = db.prepare("PRAGMA table_info(customer_products)").all() as any[];
  const hasColor = customerProductCols.some(col => col.name === 'color');
  if (!hasColor) {
    console.log('Migrating database: Adding color/size to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN color TEXT');
    db.exec('ALTER TABLE customer_products ADD COLUMN size TEXT');
  }

  const hasDescription = customerProductCols.some(col => col.name === 'description');
  if (!hasDescription) {
    console.log('Migrating database: Adding description to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN description TEXT');
  }

  const shopCategoryCols = db.prepare("PRAGMA table_info(shop_categories)").all() as any[];
  const hasParentId = shopCategoryCols.some(col => col.name === 'parent_id');
  if (!hasParentId) {
    console.log('Migrating database: Adding parent_id to shop_categories table');
    db.exec('ALTER TABLE shop_categories ADD COLUMN parent_id TEXT');
  }

  const shopProductAssignmentCols = db.prepare("PRAGMA table_info(shop_product_assignments)").all() as any[];
  const hasPersonalizationEnabled = shopProductAssignmentCols.some(col => col.name === 'personalization_enabled');
  if (!hasPersonalizationEnabled) {
    console.log('Migrating database: Adding personalization_enabled to shop_product_assignments table');
    db.exec('ALTER TABLE shop_product_assignments ADD COLUMN personalization_enabled BOOLEAN DEFAULT 0');
  }

  const hasManufacturerInfo = customerProductCols.some(col => col.name === 'manufacturer_info');
  if (!hasManufacturerInfo) {
    console.log('Migrating database: Adding manufacturer_info to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN manufacturer_info TEXT');
  }

  const hasWeight = customerProductCols.some(col => col.name === 'weight');
  if (!hasWeight) {
    console.log('Migrating database: Adding weight to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN weight DECIMAL(10, 3) DEFAULT 0');
  }

  const hasDescriptionShopware = customerProductCols.some(col => col.name === 'shopware_description');
  if (!hasDescriptionShopware) {
    console.log('Migrating database: Adding shopware_description to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN shopware_description TEXT');
  }

  const hasManufacturerShopware = customerProductCols.some(col => col.name === 'shopware_manufacturer');
  if (!hasManufacturerShopware) {
    console.log('Migrating database: Adding shopware_manufacturer to customer_products table');
    db.exec('ALTER TABLE customer_products ADD COLUMN shopware_manufacturer TEXT');
  }

  const hasShopwareImages = customerProductCols.some(col => col.name === 'shopware_images');
  if (!hasShopwareImages) {
      console.log('Migrating database: Adding shopware_images to customer_products table');
      db.exec('ALTER TABLE customer_products ADD COLUMN shopware_images TEXT'); // JSON array of image URLs
  }

  // Migration for Shop Orders
  const orderCols = db.prepare("PRAGMA table_info(orders)").all() as any[];
  const hasShopId = orderCols.some(col => col.name === 'shop_id');
  if (!hasShopId) {
    console.log('Migrating database: Adding shop_id and shop_customer_id to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN shop_id TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN shop_customer_id TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN total_amount DECIMAL(10, 2)');
    db.exec('ALTER TABLE orders ADD COLUMN shipping_costs DECIMAL(10, 2)');
    db.exec('ALTER TABLE orders ADD COLUMN payment_method TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT "pending"');
  }

  const hasTransactionId = orderCols.some(col => col.name === 'transaction_id');
  if (!hasTransactionId) {
      console.log('Migrating database: Adding transaction_id to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN transaction_id TEXT');
  }

  // Zufälliges Zugriffstoken für die öffentliche Bestellabschlussseite (Gastbestellungen).
  const hasSuccessToken = orderCols.some(col => col.name === 'success_token');
  if (!hasSuccessToken) {
      console.log('Migrating database: Adding success_token to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN success_token TEXT');
  }

  // Zeitpunkt der tatsächlich versendeten Bestellbestätigungs-Mail (für die
  // Bestellabschlussseite: E-Mail-Versand nur bestätigen, wenn er erfolgt ist).
  const hasConfirmationEmailSentAt = orderCols.some(col => col.name === 'confirmation_email_sent_at');
  if (!hasConfirmationEmailSentAt) {
      console.log('Migrating database: Adding confirmation_email_sent_at to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN confirmation_email_sent_at TEXT');
  }

  const hasTrackingNumber = orderCols.some(col => col.name === 'tracking_number');
  if (!hasTrackingNumber) {
    console.log('Migrating database: Adding tracking_number, label_url and shipped_at to orders table');
    db.exec('ALTER TABLE orders ADD COLUMN tracking_number TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN label_url TEXT');
    db.exec('ALTER TABLE orders ADD COLUMN shipped_at DATETIME');
  } else {
    // Check for shipped_at specifically as it might be missing even if tracking_number exists
    const hasShippedAt = orderCols.some(col => col.name === 'shipped_at');
    if (!hasShippedAt) {
         console.log('Migrating database: Adding shipped_at to orders table');
         db.exec('ALTER TABLE orders ADD COLUMN shipped_at DATETIME');
    }
  }

  // Migration: Add API Key to shipping configs
  try {
    const shopShippingCols = db.prepare("PRAGMA table_info(shop_shipping_config)").all() as any[];
    if (shopShippingCols.length > 0) { // Table exists
        const hasApiKey = shopShippingCols.some(col => col.name === 'dhl_api_key');
        if (!hasApiKey) {
            console.log('Migrating database: Adding dhl_api_key to shop_shipping_config table');
            db.exec('ALTER TABLE shop_shipping_config ADD COLUMN dhl_api_key TEXT');
        }
        
        const hasSandbox = shopShippingCols.some(col => col.name === 'dhl_sandbox');
        if (!hasSandbox) {
            console.log('Migrating database: Adding dhl_sandbox to shop_shipping_config table');
            db.exec('ALTER TABLE shop_shipping_config ADD COLUMN dhl_sandbox BOOLEAN DEFAULT 0');
        }
    }
    
    const globalShippingCols = db.prepare("PRAGMA table_info(global_shipping_config)").all() as any[];
    if (globalShippingCols.length > 0) { // Table exists
        const hasGlobalApiKey = globalShippingCols.some(col => col.name === 'dhl_api_key');
        if (!hasGlobalApiKey) {
            console.log('Migrating database: Adding dhl_api_key to global_shipping_config table');
            db.exec('ALTER TABLE global_shipping_config ADD COLUMN dhl_api_key TEXT');
        }

        const hasGlobalSandbox = globalShippingCols.some(col => col.name === 'dhl_sandbox');
        if (!hasGlobalSandbox) {
            console.log('Migrating database: Adding dhl_sandbox to global_shipping_config table');
            db.exec('ALTER TABLE global_shipping_config ADD COLUMN dhl_sandbox BOOLEAN DEFAULT 0');
        }
    }
  } catch (e) {
    console.error('Migration error (api key):', e);
  }

  // Migration: Add packaging_weight to shipping configs
  try {
    const shopShippingCols = db.prepare("PRAGMA table_info(shop_shipping_config)").all() as any[];
    if (shopShippingCols.length > 0) {
        const hasWeight = shopShippingCols.some(col => col.name === 'packaging_weight');
        if (!hasWeight) {
            console.log('Migrating database: Adding packaging_weight to shop_shipping_config table');
            db.exec('ALTER TABLE shop_shipping_config ADD COLUMN packaging_weight DECIMAL(10, 3) DEFAULT 0');
        }

        const hasTiers = shopShippingCols.some(col => col.name === 'shipping_tiers');
        if (!hasTiers) {
            console.log('Migrating database: Adding shipping_tiers to shop_shipping_config table');
            db.exec('ALTER TABLE shop_shipping_config ADD COLUMN shipping_tiers TEXT'); // JSON array
        }
    }
    
    const globalShippingCols = db.prepare("PRAGMA table_info(global_shipping_config)").all() as any[];
    if (globalShippingCols.length > 0) {
        const hasWeight = globalShippingCols.some(col => col.name === 'packaging_weight');
        if (!hasWeight) {
            console.log('Migrating database: Adding packaging_weight to global_shipping_config table');
            db.exec('ALTER TABLE global_shipping_config ADD COLUMN packaging_weight DECIMAL(10, 3) DEFAULT 0');
        }

        const hasTiers = globalShippingCols.some(col => col.name === 'shipping_tiers');
        if (!hasTiers) {
            console.log('Migrating database: Adding shipping_tiers to global_shipping_config table');
            db.exec('ALTER TABLE global_shipping_config ADD COLUMN shipping_tiers TEXT'); // JSON array
        }
    }
  } catch (e) {
    console.error('Migration error (packaging_weight):', e);
  }

  // ============================================
  // NEU: Pickup / Abholung Packstation Migrationen
  // ============================================
  // Migration: Orders erweitern um Pickup Felder
  try {
    const orderCols = db.prepare("PRAGMA table_info(orders)").all() as any[];
    if (!orderCols.some(col => col.name === 'shipping_method')) {
      console.log('Migrating database: Adding shipping_method to orders (default: dhl)');
      db.exec("ALTER TABLE orders ADD COLUMN shipping_method TEXT DEFAULT 'dhl'");
    }
    if (!orderCols.some(col => col.name === 'pickup_code')) {
      console.log('Migrating database: Adding pickup_code to orders');
      db.exec("ALTER TABLE orders ADD COLUMN pickup_code TEXT");
    }
    if (!orderCols.some(col => col.name === 'pickup_compartment')) {
      console.log('Migrating database: Adding pickup_compartment to orders');
      db.exec("ALTER TABLE orders ADD COLUMN pickup_compartment TEXT");
    }
    if (!orderCols.some(col => col.name === 'pickup_status')) {
      console.log('Migrating database: Adding pickup_status to orders (default: pending)');
      db.exec("ALTER TABLE orders ADD COLUMN pickup_status TEXT DEFAULT 'pending'");
    }
    if (!orderCols.some(col => col.name === 'pickup_option_id')) {
      console.log('Migrating database: Adding pickup_option_id to orders (gewählte Abhol-/Übergabeoption)');
      db.exec("ALTER TABLE orders ADD COLUMN pickup_option_id TEXT");
    }
    if (!orderCols.some(col => col.name === 'dtf_printed_at')) {
      console.log('Migrating database: Adding dtf_printed_at to orders (Druck-Datum für DTF-Bögen)');
      db.exec("ALTER TABLE orders ADD COLUMN dtf_printed_at TEXT");
    }
    if (!orderCols.some(col => col.name === 'production_start_email_sent_at')) {
      console.log('Migrating database: Adding production_start_email_sent_at to orders (einmalige Produktionsstart-Mail)');
      db.exec("ALTER TABLE orders ADD COLUMN production_start_email_sent_at TEXT");
    }
    // Einmal-Versand-Flags für statusabhängige Mails (verhindern Doppelversand
    // bei wiederholten Status-/Zahlungs-Updates desselben Übergangs).
    if (!orderCols.some(col => col.name === 'payment_confirmation_email_sent_at')) {
      console.log('Migrating database: Adding payment_confirmation_email_sent_at to orders');
      db.exec("ALTER TABLE orders ADD COLUMN payment_confirmation_email_sent_at TEXT");
    }
    if (!orderCols.some(col => col.name === 'completion_email_sent_at')) {
      console.log('Migrating database: Adding completion_email_sent_at to orders');
      db.exec("ALTER TABLE orders ADD COLUMN completion_email_sent_at TEXT");
    }
    if (!orderCols.some(col => col.name === 'cancellation_email_sent_at')) {
      console.log('Migrating database: Adding cancellation_email_sent_at to orders');
      db.exec("ALTER TABLE orders ADD COLUMN cancellation_email_sent_at TEXT");
    }
    if (!orderCols.some(col => col.name === 'refund_email_sent_at')) {
      console.log('Migrating database: Adding refund_email_sent_at to orders');
      db.exec("ALTER TABLE orders ADD COLUMN refund_email_sent_at TEXT");
    }
  } catch (e) {
    console.error('Migration error (orders pickup fields):', e);
  }

  // --- DTF Jobs: Status-/Fehlerspalten für asynchrone Generierung (Polling) ---
  try {
    const dtfJobsCols = db.prepare("PRAGMA table_info(dtf_jobs)").all() as any[];
    if (!dtfJobsCols.some(col => col.name === 'status')) {
      console.log('Migrating database: Adding status to dtf_jobs');
      db.exec("ALTER TABLE dtf_jobs ADD COLUMN status TEXT DEFAULT 'completed'");
    }
    if (!dtfJobsCols.some(col => col.name === 'error')) {
      console.log('Migrating database: Adding error to dtf_jobs');
      db.exec("ALTER TABLE dtf_jobs ADD COLUMN error TEXT");
    }
  } catch (e) {
    console.error('Migration error (dtf_jobs status):', e);
  }

  // --- Retro-Fill (IMMER ausführen, NICHT nur bei neuer Spalte!): Bereits vorhandene dtf_jobs + files Tabelle in Orders nachträglich eintragen. Idempotent. ---
  try {
    const dtfJobsCols = db.prepare("PRAGMA table_info(dtf_jobs)").all() as any[];
    const hasCreatedAt = dtfJobsCols.some(col => col.name === 'created_at');
    const jobs = db.prepare(`SELECT id${hasCreatedAt ? ', created_at' : ''}, order_ids_json FROM dtf_jobs`).all() as any[];

    // --- 1. Runde: dtf_jobs ---
    let retroUpdated = 0;
    try {
      const updateStmt = db.prepare(`UPDATE orders SET dtf_printed_at = ? WHERE id = ? AND dtf_printed_at IS NULL`);
      const tx = db.transaction(() => {
        for (const job of jobs) {
          let jobTs = job.created_at;
          if (!jobTs) {
            const m = /(\d{10})/.exec(job.id || '');
            jobTs = m ? new Date(Number(m[1]) * 1000).toISOString() : new Date().toISOString();
          }
          let orderIds: string[] = [];
          try { orderIds = JSON.parse(job.order_ids_json || '[]'); } catch {}
          if (!Array.isArray(orderIds)) continue;
          for (const orderId of orderIds) {
            if (!orderId) continue;
            const info = updateStmt.run(jobTs, orderId);
            if (info.changes > 0) retroUpdated++;
          }
        }
      });
      tx();
      if (retroUpdated > 0) {
        console.log(`DTF Retro-Fill 1/2 Startup (Jobs): ${retroUpdated} Orders mit dtf_printed_at aus ${jobs.length} dtf_jobs nachträglich befüllt!`);
      }
    } catch (e) { console.error('Retro-Fill 1 Fehler:', e); }

    // --- 2. Runde (NEU!): files.order_id type=dtf/print/preview/vector ---
    // Auch wenn Auftrag KEIN dtf_job hat, aber direkt DTF-Dateien per Upload im Auftrag hochgeladen wurden!
    try {
      const filesCols = db.prepare("PRAGMA table_info(files)").all() as any[];
      const hasOrderId = filesCols.some(col => col.name === 'order_id');
      const hasFilesType = filesCols.some(col => col.name === 'type');
      if (hasOrderId && hasFilesType) {
        const rows = db.prepare(`
          SELECT order_id, MIN(created_at) as first_date
          FROM files
          WHERE order_id IS NOT NULL
            AND (type = 'dtf' OR type = 'print' OR type = 'preview' OR type = 'vector' OR type = 'unknown')
          GROUP BY order_id
        `).all() as any[];
        if (rows.length > 0) {
          const updateStmt2 = db.prepare(`UPDATE orders SET dtf_printed_at = ? WHERE id = ? AND dtf_printed_at IS NULL`);
          let fileUpdates = 0;
          const tx2 = db.transaction(() => {
            for (const r of rows) {
              if (!r.order_id || !r.first_date) continue;
              const info = updateStmt2.run(r.first_date, r.order_id);
              if (info.changes > 0) fileUpdates++;
            }
          });
          tx2();
          if (fileUpdates > 0) {
            console.log(`DTF Retro-Fill 2/2 Startup (Files Tabelle): ${fileUpdates} Orders mit dtf_printed_at aus hochgeladenen Dateien nachträglich befüllt!`);
          }
        }
      }
    } catch (fileRetroErr) {
      console.error('DTF Retro-Fill 2 Fehler (unschädlich):', fileRetroErr);
    }
  } catch (retroErr) {
    console.error('Migration retro dtf_printed_at fill Fehler (unschädlich):', retroErr);
  }

  // Migration: Shipping Configs (Shop + Global) erweitern um Pickup Einstellungen
  try {
    const shopShippingCols = db.prepare("PRAGMA table_info(shop_shipping_config)").all() as any[];
    if (shopShippingCols.length > 0) {
      if (!shopShippingCols.some(col => col.name === 'pickup_enabled')) {
        console.log('Migrating database: Adding pickup_enabled to shop_shipping_config');
        db.exec("ALTER TABLE shop_shipping_config ADD COLUMN pickup_enabled BOOLEAN DEFAULT 0");
      }
      if (!shopShippingCols.some(col => col.name === 'pickup_fee')) {
        console.log('Migrating database: Adding pickup_fee to shop_shipping_config');
        db.exec("ALTER TABLE shop_shipping_config ADD COLUMN pickup_fee DECIMAL(10, 2) DEFAULT 0.00");
      }
      if (!shopShippingCols.some(col => col.name === 'pickup_email_template')) {
        console.log('Migrating database: Adding pickup_email_template to shop_shipping_config');
        db.exec("ALTER TABLE shop_shipping_config ADD COLUMN pickup_email_template TEXT");
      }
      if (!shopShippingCols.some(col => col.name === 'pickup_options')) {
        console.log('Migrating database: Adding pickup_options to shop_shipping_config');
        // JSON-Array individueller Abhol-/Übergabeoptionen:
        // [{ id, label, description, fee, email_template, enabled }]
        db.exec("ALTER TABLE shop_shipping_config ADD COLUMN pickup_options TEXT");
      }
    }

    const globalShippingCols = db.prepare("PRAGMA table_info(global_shipping_config)").all() as any[];
    if (globalShippingCols.length > 0) {
      if (!globalShippingCols.some(col => col.name === 'pickup_enabled')) {
        console.log('Migrating database: Adding pickup_enabled to global_shipping_config');
        db.exec("ALTER TABLE global_shipping_config ADD COLUMN pickup_enabled BOOLEAN DEFAULT 0");
      }
      if (!globalShippingCols.some(col => col.name === 'pickup_fee')) {
        console.log('Migrating database: Adding pickup_fee to global_shipping_config');
        db.exec("ALTER TABLE global_shipping_config ADD COLUMN pickup_fee DECIMAL(10, 2) DEFAULT 0.00");
      }
      if (!globalShippingCols.some(col => col.name === 'pickup_email_template')) {
        console.log('Migrating database: Adding pickup_email_template to global_shipping_config');
        db.exec("ALTER TABLE global_shipping_config ADD COLUMN pickup_email_template TEXT");
      }
      if (!globalShippingCols.some(col => col.name === 'pickup_options')) {
        console.log('Migrating database: Adding pickup_options to global_shipping_config');
        db.exec("ALTER TABLE global_shipping_config ADD COLUMN pickup_options TEXT");
      }
    }
  } catch (e) {
    console.error('Migration error (pickup config fields):', e);
  }
  // ============================================

  // New table for shipping configuration
  db.exec(`
    CREATE TABLE IF NOT EXISTS shop_shipping_config (
      shop_id TEXT PRIMARY KEY,
      dhl_user TEXT,
      dhl_signature TEXT,
      dhl_ekp TEXT,
      dhl_api_key TEXT,
      dhl_sandbox BOOLEAN DEFAULT 0,
      dhl_participation TEXT DEFAULT '01',
      sender_name TEXT,
      sender_street TEXT,
      sender_house_number TEXT,
      sender_zip TEXT,
      sender_city TEXT,
      sender_country TEXT DEFAULT 'DEU',
      packaging_weight DECIMAL(10, 3) DEFAULT 0,
      shipping_tiers TEXT, -- JSON array of {min: number, max: number, price: number}
      pickup_enabled BOOLEAN DEFAULT 0,
      pickup_fee DECIMAL(10, 2) DEFAULT 0.00,
      pickup_email_template TEXT,
      pickup_options TEXT, -- JSON array of {id, label, description, fee, email_template, enabled}
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS global_shipping_config (
      id TEXT PRIMARY KEY DEFAULT 'main',
      dhl_user TEXT,
      dhl_signature TEXT,
      dhl_ekp TEXT,
      dhl_api_key TEXT,
      dhl_sandbox BOOLEAN DEFAULT 0,
      dhl_participation TEXT DEFAULT '01',
      sender_name TEXT,
      sender_street TEXT,
      sender_house_number TEXT,
      sender_zip TEXT,
      sender_city TEXT,
      sender_country TEXT DEFAULT 'DEU',
      packaging_weight DECIMAL(10, 3) DEFAULT 0,
      shipping_tiers TEXT, -- JSON array of {min: number, max: number, price: number}
      pickup_enabled BOOLEAN DEFAULT 0,
      pickup_fee DECIMAL(10, 2) DEFAULT 0.00,
      pickup_email_template TEXT,
      pickup_options TEXT, -- JSON array of {id, label, description, fee, email_template, enabled}
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migration for Order Number Circles
  const shopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
  const hasOrderCircle = shopCols.some(col => col.name === 'order_number_circle');
  if (!hasOrderCircle) {
    console.log('Migrating database: Adding order_number_circle to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN order_number_circle TEXT'); // e.g. "RE-{YYYY}-"
    db.exec('ALTER TABLE shops ADD COLUMN next_order_number INTEGER DEFAULT 1');
  }

  // Migration for Order Items price
  const orderItemCols = db.prepare("PRAGMA table_info(order_items)").all() as any[];
  const hasPrice = orderItemCols.some(col => col.name === 'price');
  if (!hasPrice) {
    console.log('Migrating database: Adding price to order_items table');
    db.exec('ALTER TABLE order_items ADD COLUMN price DECIMAL(10, 2)');
  }

  // Migration for Shop Hero Images (Slider)
  const shopColsHero = db.prepare("PRAGMA table_info(shops)").all() as any[];
  const hasHeroImages = shopColsHero.some(col => col.name === 'hero_images');
  if (!hasHeroImages) {
    console.log('Migrating database: Adding hero_images to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN hero_images TEXT'); // JSON array of image URLs
  }

  const shopColsHeroEnabled = db.prepare("PRAGMA table_info(shops)").all() as any[];
  const hasHeroEnabled = shopColsHeroEnabled.some(col => col.name === 'hero_enabled');
  if (!hasHeroEnabled) {
    console.log('Migrating database: Adding hero_enabled to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN hero_enabled INTEGER DEFAULT 1');
  }

  const shopColsGuestCheckout = db.prepare("PRAGMA table_info(shops)").all() as any[];
  const hasGuestCheckoutEnabled = shopColsGuestCheckout.some(col => col.name === 'guest_checkout_enabled');
  if (!hasGuestCheckoutEnabled) {
    console.log('Migrating database: Adding guest_checkout_enabled to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN guest_checkout_enabled INTEGER DEFAULT 1');
  }

  // Migration for Welcome Text
  const shopColsWelcome = db.prepare("PRAGMA table_info(shops)").all() as any[];
  const hasWelcomeText = shopColsWelcome.some(col => col.name === 'welcome_text');
  if (!hasWelcomeText) {
    console.log('Migrating database: Adding welcome_text to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN welcome_text TEXT');
  }

  // Migration for Custom Design Template (nur Admin kann aktivieren)
  const shopColsTemplate = db.prepare("PRAGMA table_info(shops)").all() as any[];
  if (!shopColsTemplate.some(col => col.name === 'custom_template_enabled')) {
    console.log('Migrating database: Adding custom_template_enabled to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_template_enabled INTEGER DEFAULT 0');
  }
  if (!shopColsTemplate.some(col => col.name === 'custom_template_html')) {
    console.log('Migrating database: Adding custom_template_html to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_template_html TEXT');
  }
  // Custom E-Mail-Template (Rahmen für alle Kunden-Mails) + Rechnungs-Design (JSON)
  if (!shopColsTemplate.some(col => col.name === 'custom_email_html')) {
    console.log('Migrating database: Adding custom_email_html to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_email_html TEXT');
  }
  if (!shopColsTemplate.some(col => col.name === 'custom_invoice_design')) {
    console.log('Migrating database: Adding custom_invoice_design to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_invoice_design TEXT');
  }
  // Optionale E-Mail-Teilvorlagen aus dem Design-ZIP als JSON
  // ({ progress, order_items, order_totals, message }).
  if (!shopColsTemplate.some(col => col.name === 'custom_email_partials')) {
    console.log('Migrating database: Adding custom_email_partials to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_email_partials TEXT');
  }
  // Optionale, pro Custom Design konfigurierbare Mailtexte (email-texts.json aus
  // dem Design-ZIP). Erlaubt je Mailtyp eigene Titel/Texte/Hinweise sowie Button-
  // und Bereichsbeschriftungen, ohne andere Shops zu verändern.
  if (!shopColsTemplate.some(col => col.name === 'custom_email_texts')) {
    console.log('Migrating database: Adding custom_email_texts to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_email_texts TEXT');
  }
  // Optionale Feature-Konfiguration eines Custom Designs (manifest.json aus dem ZIP,
  // z. B. { "features": { "category_featured_products": { ... } } }).
  if (!shopColsTemplate.some(col => col.name === 'custom_template_features')) {
    console.log('Migrating database: Adding custom_template_features to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN custom_template_features TEXT');
  }
  // Eigene Rechnungs-Firmendaten je Shop (JSON). Ist "enabled" gesetzt, erscheinen
  // diese Daten auf der Rechnung; sonst gelten die globalen Standard-Firmendaten.
  if (!shopColsTemplate.some(col => col.name === 'invoice_company')) {
    console.log('Migrating database: Adding invoice_company to shops table');
    db.exec('ALTER TABLE shops ADD COLUMN invoice_company TEXT');
  }

  // Migration for Customer Numbers
  try {
    const shopCustomerCols = db.prepare("PRAGMA table_info(shop_customers)").all() as any[];
    const hasCustomerNumber = shopCustomerCols.some(col => col.name === 'customer_number');
    if (!hasCustomerNumber) {
        console.log('Migrating database: Adding customer_number to shop_customers table');
        db.exec('ALTER TABLE shop_customers ADD COLUMN customer_number TEXT');
    }

    const shopColsNextCustomer = db.prepare("PRAGMA table_info(shops)").all() as any[];
    const hasNextCustomerNumber = shopColsNextCustomer.some(col => col.name === 'next_customer_number');
    if (!hasNextCustomerNumber) {
        console.log('Migrating database: Adding next_customer_number to shops table');
        db.exec('ALTER TABLE shops ADD COLUMN next_customer_number INTEGER DEFAULT 10000');
    }

    // Backfill customer numbers if missing
    const customersWithoutNumber = db.prepare('SELECT count(*) as count FROM shop_customers WHERE customer_number IS NULL').get() as { count: number };
    if (customersWithoutNumber.count > 0) {
        console.log(`Backfilling ${customersWithoutNumber.count} customers with numbers...`);
        const shops = db.prepare('SELECT id, next_customer_number FROM shops').all() as any[];
        
        const updateCustomer = db.prepare('UPDATE shop_customers SET customer_number = ? WHERE id = ?');
        const updateShop = db.prepare('UPDATE shops SET next_customer_number = ? WHERE id = ?');

        for (const shop of shops) {
            let nextNr = shop.next_customer_number || 10000;
            const customers = db.prepare('SELECT id FROM shop_customers WHERE shop_id = ? AND customer_number IS NULL ORDER BY created_at ASC').all(shop.id) as any[];
            
            if (customers.length > 0) {
                const transaction = db.transaction(() => {
                    for (const cust of customers) {
                        const nr = 'KD-' + nextNr;
                        updateCustomer.run(nr, cust.id);
                        nextNr++;
                    }
                    updateShop.run(nextNr, shop.id);
                });
                transaction();
                console.log(`Assigned numbers for shop ${shop.id}: ${customers.length} customers.`);
            }
        }
    }
  } catch (e) {
      console.error('Migration error (customer numbers):', e);
  }

  // Migration: Add is_blocked to shop_customers
  try {
      const shopCustomerCols = db.prepare("PRAGMA table_info(shop_customers)").all() as any[];
      const hasIsBlocked = shopCustomerCols.some(col => col.name === 'is_blocked');
      if (!hasIsBlocked) {
          console.log('Migrating database: Adding is_blocked to shop_customers table');
          db.exec('ALTER TABLE shop_customers ADD COLUMN is_blocked BOOLEAN DEFAULT 0');
      }
  } catch (e) {
      console.error('Migration error (is_blocked):', e);
  }

  // Migration: Fix file types for shop images
  // Previously all files were 'print'. We want shop images to be 'view'.
  // We assume all files currently assigned to shops are images.
  try {
      // Check if we have any 'view' types yet. If not, this might be the first run of this migration.
      const viewTypeExists = db.prepare("SELECT count(*) as count FROM customer_product_files WHERE type = 'view'").get() as any;
      if (viewTypeExists.count === 0) {
          console.log('Migrating database: Updating Shop Images to type="view"');
          db.exec(`
            UPDATE customer_product_files 
            SET type = 'view' 
            WHERE id IN (SELECT customer_product_file_id FROM shop_product_images)
          `);
      }
  } catch (e) {
      console.error('Migration error (view type):', e);
  }

  // Create new tables that depend on others
  db.exec(`
    CREATE TABLE IF NOT EXISTS color_codes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      hex_code TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS shop_customers (
      id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      email TEXT NOT NULL,
      password TEXT NOT NULL,
      first_name TEXT,
      last_name TEXT,
      company TEXT,
      street TEXT,
      zip TEXT,
      city TEXT,
      phone TEXT,
      data_privacy_accepted BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE,
      UNIQUE(shop_id, email)
    );

    CREATE TABLE IF NOT EXISTS global_shipping_config (
      id TEXT PRIMARY KEY,
      dhl_user TEXT,
      dhl_signature TEXT,
      dhl_ekp TEXT,
      dhl_api_key TEXT,
      dhl_sandbox BOOLEAN DEFAULT 0,
      dhl_participation TEXT DEFAULT '01',
      sender_name TEXT,
      sender_street TEXT,
      sender_house_number TEXT,
      sender_zip TEXT,
      sender_city TEXT,
      sender_country TEXT DEFAULT 'DEU',
      packaging_weight DECIMAL(10, 3) DEFAULT 0,
      shipping_tiers TEXT, -- JSON array of {min: number, max: number, price: number}
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Global Payment Config Table
    CREATE TABLE IF NOT EXISTS global_payment_config (
      id TEXT PRIMARY KEY DEFAULT 'main',
      paypal_client_id TEXT,
      paypal_client_secret TEXT,
      paypal_mode TEXT DEFAULT 'sandbox', -- 'sandbox' or 'live'
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Global Shop Content (Footer & Legal)
    CREATE TABLE IF NOT EXISTS global_shop_content (
      id TEXT PRIMARY KEY DEFAULT 'main',
      footer_logo_url TEXT,
      contact_phone TEXT,
      contact_email TEXT,
      order_notification_email TEXT,
      contact_address TEXT,
      opening_hours TEXT,
      social_instagram TEXT,
      social_tiktok TEXT,
      social_whatsapp TEXT,
      impressum_text TEXT,
      privacy_text TEXT,
      agb_text TEXT,
      revocation_text TEXT,
      shipping_info_text TEXT,
      about_us_text TEXT,
      contact_text TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Migration: Add Company Details to Global Content
  try {
      const globalContentCols = db.prepare("PRAGMA table_info(global_shop_content)").all() as any[];
      const hasCompanyName = globalContentCols.some(col => col.name === 'company_name');
      if (!hasCompanyName) {
          console.log('Migrating database: Adding company details to global_shop_content table');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN company_name TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN company_address TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN ceo_name TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN bank_name TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN bank_iban TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN bank_bic TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN tax_number TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN vat_id TEXT');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN commercial_register TEXT');
      }
  } catch (e) {
      console.error('Migration error (global content details):', e);
  }

  // Migration: Add order_notification_email to Global Content
  try {
      const globalContentCols = db.prepare("PRAGMA table_info(global_shop_content)").all() as any[];
      const hasOrderNotificationEmail = globalContentCols.some(col => col.name === 'order_notification_email');
      if (!hasOrderNotificationEmail) {
          console.log('Migrating database: Adding order_notification_email to global_shop_content table');
          db.exec('ALTER TABLE global_shop_content ADD COLUMN order_notification_email TEXT');
      }
  } catch (e) {
      console.error('Migration error (order_notification_email):', e);
  }

  // New table for Email Configuration
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_config (
      id TEXT PRIMARY KEY DEFAULT 'main',
      smtp_host TEXT,
      smtp_port INTEGER DEFAULT 587,
      smtp_user TEXT,
      smtp_pass TEXT,
      smtp_secure BOOLEAN DEFAULT 0,
      sender_name TEXT,
      sender_email TEXT,
      ignore_certs BOOLEAN DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Migration: Add ignore_certs to email_config
  try {
      const emailConfigCols = db.prepare("PRAGMA table_info(email_config)").all() as any[];
      const hasIgnoreCerts = emailConfigCols.some(col => col.name === 'ignore_certs');
      if (!hasIgnoreCerts) {
          console.log('Migrating database: Adding ignore_certs to email_config table');
          db.exec('ALTER TABLE email_config ADD COLUMN ignore_certs BOOLEAN DEFAULT 0');
      }

      const hasResendApiKey = emailConfigCols.some(col => col.name === 'resend_api_key');
      if (!hasResendApiKey) {
          console.log('Migrating database: Adding resend_api_key to email_config table');
          db.exec('ALTER TABLE email_config ADD COLUMN resend_api_key TEXT');
      }
  } catch (e) {
      console.error('Migration error (email_config):', e);
  }

  // Ensure default row for email config
  try {
      const row = db.prepare("SELECT id FROM email_config WHERE id = 'main'").get();
      if (!row) {
          db.prepare("INSERT INTO email_config (id) VALUES ('main')").run();
      }
  } catch (e) {
      console.error('Error ensuring default email config row:', e);
  }

  // Migration: Add Invoice Number Circle to Shops
  try {
      const shopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
      const hasInvoiceCircle = shopCols.some(col => col.name === 'invoice_number_circle');
      if (!hasInvoiceCircle) {
          console.log('Migrating database: Adding invoice_number_circle to shops table');
          db.exec('ALTER TABLE shops ADD COLUMN invoice_number_circle TEXT'); // e.g. "RE-{YYYY}-"
          db.exec('ALTER TABLE shops ADD COLUMN next_invoice_number INTEGER DEFAULT 1');
      }

      const hasEmailLogo = shopCols.some(col => col.name === 'email_logo_url');
      if (!hasEmailLogo) {
          console.log('Migrating database: Adding email_logo_url to shops table');
          db.exec('ALTER TABLE shops ADD COLUMN email_logo_url TEXT');
      }
  } catch (e) {
      console.error('Migration error (invoice circle/email logo):', e);
  }

  // Migration: Add Invoice details to Orders
  try {
      const orderCols = db.prepare("PRAGMA table_info(orders)").all() as any[];
      const hasInvoiceNumber = orderCols.some(col => col.name === 'invoice_number');
      if (!hasInvoiceNumber) {
          console.log('Migrating database: Adding invoice details to orders table');
          db.exec('ALTER TABLE orders ADD COLUMN invoice_number TEXT');
          db.exec('ALTER TABLE orders ADD COLUMN invoice_date DATETIME');
          db.exec('ALTER TABLE orders ADD COLUMN invoice_path TEXT'); // Path to stored PDF
      }

      try {
          db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_invoice_number_unique ON orders(invoice_number) WHERE invoice_number IS NOT NULL");
      } catch (e) {
          console.log('Could not create unique index on orders.invoice_number (duplicates may exist):', e);
      }
  } catch (e) {
      console.error('Migration error (invoice details):', e);
  }

  // Migration for Custom Domain
  try {
      const shopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
      const hasCustomDomain = shopCols.some(col => col.name === 'custom_domain');
      if (!hasCustomDomain) {
        console.log('Migrating database: Adding custom_domain to shops table');
        db.exec('ALTER TABLE shops ADD COLUMN custom_domain TEXT');
        try {
            db.exec('CREATE UNIQUE INDEX idx_shops_custom_domain ON shops(custom_domain)');
        } catch (e) {
            console.log('Index might already exist or error creating index:', e);
        }
      }
  } catch (e) {
      console.error('Migration error (custom_domain):', e);
  }

  // Migration: Add notification email to Shops
  try {
      const shopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
      const hasNotificationEmail = shopCols.some(col => col.name === 'notification_email');
      if (!hasNotificationEmail) {
          console.log('Migrating database: Adding notification_email to shops table');
          db.exec('ALTER TABLE shops ADD COLUMN notification_email TEXT');
      }
  } catch (e) {
      console.error('Migration error (notification_email):', e);
  }

  // Migration: Add tracking columns to order_items
  try {
      const orderItemCols = db.prepare("PRAGMA table_info(order_items)").all() as any[];
      const hasOrderedBy = orderItemCols.some(col => col.name === 'ordered_by');
      if (!hasOrderedBy) {
          console.log('Migrating database: Adding tracking columns to order_items table');
          db.exec('ALTER TABLE order_items ADD COLUMN ordered_by TEXT');
          db.exec('ALTER TABLE order_items ADD COLUMN ordered_at DATETIME');
          db.exec('ALTER TABLE order_items ADD COLUMN received_by TEXT');
          db.exec('ALTER TABLE order_items ADD COLUMN received_at DATETIME');
      }

      const hasCancelledQuantity = orderItemCols.some(col => col.name === 'cancelled_quantity');
      if (!hasCancelledQuantity) {
          console.log('Migrating database: Adding cancellation columns to order_items table');
          db.exec('ALTER TABLE order_items ADD COLUMN cancelled_quantity INTEGER DEFAULT 0');
          db.exec('ALTER TABLE order_items ADD COLUMN cancelled_by TEXT');
          db.exec('ALTER TABLE order_items ADD COLUMN cancelled_at DATETIME');
      }

      // Verknüpfung der Bestellposition mit dem Shop-Produkt/Assignment. Nötig, um
      // bestandswirksame Verkäufe/Reservierungen zentral aus den Bestellungen ableiten
      // zu können (statt den Restbestand fortlaufend zu dekrementieren).
      const hasStockAssignmentLink = orderItemCols.some(col => col.name === 'shop_product_assignment_id');
      if (!hasStockAssignmentLink) {
          console.log('Migrating database: Adding shop_product_assignment_id/product_id to order_items table');
          db.exec('ALTER TABLE order_items ADD COLUMN shop_product_assignment_id TEXT');
          db.exec('ALTER TABLE order_items ADD COLUMN product_id TEXT');
      }
  } catch (e) {
      console.error('Migration error (order_items tracking):', e);
  }

  try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_order_items_assignment ON order_items(shop_product_assignment_id)');
  } catch (e) {
      console.error('Migration error (order_items assignment index):', e);
  }

  // Einmalige Datenmigration: Bestehende Bestellpositionen aus der Zeit VOR der
  // zentralen Bestandsberechnung mit ihrer Shop-Produktzuordnung verknüpfen, damit
  // bereits erfolgte Verkäufe/Reservierungen korrekt gezählt werden.
  // Es werden ausschließlich eindeutige Treffer gesetzt (keine Ratezuordnung) und
  // nur Bestellpositionen echter Shop-Bestellungen betrachtet. Idempotent: sobald
  // verknüpft, werden die Zeilen beim nächsten Start nicht mehr berücksichtigt.
  try {
      const linkedCount = backfillOrderItemStockLinks();
      if (linkedCount > 0) {
          console.log(`Migrating database: Linked ${linkedCount} existing order item(s) to shop products for central stock calculation`);
      }
  } catch (e) {
      console.error('Migration error (order_items stock backfill):', e);
  }

  // Einmalige Umrechnung bestehender "Restbestände" in "Gesamtbestände". Muss NACH
  // dem Backfill laufen, damit historische Bestellungen bereits zugeordnet sind.
  try {
      const { migrated, details } = migrateStockQuantityToTotals();
      if (migrated > 0) {
          console.log(`Migrating database: Converted ${migrated} legacy remaining stock(s) to total stock`);
          for (const d of details) {
              console.log(`  - assignment ${d.assignment_id}: ${d.from} + ${d.consumed} = ${d.to}`);
          }
      } else {
          console.log('Migration: stock_quantity total-semantics already applied or nothing to migrate.');
      }
  } catch (e) {
      console.error('Migration error (stock_quantity totals):', e);
  }

  try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS order_cancellations (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL,
          cancellation_number TEXT NOT NULL,
          cancellation_date DATETIME DEFAULT CURRENT_TIMESTAMP,
          cancellation_path TEXT,
          items_json TEXT NOT NULL,
          created_by TEXT,
          total_amount DECIMAL(10, 2) DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_order_cancellations_number_unique ON order_cancellations(cancellation_number)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_order_cancellations_order_id ON order_cancellations(order_id)");
  } catch (e) {
      console.error('Migration error (order_cancellations):', e);
  }

  // Migration: Invoice Corrections (Rechnungskorrekturen)
  try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS order_invoice_corrections (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL,
          correction_number TEXT NOT NULL,
          original_invoice_number TEXT,
          original_invoice_date DATETIME,
          new_invoice_number TEXT,
          new_invoice_date DATETIME,
          new_invoice_path TEXT,
          old_customer_name TEXT,
          new_customer_name TEXT,
          old_customer_address TEXT,
          new_customer_address TEXT,
          new_items_json TEXT,
          created_by TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_order_invoice_corrections_number_unique ON order_invoice_corrections(correction_number)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_order_invoice_corrections_order_id ON order_invoice_corrections(order_id)");
      // Retro-Fill: Spalten old/new_customer_name + new_items_json nachträglich für bestehende Installationen
      try {
        const corrCols = db.prepare("PRAGMA table_info(order_invoice_corrections)").all() as any[];
        const hasOld = corrCols.some(c => c.name === 'old_customer_name');
        const hasNew = corrCols.some(c => c.name === 'new_customer_name');
        const hasNewItems = corrCols.some(c => c.name === 'new_items_json');
        if (!hasOld) db.exec("ALTER TABLE order_invoice_corrections ADD COLUMN old_customer_name TEXT");
        if (!hasNew) db.exec("ALTER TABLE order_invoice_corrections ADD COLUMN new_customer_name TEXT");
        if (!hasNewItems) db.exec("ALTER TABLE order_invoice_corrections ADD COLUMN new_items_json TEXT");
      } catch {}
  } catch (e) {
      console.error('Migration error (order_invoice_corrections):', e);
  }

  // Migration: Add price_per_value to product_variables
  try {
      const variableCols = db.prepare("PRAGMA table_info(product_variables)").all() as any[];
      const hasPricePerValue = variableCols.some(col => col.name === 'price_per_value');
      if (!hasPricePerValue) {
          console.log('Migrating database: Adding price_per_value to product_variables table');
          db.exec('ALTER TABLE product_variables ADD COLUMN price_per_value BOOLEAN DEFAULT 0');
          db.exec('ALTER TABLE product_variables ADD COLUMN variable_prices TEXT'); // JSON object { "Value": Price }
      }
  } catch (e) {
      console.error('Migration error (product_variables prices):', e);
  }

  // Migration: Add variable_colors to product_variables
  try {
      const variableCols = db.prepare("PRAGMA table_info(product_variables)").all() as any[];
      const hasVariableColors = variableCols.some(col => col.name === 'variable_colors');
      if (!hasVariableColors) {
          console.log('Migrating database: Adding variable_colors to product_variables table');
          db.exec('ALTER TABLE product_variables ADD COLUMN variable_colors TEXT'); // JSON object { "Value": "#RRGGBB" }
      }
  } catch (e) {
      console.error('Migration error (product_variables colors):', e);
  }

  // Customer Photos (Produktfotos Galerie mit Notizen)
  try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS customer_photos (
          id TEXT PRIMARY KEY,
          customer_id TEXT NOT NULL,
          file_url TEXT NOT NULL,
          file_name TEXT,
          thumbnail_url TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE
        )
      `);
      db.exec("CREATE INDEX IF NOT EXISTS idx_customer_photos_customer_id ON customer_photos(customer_id)");
  } catch (e) {
      console.error('Migration error (customer_photos):', e);
  }

  // Ensure default row for global content
  try {
      const row = db.prepare("SELECT id FROM global_shop_content WHERE id = 'main'").get();
      if (!row) {
          db.prepare("INSERT INTO global_shop_content (id) VALUES ('main')").run();
      }
  } catch (e) {
      console.error('Error ensuring default global content row:', e);
  }

  // 🔴 KRITISCHE RETRO-MIGRATION: Shop-Produkte reparieren!
  // Für alle shop_product_assignments mit category_id, ABER OHNE Eintrag in shop_product_assignment_categories,
  // wird jetzt automatisch der Eintrag nachträglich erzeugt! Behebt alle importierten/duplizierten Produkte (wie Damenshirt BCTW04T-OSHFFM)
  try {
    console.log('Migration: Checking for shop_product_assignments with missing category mappings in junction table...');
    const brokenAssignments = db.prepare(`
      SELECT spa.id, spa.category_id
      FROM shop_product_assignments spa
      WHERE spa.category_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM shop_product_assignment_categories spac
        WHERE spac.shop_product_assignment_id = spa.id
      )
    `).all() as { id: string; category_id: string }[];

    if (brokenAssignments.length > 0) {
      console.log(`Migration: Found ${brokenAssignments.length} broken assignments with missing category mappings! Fixing...`);
      const insertFix = db.prepare(
        'INSERT INTO shop_product_assignment_categories (id, shop_product_assignment_id, category_id) VALUES (?, ?, ?)'
      );
      const tx = db.transaction(() => {
        for (const row of brokenAssignments) {
          insertFix.run(crypto.randomUUID(), row.id, row.category_id);
        }
      });
      tx();
      console.log(`Migration: Successfully fixed ${brokenAssignments.length} assignments!`);
    } else {
      console.log('Migration: All shop product category mappings are consistent.');
    }
  } catch (e) {
    console.error('Migration error (shop product category consistency check:', e);
  }

  // 🛒 Shop-Betreiber Tabelle: Zuordnung von Usern (Rolle 'shop_operator') zu Shops + Rechte
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS shop_operators (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        shop_id TEXT NOT NULL,
        permissions_json TEXT DEFAULT '{}',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, shop_id),
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_shop_operators_user ON shop_operators(user_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_shop_operators_shop ON shop_operators(shop_id)');
  } catch (e) {
    console.error('Migration error (shop_operators):', e);
  }

  // 🎟️ Gutschein-Codes: Freigabe pro Shop + Codes
  try {
    const voucherShopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
    if (!voucherShopCols.some(col => col.name === 'vouchers_enabled')) {
      console.log('Migrating database: Adding vouchers_enabled to shops table');
      db.exec('ALTER TABLE shops ADD COLUMN vouchers_enabled INTEGER DEFAULT 0');
    }
  } catch (e) {
    console.error('Migration error (vouchers_enabled):', e);
  }

  try {
    const voucherOrderCols = db.prepare("PRAGMA table_info(orders)").all() as any[];
    if (!voucherOrderCols.some(col => col.name === 'voucher_code')) {
      console.log('Migrating database: Adding voucher_code to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN voucher_code TEXT');
    }
    if (!voucherOrderCols.some(col => col.name === 'discount_amount')) {
      console.log('Migrating database: Adding discount_amount to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN discount_amount DECIMAL(10, 2) DEFAULT 0');
    }
  } catch (e) {
    console.error('Migration error (orders voucher columns):', e);
  }

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS shop_vouchers (
        id TEXT PRIMARY KEY,
        shop_id TEXT NOT NULL,
        code TEXT NOT NULL,
        discount_type TEXT NOT NULL DEFAULT 'percent',
        discount_value DECIMAL(10, 2) NOT NULL DEFAULT 0,
        active INTEGER DEFAULT 1,
        valid_until TEXT,
        min_order_value DECIMAL(10, 2),
        once_per_customer INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
    `);
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_vouchers_code ON shop_vouchers(shop_id, code)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_shop_vouchers_shop ON shop_vouchers(shop_id)');
  } catch (e) {
    console.error('Migration error (shop_vouchers):', e);
  }

  // 🚚 Eigene Versandkosten pro Shop + "Versandkostenfrei ab X €"
  try {
    const shippingShopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
    if (!shippingShopCols.some(col => col.name === 'custom_shipping_enabled')) {
      console.log('Migrating database: Adding custom_shipping_enabled to shops table');
      db.exec('ALTER TABLE shops ADD COLUMN custom_shipping_enabled INTEGER DEFAULT 0');
    }
    if (!shippingShopCols.some(col => col.name === 'free_shipping_threshold')) {
      console.log('Migrating database: Adding free_shipping_threshold to shops table');
      db.exec('ALTER TABLE shops ADD COLUMN free_shipping_threshold DECIMAL(10, 2)');
    }
  } catch (e) {
    console.error('Migration error (shop shipping settings):', e);
  }

  // 📄 Shop-spezifische Rechtstexte (überschreiben die globalen Standardtexte, wenn gefüllt)
  try {
    const legalShopCols = db.prepare("PRAGMA table_info(shops)").all() as any[];
    const legalFields = [
      'about_us_text',
      'impressum_text',
      'privacy_text',
      'agb_text',
      'revocation_text',
      'shipping_info_text',
      'contact_text'
    ];
    legalFields.forEach(field => {
      if (!legalShopCols.some(col => col.name === field)) {
        console.log(`Migrating database: Adding ${field} to shops table`);
        db.exec(`ALTER TABLE shops ADD COLUMN ${field} TEXT`);
      }
    });
  } catch (e) {
    console.error('Migration error (shop legal texts):', e);
  }

  // ✅ AGB-Zustimmung bei Shop-Bestellungen: Zeitpunkt + verwendete AGB-Version
  try {
    const agbOrderCols = db.prepare("PRAGMA table_info(orders)").all() as any[];
    if (!agbOrderCols.some(col => col.name === 'agb_accepted_at')) {
      console.log('Migrating database: Adding agb_accepted_at to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN agb_accepted_at DATETIME');
    }
    if (!agbOrderCols.some(col => col.name === 'agb_version')) {
      console.log('Migrating database: Adding agb_version to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN agb_version TEXT');
    }
  } catch (e) {
    console.error('Migration error (orders AGB columns):', e);
  }

  // 🖼️ Variantenbild je Bestellposition (für Rechnung, Mails und email.html-Platzhalter)
  try {
    const orderItemCols = db.prepare("PRAGMA table_info(order_items)").all() as any[];
    if (!orderItemCols.some(col => col.name === 'image')) {
      console.log('Migrating database: Adding image to order_items table');
      db.exec('ALTER TABLE order_items ADD COLUMN image TEXT');
    }
  } catch (e) {
    console.error('Migration error (order_items image):', e);
  }

  // 💰 Rabatt (%) je Bestellposition (Auftragsbestätigung)
  try {
    const orderItemColsDiscount = db.prepare("PRAGMA table_info(order_items)").all() as any[];
    if (!orderItemColsDiscount.some(col => col.name === 'discount_percent')) {
      console.log('Migrating database: Adding discount_percent to order_items table');
      db.exec('ALTER TABLE order_items ADD COLUMN discount_percent DECIMAL(5, 2) DEFAULT 0');
    }
  } catch (e) {
    console.error('Migration error (order_items discount_percent):', e);
  }

  // 🖨️ Druckpreise je Auftrag (JSON-Liste: Beschreibung, Anzahl, Einzelpreis)
  try {
    const orderColsPrintCosts = db.prepare("PRAGMA table_info(orders)").all() as any[];
    if (!orderColsPrintCosts.some(col => col.name === 'print_costs')) {
      console.log('Migrating database: Adding print_costs to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN print_costs TEXT');
    }
  } catch (e) {
    console.error('Migration error (orders print_costs):', e);
  }

  // ✅ AGB-Bestätigung bei der Freigabe (Zeitstempel der Zustimmung)
  try {
    const orderColsAgb = db.prepare("PRAGMA table_info(orders)").all() as any[];
    if (!orderColsAgb.some(col => col.name === 'agb_accepted_at')) {
      console.log('Migrating database: Adding agb_accepted_at to orders table');
      db.exec('ALTER TABLE orders ADD COLUMN agb_accepted_at TEXT');
    }
  } catch (e) {
    console.error('Migration error (orders agb_accepted_at):', e);
  }

  // 📁 Ordner-Struktur für Druckdaten (Kundendetail, Archiv, Auftragsansicht)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS customer_file_folders (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        name TEXT NOT NULL,
        parent_id TEXT,                       -- für verschachtelte Ordner
        sort_order INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS customer_file_assignments (
        customer_id TEXT NOT NULL,
        file_url TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (customer_id, file_url, folder_id)
      );

      CREATE INDEX IF NOT EXISTS idx_cff_customer ON customer_file_folders(customer_id);
      CREATE INDEX IF NOT EXISTS idx_cfa_customer ON customer_file_assignments(customer_id);
      CREATE INDEX IF NOT EXISTS idx_cfa_folder ON customer_file_assignments(folder_id);
    `);
  } catch (e) {
    console.error('Migration error (customer file folders):', e);
  }
} catch (error) {
  console.error('Migration error:', error);
}

/**
 * Verknüpft bestehende Bestellpositionen (ohne `shop_product_assignment_id`) mit
 * ihrer Shop-Produktzuordnung, damit bereits erfolgte Verkäufe zentral gezählt
 * werden können. Nur eindeutige Treffer werden gesetzt (keine Ratezuordnung).
 * Idempotent: bereits verknüpfte Zeilen werden übersprungen.
 * @returns Anzahl neu verknüpfter Positionen
 */
export function backfillOrderItemStockLinks(): number {
  const unlinked = db.prepare(`
    SELECT oi.id AS item_id, oi.item_number, oi.item_name, o.shop_id AS shop_id
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE oi.shop_product_assignment_id IS NULL
      AND o.shop_id IS NOT NULL
      AND (oi.item_number IS NOT NULL OR oi.item_name IS NOT NULL)
  `).all() as any[];

  if (unlinked.length === 0) return 0;

  const findByNumber = db.prepare(`
    SELECT spa.id AS assignment_id, spa.product_id AS product_id
    FROM shop_product_assignments spa
    JOIN customer_products cp ON cp.id = spa.product_id
    WHERE spa.shop_id = ? AND cp.product_number = ?
  `);
  const findByName = db.prepare(`
    SELECT spa.id AS assignment_id, spa.product_id AS product_id
    FROM shop_product_assignments spa
    JOIN customer_products cp ON cp.id = spa.product_id
    WHERE spa.shop_id = ? AND LOWER(cp.name) = LOWER(?)
  `);
  const link = db.prepare('UPDATE order_items SET shop_product_assignment_id = ?, product_id = ? WHERE id = ?');

  const run = db.transaction(() => {
    let linked = 0;
    for (const row of unlinked) {
      let matches: any[] = [];
      if (row.item_number) {
        matches = findByNumber.all(row.shop_id, row.item_number) as any[];
      }
      if (matches.length !== 1 && row.item_name) {
        const byName = findByName.all(row.shop_id, row.item_name) as any[];
        if (byName.length === 1) matches = byName;
      }
      if (matches.length === 1) {
        link.run(matches[0].assignment_id, matches[0].product_id, row.item_id);
        linked++;
      }
    }
    return linked;
  });

  return run();
}

/**
 * Einmalige Migration: bisherige "Restbestände" → "Gesamtbestände".
 *
 * Bisher wurde `stock_quantity` bei jeder Bestellung fortlaufend heruntergezählt
 * (Restbestand). Im neuen Modell ist `stock_quantity` der Gesamtbestand, und der
 * verfügbare Bestand wird bei jeder Anfrage aus den Bestellungen abgeleitet
 * (siehe api/services/stock.ts). Damit historische Verkäufe nicht doppelt
 * abgezogen werden, wird der bisher bereits bestandswirksame Verbrauch einmalig
 * wieder aufgeschlagen:
 *
 *   Gesamtbestand = bisheriger Wert + bestandswirksamer Verbrauch
 *
 * Bestandswirksamer Verbrauch = Summe aller Positionen bezahlter/offener
 * Bestellungen des jeweiligen Shops (ohne Storno / fehlgeschlagene Zahlung) –
 * exakt dieselbe Abgrenzung wie in api/services/stock.ts. Läuft genau einmal
 * (Flag in der `settings`-Tabelle), damit ein Neustart den Wert nicht erneut
 * erhöht.
 *
 * Ausgenommen: das LF-Gamer Test-Trikot (siehe STOCK_TOTAL_MIGRATION_EXCLUDED_ASSIGNMENTS),
 * dessen Wert bewusst bereits als Gesamtbestand gepflegt wurde.
 *
 * @returns Anzahl umgerechneter Assignments inkl. Details für das Log.
 */
export function migrateStockQuantityToTotals(): { migrated: number; details: Array<{ assignment_id: string; from: number; consumed: number; to: number }> } {
  const FLAG_KEY = 'stock_quantity_total_semantics_migrated_v1';

  // Assignments, die NICHT umgerechnet werden. Das LF-Gamer Test-Trikot wurde
  // bewusst bereits mit einem Gesamtbestand (2) gepflegt, damit es nicht
  // fälschlich auf 3 erhöht wird.
  const EXCLUDED_ASSIGNMENTS: string[] = [
    'c337d1be-9d34-4a74-b40d-d67b6f319f9b', // LF-Gamer "Test - Trikot" (third-31)
  ];

  const already = db.prepare('SELECT value FROM settings WHERE key = ?').get(FLAG_KEY) as any;
  if (already) return { migrated: 0, details: [] };

  const rows = db.prepare(`
    SELECT
      spa.id AS assignment_id,
      spa.stock_quantity AS stock_quantity,
      COALESCE((
        SELECT SUM(MAX(0, oi.quantity - COALESCE(oi.cancelled_quantity, 0)))
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.shop_product_assignment_id = spa.id
          AND o.shop_id = spa.shop_id
          AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled','canceled')
          AND LOWER(COALESCE(o.payment_status, '')) NOT IN ('failed','cancelled','canceled','aborted','expired')
      ), 0) AS consumed
    FROM shop_product_assignments spa
    WHERE spa.stock_enabled = 1
  `).all() as any[];

  const update = db.prepare('UPDATE shop_product_assignments SET stock_quantity = ? WHERE id = ?');
  const details: Array<{ assignment_id: string; from: number; consumed: number; to: number }> = [];

  const run = db.transaction(() => {
    for (const row of rows) {
      const assignmentId = String(row.assignment_id);
      if (EXCLUDED_ASSIGNMENTS.includes(assignmentId)) continue;
      const consumed = Number(row.consumed) || 0;
      if (consumed <= 0) continue;
      const from = Number(row.stock_quantity) || 0;
      const to = from + consumed;
      update.run(to, assignmentId);
      details.push({ assignment_id: assignmentId, from, consumed, to });
    }
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(FLAG_KEY, new Date().toISOString());
  });
  run();

  return { migrated: details.length, details };
}

// --- Performance: Indizes für häufige Sortier-/Filter-Abfragen ---
// Erst NACH allen Migrationen, damit alle Spalten garantiert existieren. Idempotent.
try {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_files_order_id ON files(order_id);
    CREATE INDEX IF NOT EXISTS idx_files_customer_id ON files(customer_id);
    CREATE INDEX IF NOT EXISTS idx_files_print_status ON files(print_status);
    CREATE INDEX IF NOT EXISTS idx_customers_created_at ON customers(created_at DESC);
  `);
} catch (e: any) {
  console.warn('Index-Erstellung teilweise fehlgeschlagen:', e?.message);
}

export default db;
export { DATA_DIR };
