
import { Router } from 'express';
import db, { DATA_DIR } from '../db.js';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import path from 'path';
import fs from 'fs-extra';
import { generateInvoice } from '../services/invoice.js';
import { generateCancellationInvoice } from '../services/cancellation_invoice.js';
import { sendOrderConfirmation, sendShopOrderNotification, sendPickupConfirmation, sendVorkassePaymentReminder, sendOrderProductionStarted, sendPaymentConfirmation, sendOrderCompleted, sendOrderCancelled, sendOrderRefunded } from '../services/email.js';
import { validateVoucherForShop } from '../services/vouchers.js';
import { withResolvedItemImages } from '../services/orderImages.js';
import { buildOrderSuccessPayload } from '../services/orderSuccess.js';
import { canAccessAssignmentCategories, categoryAccessFromRequest } from '../services/shopCategoryAccess.js';
import { checkAssignmentAvailability, getAssignmentStock, decorateWithStock, clampQty, reserveStockForToken, releaseStockForToken, getReservationExpiry } from '../services/stock.js';
import { pickPickupOption } from '../services/pickup.js';

const router = Router();

// Bankverbindung für Vorkasse (Priorität: Shop > Global) – analog zum Vorkasse-Mailing.
const resolveBankDetails = (shopId: string | null): { bank_name: string; bank_iban: string; bank_bic: string } => {
    const globalContent = db.prepare("SELECT bank_name, bank_iban, bank_bic FROM global_shop_content WHERE id = 'main'").get() as any;
    const bank = {
        bank_name: globalContent?.bank_name || '',
        bank_iban: globalContent?.bank_iban || '',
        bank_bic: globalContent?.bank_bic || '',
    };
    if (shopId) {
        try {
            const shopBank = db.prepare('SELECT bank_name, bank_iban, bank_bic FROM shop_shipping_config WHERE shop_id = ?').get(shopId) as any;
            if (shopBank?.bank_name) bank.bank_name = shopBank.bank_name;
            if (shopBank?.bank_iban) bank.bank_iban = shopBank.bank_iban;
            if (shopBank?.bank_bic) bank.bank_bic = shopBank.bank_bic;
        } catch {
            // Spalten existieren evtl. nicht (altes Schema) -> globale Bankdaten bleiben erhalten.
        }
    }
    return bank;
};

// Anzeigename der gewählten Abhol-/Übergabeoption (für die Bestellabschlussseite).
const resolvePickupLabel = (order: any): string => {
    try {
        const shopCfg = order?.shop_id
            ? db.prepare('SELECT pickup_options, pickup_enabled, pickup_fee, pickup_email_template FROM shop_shipping_config WHERE shop_id = ?').get(order.shop_id)
            : null;
        const globalCfg = db.prepare("SELECT pickup_options, pickup_enabled, pickup_fee, pickup_email_template FROM global_shipping_config WHERE id = 'main'").get();
        const option = pickPickupOption(shopCfg, globalCfg, order?.pickup_option_id);
        return option?.label?.trim() || '';
    } catch {
        return '';
    }
};

// Erzeugt einen kryptografisch zufälligen, nicht erratbaren Zugriffsschlüssel
// für die Bestellabschlussseite (URL-sicher, ausreichend lang).
const createSuccessToken = (): string => crypto.randomBytes(32).toString('base64url');

// Öffentliche Bestellabschlussseite: Der Zugriff erfolgt ausschließlich über das
// zufällige, nicht erratbare Zugriffstoken der jeweiligen Bestellung. Dadurch ist
// eine Bestellung weder über fremde IDs noch über andere Mandanten erreichbar.
router.get('/order-success/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '').trim();
    if (token.length < 20) {
      return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });
    }

    const order = db.prepare('SELECT * FROM orders WHERE success_token = ?').get(token) as any;
    if (!order) {
      return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });
    }

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id) as any[];
    const resolvedItems = withResolvedItemImages(items, order.shop_id);
    const payload = buildOrderSuccessPayload(order, resolvedItems, {
      bank: resolveBankDetails(order.shop_id || null),
      // Nur wenn die Bestellbestätigung nachweislich versendet wurde.
      emailSent: !!order.confirmation_email_sent_at,
      pickupLabel: resolvePickupLabel(order),
    });

    // Personenbezogene Bestelldaten dürfen nicht zwischengespeichert werden.
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: payload });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});


// Helper to clean names (remove trailing '0' bug)
const cleanName = (name: string | null | undefined) => {
    if (!name) return '';
    let cleaned = name.trim();
    if (cleaned.endsWith('0')) {
        cleaned = cleaned.slice(0, -1);
    }
    return cleaned;
};

// Helper to resolve shopId from either ID or Slug
const resolveShopId = (idOrSlug: string): string | null => {
    // Try finding by ID first
    let shop = db.prepare('SELECT id FROM shops WHERE id = ?').get(idOrSlug) as { id: string } | undefined;
    if (shop) return shop.id;

    // Try finding by Slug
    shop = db.prepare('SELECT id FROM shops WHERE domain_slug = ?').get(idOrSlug) as { id: string } | undefined;
    if (shop) return shop.id;

    return null;
};

// Register a new customer for a shop
router.post('/:shopId/register', async (req, res) => {
  try {
    const { shopId: rawShopId } = req.params;
    const shopId = resolveShopId(rawShopId);
    
    console.log(`[Register] Resolving ShopID: ${rawShopId} -> ${shopId}`);

    if (!shopId) {
        console.error(`[Register] Shop not found for: ${rawShopId}`);
        return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    }

    const { 
      email: rawEmail, password, first_name, last_name, 
      company, street, zip, city, phone, 
      data_privacy_accepted 
    } = req.body;

    const email = rawEmail?.toLowerCase().trim();

    if (!email || !password || !data_privacy_accepted) {
      return res.status(400).json({ success: false, error: 'E-Mail, Passwort und Datenschutz-Zustimmung sind erforderlich.' });
    }

    // Check if customer already exists for this shop
    const existing = db.prepare('SELECT id, customer_number FROM shop_customers WHERE shop_id = ? AND email = ?').get(shopId, email) as any;
    if (existing) {
      return res.status(400).json({ success: false, error: 'Ein Konto mit dieser E-Mail existiert bereits in diesem Shop.' });
    }

    const id = crypto.randomUUID();
    const hashedPassword = bcrypt.hashSync(password, 10);

    // Generate Customer Number
    let nextNr = 10000;
    const shop = db.prepare('SELECT next_customer_number FROM shops WHERE id = ?').get(shopId) as { next_customer_number?: number };
    if (shop && shop.next_customer_number) {
        nextNr = shop.next_customer_number;
    }
    const customerNumber = `KD-${nextNr}`;

    // Fix: Ensure last_name does not have a trailing '0' appended by accident if frontend sends it?
    // User reported "Pat Sch0" or "Patrick Scheiber0".
    // This implies something is appending '0' to the name.
    // Check if data_privacy_accepted logic was somehow concatenating '0' string instead of int?
    // In previous versions: data_privacy_accepted ? 1 : 0.
    // Wait, in line 76: last_name is passed directly.
    // Let's check where the user input comes from.
    // If user input is clean, maybe the DB insert is weird?
    // Or maybe the display logic?
    // Let's sanitize input just in case.
    const cleanLastName = cleanName(last_name);
    const cleanFirstName = cleanName(first_name);

    // Transaction for atomic update
    const transaction = db.transaction(() => {
        db.prepare(`
          INSERT INTO shop_customers (
            id, shop_id, email, password, first_name, last_name, 
            company, street, zip, city, phone, data_privacy_accepted, customer_number
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, shopId, email, hashedPassword, cleanFirstName, cleanLastName, 
          company, street, zip, city, phone, data_privacy_accepted ? 1 : 0, customerNumber
        );
        
        // Increment shop next number
        db.prepare('UPDATE shops SET next_customer_number = ? WHERE id = ?').run(nextNr + 1, shopId);
    });

    transaction();

    console.log(`[Register] Creating customer: ${email} (${customerNumber}) for shop: ${shopId}`);

    const customer = db.prepare('SELECT id, shop_id, email, first_name, last_name, company, street, zip, city, phone, customer_number FROM shop_customers WHERE id = ?').get(id);
    res.json({ success: true, data: customer });
  } catch (error: any) {
    console.error(`[Register] Error: ${error.message}`);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Login for a shop customer
router.post('/:shopId/login', async (req, res) => {
  try {
    const { shopId: rawShopId } = req.params;
    const shopId = resolveShopId(rawShopId);

    console.log(`[Login] Resolving ShopID: ${rawShopId} -> ${shopId}`);

    if (!shopId) {
        console.error(`[Login] Shop not found for: ${rawShopId}`);
        return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    }

    const { email: rawEmail, password } = req.body;
    const email = rawEmail?.toLowerCase().trim();

    console.log(`[Login] Attempt for email: ${email} in shop: ${shopId}`);

    const customer = db.prepare('SELECT * FROM shop_customers WHERE shop_id = ? AND email = ?').get(shopId, email) as any;
    
    if (!customer) {
      console.warn(`[Login] Customer not found: ${email}`);
      return res.status(401).json({ success: false, error: 'Ungültige E-Mail oder Passwort.' });
    }

    if (customer.is_blocked) {
      console.warn(`[Login] Blocked customer attempted login: ${email}`);
      return res.status(403).json({ success: false, error: 'Ihr Konto wurde gesperrt. Bitte kontaktieren Sie den Shop-Betreiber.' });
    }

    const match = bcrypt.compareSync(password, customer.password);
    if (!match) {
      console.warn(`[Login] Password mismatch: ${email}`);
      // Debug: Check if maybe plain text (legacy)
      if (password === customer.password) {
          console.warn('[Login] Plain text password match (LEGACY). Migrating to hash...');
          const newHash = bcrypt.hashSync(password, 10);
          db.prepare('UPDATE shop_customers SET password = ? WHERE id = ?').run(newHash, customer.id);
          // Allow login this time
      } else {
          return res.status(401).json({ success: false, error: 'Ungültige E-Mail oder Passwort.' });
      }
    }

    console.log(`[Login] Success: ${email}`);
    const { password: _, ...customerInfo } = customer;
    res.json({ success: true, data: customerInfo });
  } catch (error: any) {
    console.error(`[Login] Error: ${error.message}`);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Get all customers for a specific shop
router.get('/:shopId/admin/list', (req, res) => {
  try {
    const { shopId: rawShopId } = req.params;
    const shopId = resolveShopId(rawShopId);

    if (!shopId) {
        return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    }

    const customers = db.prepare('SELECT id, email, first_name, last_name, company, street, zip, city, phone, created_at, customer_number, is_blocked FROM shop_customers WHERE shop_id = ? ORDER BY created_at DESC').all(shopId) as any[];
    
    // Clean data before sending
    const cleanedCustomers = customers.map(c => ({
        ...c,
        first_name: cleanName(c.first_name),
        last_name: cleanName(c.last_name)
    }));

    res.json({ success: true, data: cleanedCustomers });
  } catch (error: any) {
    const msg = String(error?.message || '');
    if (msg.startsWith('OUT_OF_STOCK:')) {
        const name = msg.replace('OUT_OF_STOCK:', '').trim();
        return res.status(409).json({ success: false, error: `Aktuell ausverkauft: ${name || 'Artikel'}` });
    }
    res.status(500).json({ success: false, error: msg });
  }
});

// Admin: Toggle block status for a customer
router.put('/:shopId/admin/customers/:customerId/block', (req, res) => {
  try {
    const { customerId } = req.params;
    const { is_blocked } = req.body;

    if (typeof is_blocked !== 'boolean') {
        return res.status(400).json({ success: false, error: 'is_blocked muss ein Boolean sein.' });
    }

    db.prepare('UPDATE shop_customers SET is_blocked = ? WHERE id = ?').run(is_blocked ? 1 : 0, customerId);
    
    // Also invalidate any active sessions if possible (not implemented here as JWT/Session is stateless or handled elsewhere)
    // But login check will prevent new logins.

    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Update shop customer profile
router.put('/:shopId/profile/:customerId', async (req, res) => {
  try {
    const { shopId: rawShopId, customerId } = req.params;
    const shopId = resolveShopId(rawShopId);

    if (!shopId) {
        return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    }

    // Check if customer exists
    const existing = db.prepare('SELECT id FROM shop_customers WHERE id = ?').get(customerId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Kunde nicht gefunden.' });
    }

    const { 
      email, first_name, last_name, 
      company, street, zip, city, phone,
      password 
    } = req.body;

    const cleanFirstName = cleanName(first_name);
    const cleanLastName = cleanName(last_name);

    // Update basic info
    let query = `
      UPDATE shop_customers 
      SET email = ?, first_name = ?, last_name = ?, company = ?, 
          street = ?, zip = ?, city = ?, phone = ?
    `;
    const params = [email, cleanFirstName, cleanLastName, company, street, zip, city, phone];

    // Update password if provided
    if (password && password.trim() !== '') {
      const hashedPassword = bcrypt.hashSync(password, 10);
      query += `, password = ?`;
      params.push(hashedPassword);
    }

    query += ` WHERE id = ?`;
    params.push(customerId);

    db.prepare(query).run(...params);

    const updated = db.prepare('SELECT id, shop_id, email, first_name, last_name, company, street, zip, city, phone, customer_number FROM shop_customers WHERE id = ?').get(customerId);
    res.json({ success: true, data: updated });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get orders for a shop customer
router.get('/:shopId/orders/:customerId', async (req, res) => {
  try {
    const { customerId } = req.params;
    const orders = db.prepare('SELECT * FROM orders WHERE shop_customer_id = ? ORDER BY created_at DESC').all(customerId);
    res.json({ success: true, data: orders });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get order details for a shop customer
router.get('/:shopId/orders/:customerId/:orderId', async (req, res) => {
  try {
    const { orderId, customerId } = req.params;
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_customer_id = ?').get(orderId, customerId) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[];
    res.json({ success: true, data: { ...order, items: withResolvedItemImages(items, order.shop_id) } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Get order details (works for guest + registered)
router.get('/:shopId/admin/orders/:orderId', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').get(orderId, shopId);
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[];
    const cancellations = db.prepare('SELECT * FROM order_cancellations WHERE order_id = ? ORDER BY created_at DESC').all(orderId);
    const parsedCancellations = cancellations.map((row: any) => ({
      ...row,
      items: (() => {
        try { return JSON.parse(row.items_json || '[]'); } catch { return []; }
      })()
    }));
    res.json({ success: true, data: { ...(order as any), items: withResolvedItemImages(items, shopId), cancellations: parsedCancellations } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Download Invoice PDF
router.get('/:shopId/admin/orders/:orderId/invoice', async (req, res) => {
  try {
    const { orderId } = req.params;
    const regenerate = String(req.query?.regenerate || '') === 'true';
    let order = db.prepare('SELECT invoice_path, invoice_number FROM orders WHERE id = ?').get(orderId) as any;
    
    if (!order || !order.invoice_path || regenerate) {
        const invoicePath = await generateInvoice(orderId);
        if (!invoicePath) return res.status(500).json({ success: false, error: 'Rechnung konnte nicht erstellt werden.' });
        order = db.prepare('SELECT invoice_path, invoice_number FROM orders WHERE id = ?').get(orderId) as any;
    }

    const filePath = path.join(DATA_DIR, 'invoices', order.invoice_path);
    if (!fs.existsSync(filePath)) {
        const invoicePath = await generateInvoice(orderId);
        if (!invoicePath) return res.status(500).json({ success: false, error: 'Rechnung konnte nicht erstellt werden.' });
        order = db.prepare('SELECT invoice_path, invoice_number FROM orders WHERE id = ?').get(orderId) as any;
    }

    res.download(filePath, `Rechnung_${order.invoice_number || orderId}.pdf`);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:shopId/admin/orders/:orderId/cancel', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').get(orderId, shopId) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    const requestedItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const cancelledBy = typeof req.body?.cancelledBy === 'string' && req.body.cancelledBy.trim() ? req.body.cancelledBy.trim() : 'Unbekannt';
    if (requestedItems.length === 0) {
      return res.status(400).json({ success: false, error: 'Keine Artikel zum Stornieren ausgewählt.' });
    }

    const orderItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[];
    const orderItemMap = new Map(orderItems.map((item: any) => [item.id, item]));
    const lineItems: any[] = [];
    let totalAmount = 0;

    for (const reqItem of requestedItems) {
      const itemId = String(reqItem?.itemId || '').trim();
      const cancelQty = Math.max(0, Number(reqItem?.quantity || 0));
      const item = orderItemMap.get(itemId);
      if (!item || cancelQty <= 0) continue;
      const alreadyCancelled = Math.max(0, Number(item.cancelled_quantity || 0));
      const availableQty = Math.max(0, Number(item.quantity || 0) - alreadyCancelled);
      if (cancelQty > availableQty) {
        return res.status(400).json({ success: false, error: `Zu hohe Stornomenge für ${item.item_name}.` });
      }
      const lineTotal = cancelQty * Number(item.price || 0);
      totalAmount += lineTotal;
      lineItems.push({
        item_id: item.id,
        item_name: item.item_name,
        item_number: item.item_number,
        size: item.size,
        color: item.color,
        notes: item.notes,
        price: Number(item.price || 0),
        cancelled_quantity: cancelQty,
        line_total: lineTotal
      });
    }

    if (lineItems.length === 0) {
      return res.status(400).json({ success: false, error: 'Keine gültigen Artikel zum Stornieren ausgewählt.' });
    }

    const countRow = db.prepare('SELECT COUNT(*) as count FROM order_cancellations WHERE order_id = ?').get(orderId) as any;
    const sequence = Number(countRow?.count || 0) + 1;
    const cancellationId = crypto.randomUUID();
    const cancellationNumber = `${order.order_number}-ST${sequence}`;

    const updateItemStmt = db.prepare(`
      UPDATE order_items
      SET cancelled_quantity = COALESCE(cancelled_quantity, 0) + ?, cancelled_by = ?, cancelled_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    const insertCancellationStmt = db.prepare(`
      INSERT INTO order_cancellations (
        id, order_id, cancellation_number, cancellation_date, cancellation_path, items_json, created_by, total_amount, created_at
      ) VALUES (?, ?, ?, CURRENT_TIMESTAMP, NULL, ?, ?, ?, CURRENT_TIMESTAMP)
    `);

    const run = db.transaction(() => {
      for (const line of lineItems) {
        updateItemStmt.run(line.cancelled_quantity, cancelledBy, line.item_id);
      }
      insertCancellationStmt.run(
        cancellationId,
        orderId,
        cancellationNumber,
        JSON.stringify(lineItems),
        cancelledBy,
        totalAmount
      );

      const refreshedItems = db.prepare('SELECT quantity, COALESCE(cancelled_quantity, 0) as cancelled_quantity FROM order_items WHERE order_id = ?').all(orderId) as any[];
      const allCancelled = refreshedItems.length > 0 && refreshedItems.every((item: any) => Number(item.cancelled_quantity || 0) >= Number(item.quantity || 0));
      if (allCancelled) {
        db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('cancelled', orderId);
      }
    });
    run();

    const pdfPath = await generateCancellationInvoice(cancellationId);
    if (!pdfPath) {
      return res.status(500).json({ success: false, error: 'Storno erstellt, aber PDF konnte nicht erzeugt werden.' });
    }

    // Stornierungsbestätigung an den Kunden – nur beim vollständigen Storno und
    // genau einmal (Dedup über orders.cancellation_email_sent_at).
    let cancellationMailNote = 'nicht ausgelöst (nicht vollständig storniert)';
    try {
      const updated = db.prepare('SELECT status, cancellation_email_sent_at FROM orders WHERE id = ?').get(orderId) as any;
      if (updated?.status === 'cancelled') {
        if (updated.cancellation_email_sent_at) {
          cancellationMailNote = `übersprungen (bereits versendet am ${updated.cancellation_email_sent_at})`;
        } else {
          const sent = await sendOrderCancelled(orderId);
          if (sent) {
            const at = new Date().toISOString();
            db.prepare('UPDATE orders SET cancellation_email_sent_at = ? WHERE id = ?').run(at, orderId);
            cancellationMailNote = `versendet am ${at}`;
          } else {
            cancellationMailNote = 'Versand fehlgeschlagen oder kein Empfänger (nicht markiert – erneuter Versuch möglich)';
          }
        }
      }
    } catch (mailErr) {
      console.error(`[OrderCancel] Stornierungsbestätigung fehlgeschlagen für ${orderId}:`, mailErr);
    }
    console.log(`[OrderCancel] Bestellung ${orderId}: Stornierungsbestätigung: ${cancellationMailNote}`);

    res.json({
      success: true,
      data: {
        cancellationId,
        cancellationNumber,
        downloadUrl: `/api/shop-customers/${shopId}/admin/orders/${orderId}/cancellations/${cancellationId}/pdf`
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/:shopId/admin/orders/:orderId/cancellations/:cancellationId/pdf', async (req, res) => {
  try {
    const { orderId, cancellationId } = req.params;
    let cancellation = db.prepare('SELECT * FROM order_cancellations WHERE id = ? AND order_id = ?').get(cancellationId, orderId) as any;
    if (!cancellation) return res.status(404).json({ success: false, error: 'Stornorechnung nicht gefunden.' });

    if (!cancellation.cancellation_path) {
      const file = await generateCancellationInvoice(cancellationId);
      if (!file) return res.status(500).json({ success: false, error: 'Stornorechnung konnte nicht erstellt werden.' });
      cancellation = db.prepare('SELECT * FROM order_cancellations WHERE id = ?').get(cancellationId) as any;
    }

    const filePath = path.join(DATA_DIR, 'invoices', cancellation.cancellation_path);
    if (!fs.existsSync(filePath)) {
      const file = await generateCancellationInvoice(cancellationId);
      if (!file) return res.status(500).json({ success: false, error: 'Stornorechnung konnte nicht erstellt werden.' });
      cancellation = db.prepare('SELECT * FROM order_cancellations WHERE id = ?').get(cancellationId) as any;
    }

    res.download(path.join(DATA_DIR, 'invoices', cancellation.cancellation_path), `Storno_${cancellation.cancellation_number || cancellationId}.pdf`);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ======= INVOICE KORREKTUR (Rechnungskorrektur) =======

// Admin: GET a single order (+ items + cancellations + invoice corrections)
router.get('/:shopId/admin/orders/:orderId', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').get(orderId, shopId) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[];
    const cancellations = db.prepare('SELECT * FROM order_cancellations WHERE order_id = ? ORDER BY created_at DESC').all(orderId);
    const parsedCancellations = cancellations.map((row: any) => ({
      ...row,
      items: (() => {
        try { return JSON.parse(row.items_json || '[]'); } catch { return []; }
      })()
    }));
    const corrections = db.prepare('SELECT * FROM order_invoice_corrections WHERE order_id = ? ORDER BY created_at DESC').all(orderId);

    res.json({
      success: true,
      data: {
        ...(order as any),
        items: withResolvedItemImages(items, shopId),
        cancellations: parsedCancellations,
        corrections
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Create Invoice Correction (nur Rechnungsadresse ändern + neue Rechnung)
router.post('/:shopId/admin/orders/:orderId/correct-invoice', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').get(orderId, shopId) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    const newAddressRaw = req.body?.new_address;
    const newNameRaw = req.body?.new_customer_name;
    const createdBy = typeof req.body?.created_by === 'string' && req.body.created_by.trim() ? req.body.created_by.trim() : 'Unbekannt';
    const noteRaw = typeof req.body?.note === 'string' ? req.body.note : '';
    // ADMIN-ONLY: optional customItems (manuell geänderte Positionen)
    const createdByUserId = typeof req.body?.created_by_user_id === 'string' ? req.body.created_by_user_id.trim() : '';
    const customItemsRaw = Array.isArray(req.body?.customItems) ? req.body.customItems : undefined;

    if (typeof newAddressRaw !== 'string' || !newAddressRaw.trim()) {
      return res.status(400).json({ success: false, error: 'Neue Rechnungsadresse fehlt.' });
    }
    if (typeof newNameRaw !== 'string' || !newNameRaw.trim()) {
      return res.status(400).json({ success: false, error: 'Neuer Name / Rechnungsempfänger fehlt.' });
    }

    // ----------- ADMIN PRÜFUNG + VALIDIERUNG customItems -----------
    let customItems: Array<{item_name: string; quantity: number; price: number; color?: string|null; size?: string|null; item_number?: string|null; notes?: string|null;}> | null = null;
    let newItemsJson: string | null = null;
    if (customItemsRaw !== undefined) {
      if (!createdByUserId) {
        return res.status(401).json({ success: false, error: 'Für Positionsänderungen ist Anmeldung erforderlich.' });
      }
      const callerUser = db.prepare('SELECT role FROM users WHERE id = ?').get(createdByUserId) as any;
      if (!callerUser || String(callerUser.role || '').toLowerCase() !== 'admin') {
        return res.status(403).json({ success: false, error: 'Nur Administratoren dürfen Positionen / Preise in der Rechnungskorrektur ändern.' });
      }

      if (customItemsRaw.length === 0) {
        return res.status(400).json({ success: false, error: 'Mindestens eine Position ist erforderlich (kann nicht leer sein).' });
      }
      customItems = [];
      for (let i = 0; i < customItemsRaw.length; i++) {
        const row: any = customItemsRaw[i];
        const name = String(row?.item_name || '').trim();
        const qty = Math.floor(Number(row?.quantity ?? 1));
        const priceNum = Number(row?.price ?? 0);
        if (!name) return res.status(400).json({ success: false, error: `Position ${i+1}: Artikelname ist erforderlich.` });
        if (!isFinite(qty) || qty < 1) return res.status(400).json({ success: false, error: `Position ${i+1}: Menge muss mindestens 1 sein.` });
        if (!isFinite(priceNum) || priceNum < 0) return res.status(400).json({ success: false, error: `Position ${i+1}: Preis muss eine Zahl ≥ 0 sein.` });
        customItems.push({
          item_name: name,
          quantity: qty,
          price: +(priceNum.toFixed(2)),
          color: row?.color != null ? String(row.color) : null,
          size: row?.size != null ? String(row.size) : null,
          item_number: row?.item_number != null ? String(row.item_number) : null,
          notes: row?.notes != null ? String(row.notes) : null,
        });
      }
      newItemsJson = JSON.stringify(customItems);
    }
    // -----------------------------------------------------------------

    const newAddress = newAddressRaw.trim();
    const newName = newNameRaw.trim();
    const oldAddress = order.customer_address || '';
    const oldName = order.customer_name || '';

    const addressChanged = newAddress !== oldAddress;
    const nameChanged = newName !== oldName;
    const itemsChanged = !!customItems;
    if (!addressChanged && !nameChanged && !itemsChanged) {
      return res.status(400).json({ success: false, error: 'Keine Änderungen: Name, Adresse UND Positionen sind identisch mit der aktuellen.' });
    }

    if (!order.invoice_number) {
      return res.status(400).json({
        success: false,
        error: 'Noch keine Original-Rechnung vorhanden. Bitte zuerst eine Rechnung erzeugen.'
      });
    }

    const shop = db.prepare('SELECT invoice_number_circle, next_invoice_number FROM shops WHERE id = ?').get(shopId) as any || {};

    // Neue Rechnungsnummer generieren
    const originalInvoiceNumber = order.invoice_number;
    const originalInvoiceDate = order.invoice_date;
    let newInvoiceNumber: string;
    const nowIso = new Date().toISOString();

    if (shop.invoice_number_circle) {
      const year = new Date().getFullYear().toString();
      const rawTpl = String(shop.invoice_number_circle);
      let nextNr = Number(shop.next_invoice_number || 1);
      let attempt = 0;
      let finalTpl = rawTpl
        .replace(/\{YYYY\}/g, year)
        .replace(/\{YEAR\}/g, year)
        .replace(/\{JAHR\}/g, year);

      while (attempt < 50) {
        const candidate = finalTpl.replace(/\{NR\}/g, String(nextNr)).replace(/\{NUMMER\}/g, String(nextNr)).replace(/\{NUMBER\}/g, String(nextNr));
        const existing = db.prepare('SELECT 1 FROM orders WHERE invoice_number = ? UNION SELECT 1 FROM order_invoice_corrections WHERE new_invoice_number = ?').get(candidate, candidate);
        if (!existing) { newInvoiceNumber = candidate; break; }
        nextNr++;
        attempt++;
      }
      if (!newInvoiceNumber!) {
        newInvoiceNumber = `${order.order_number}-KORR-${Date.now()}`;
      } else {
        db.prepare('UPDATE shops SET next_invoice_number = ? WHERE id = ?').run(nextNr + 1, shopId);
      }
    } else {
      const countRow = db.prepare('SELECT COUNT(*) as count FROM order_invoice_corrections WHERE order_id = ?').get(orderId) as any;
      const seq = Number(countRow?.count || 0) + 1;
      newInvoiceNumber = `${order.order_number}-R${seq}`;
      // Check uniqueness
      const existing = db.prepare('SELECT 1 FROM orders WHERE invoice_number = ? UNION SELECT 1 FROM order_invoice_corrections WHERE new_invoice_number = ?').get(newInvoiceNumber, newInvoiceNumber);
      if (existing) newInvoiceNumber = `${order.order_number}-R${seq}-${Date.now()}`;
    }

    const correctionId = crypto.randomUUID();
    const correctionNumber = `KORR-${newInvoiceNumber}`;
    const subjectSuffix = `Rechnungskorrektur aus RE.${originalInvoiceNumber}`;
    const customFileName = `Rechnungskorrektur_${String(newInvoiceNumber).replace(/[^\w\-]/g, '_')}.pdf`;

    // 1. Order customer_address + customer_name aktualisieren
    db.prepare('UPDATE orders SET customer_address = ?, customer_name = ? WHERE id = ?').run(newAddress, newName, orderId);

    // 2. Neue Rechnung PDF generieren (mit neuer Nummer + neuem Subject, ABER Order selbst NICHT überschreiben)
    // => Wir generieren die Korrektur-Rechnung mit neuer Nummer und speichern sie separat.
    // Danach wird die Order mit der NEUEN Rechnungsnummer + Path aktualisiert,
    // damit die Haupt-Rechnung die korrigierte Adresse enthält.
    let newPdfPath: string | null = null;
    try {
      const genOpts: any = {
        forceRegenerate: true,
        newInvoiceNumber,
        overwriteInvoiceDate: nowIso,
        subjectSuffix,
        customFileName,
        doNotSaveToOrder: true
      };
      if (customItems && customItems.length > 0) {
        genOpts.forceItems = customItems;
      }
      newPdfPath = await generateInvoice(orderId, genOpts);
    } catch (err: any) {
      console.error('[Invoice Correction] PDF failed:', err);
      newPdfPath = null;
    }

    if (!newPdfPath) {
      // Rollback address + name
      try { db.prepare('UPDATE orders SET customer_address = ?, customer_name = ? WHERE id = ?').run(oldAddress, oldName, orderId); } catch {}
      return res.status(500).json({ success: false, error: 'Rechnungskorrektur PDF konnte nicht erstellt werden.' });
    }

    const newPdfFileName = path.basename(newPdfPath);

    // 3. Order jetzt mit der neuen Rechnungsnummer / Datum / Path aktualisieren + Name/Adresse endgültig
    db.prepare(`
      UPDATE orders
      SET customer_name = ?,
          customer_address = ?,
          invoice_number = ?,
          invoice_date = ?,
          invoice_path = ?
      WHERE id = ?
    `).run(newName, newAddress, newInvoiceNumber, nowIso, newPdfFileName, orderId);

    // 4. Korrektur-Eintrag speichern (inkl. altem/neuem Namen + neuen Positionen)
    const insertCorrection = db.prepare(`
      INSERT INTO order_invoice_corrections (
        id, order_id, correction_number,
        original_invoice_number, original_invoice_date,
        new_invoice_number, new_invoice_date, new_invoice_path,
        old_customer_name, new_customer_name,
        old_customer_address, new_customer_address,
        new_items_json,
        created_by, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `);
    insertCorrection.run(
      correctionId, orderId, correctionNumber,
      originalInvoiceNumber, originalInvoiceDate,
      newInvoiceNumber, nowIso, newPdfFileName,
      oldName || null, newName,
      oldAddress, newAddress,
      newItemsJson,
      createdBy, noteRaw || null
    );

    // 5. Aktualisierte Order + Korrektur zurückgeben
    const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
    const cancellations = db.prepare('SELECT * FROM order_cancellations WHERE order_id = ? ORDER BY created_at DESC').all(orderId);
    const corrections = db.prepare('SELECT * FROM order_invoice_corrections WHERE order_id = ? ORDER BY created_at DESC').all(orderId);

    const parseItemsJson = (json: any) => {
      if (!json) return undefined;
      try { return JSON.parse(String(json)); } catch { return undefined; }
    };

    res.json({
      success: true,
      message: 'Rechnungskorrektur erfolgreich erstellt.',
      data: {
        correction: {
          id: correctionId,
          correction_number: correctionNumber,
          original_invoice_number: originalInvoiceNumber,
          new_invoice_number: newInvoiceNumber,
          new_invoice_date: nowIso,
          old_customer_name: oldName,
          new_customer_name: newName,
          old_customer_address: oldAddress,
          new_customer_address: newAddress,
          new_items: parseItemsJson(newItemsJson),
          download_url: `/api/shop-customers/${shopId}/admin/orders/${orderId}/corrections/${correctionId}/pdf`
        },
        order: {
          ...(updatedOrder as any),
          items,
          cancellations: cancellations.map((row: any) => ({
            ...row,
            items: (() => { try { return JSON.parse(row.items_json || '[]'); } catch { return []; } })()
          })),
          corrections: corrections.map((row: any) => ({
            ...row,
            new_items: parseItemsJson(row.new_items_json)
          }))
        }
      }
    });

  } catch (error: any) {
    console.error('[Invoice Correction] ERROR:', error);
    res.status(500).json({ success: false, error: error.message || 'Interner Fehler.' });
  }
});

// Admin: Download Invoice Correction PDF
router.get('/:shopId/admin/orders/:orderId/corrections/:correctionId/pdf', async (req, res) => {
  try {
    const { orderId, correctionId } = req.params;
    let correction = db.prepare('SELECT * FROM order_invoice_corrections WHERE id = ? AND order_id = ?').get(correctionId, orderId) as any;
    if (!correction) return res.status(404).json({ success: false, error: 'Rechnungskorrektur nicht gefunden.' });

    const filePath = correction.new_invoice_path
      ? path.join(DATA_DIR, 'invoices', correction.new_invoice_path)
      : '';

    // --- ADMIN FIX: Wenn PDF Datei fehlt, neu generieren (ggf. MIT customItems / forceItems) ---
    if (!filePath || !fs.existsSync(filePath)) {
      try {
        let customItems: any[] | undefined = undefined;
        if (correction.new_items_json) {
          try {
            const parsed = JSON.parse(correction.new_items_json);
            if (Array.isArray(parsed)) customItems = parsed;
          } catch {}
        }
        const genOpts: any = {
          forceRegenerate: true,
          newInvoiceNumber: correction.new_invoice_number,
          overwriteInvoiceDate: correction.new_invoice_date,
          subjectSuffix: `Rechnungskorrektur aus RE.${correction.original_invoice_number}`,
          customFileName: correction.new_invoice_number ? `Rechnungskorrektur_${String(correction.new_invoice_number).replace(/[^\w\-]/g, '_')}.pdf` : undefined,
          doNotSaveToOrder: true
        };
        if (customItems && customItems.length > 0) {
          genOpts.forceItems = customItems;
        }
        const freshPath = await generateInvoice(orderId, genOpts);
        if (freshPath) {
          db.prepare('UPDATE order_invoice_corrections SET new_invoice_path = ? WHERE id = ?').run(
            path.basename(freshPath), correctionId
          );
          correction = db.prepare('SELECT * FROM order_invoice_corrections WHERE id = ? AND order_id = ?').get(correctionId, orderId);
        }
      } catch (regenErr: any) {
        console.error('[Correction PDF Regenerate] failed:', regenErr);
      }
    }

    const finalPath = correction.new_invoice_path
      ? path.join(DATA_DIR, 'invoices', correction.new_invoice_path)
      : '';
    if (!finalPath || !fs.existsSync(finalPath)) {
      return res.status(404).json({ success: false, error: 'PDF Datei nicht mehr vorhanden.' });
    }

    const dlName = correction.new_invoice_number
      ? `Rechnungskorrektur_${String(correction.new_invoice_number).replace(/[^\w\-]/g, '_')}.pdf`
      : `Rechnungskorrektur_${correctionId}.pdf`;
    res.download(finalPath, dlName);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Vorkasse Zahlungserinnerung per E-Mail senden (mit Bankdaten + Verwendungszweck)
router.post('/:shopId/admin/orders/:orderId/send-payment-reminder', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').get(orderId, shopId) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });

    // Nur für Vorkasse / Überweisung zulassen
    const pm = String(order.payment_method || order.paymentMethod || '').toLowerCase().trim();
    const isVorkasse = pm === 'vorkasse' || pm === 'advance' || pm === 'bank_transfer' || pm === 'überweisung' || pm === 'uberweisung' || pm.includes('vorkass') || pm.includes('uberweis') || pm.includes('bank');
    if (!isVorkasse) {
      return res.status(400).json({ success: false, error: 'Zahlungserinnerung ist nur bei Zahlungsart "Vorkasse" / "Überweisung" verfügbar.' });
    }

    // Nur senden, wenn NICHT schon bezahlt
    const ps = String(order.payment_status || 'pending').toLowerCase().trim();
    const isPaid = ps === 'paid' || ps === 'completed';
    if (isPaid) {
      return res.status(400).json({ success: false, error: 'Bestellung ist bereits als "Komplett bezahlt" markiert.' });
    }

    const noteRaw = typeof req.body?.note === 'string' ? req.body.note : '';

    const result = await sendVorkassePaymentReminder(orderId, noteRaw || undefined);
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Zahlungserinnerung konnte nicht versandt werden.'
      });
    }

    // Optional: Log in DB (Spalte last_payment_reminder_at falls vorhanden – wir benutzen Retro-Fill)
    try {
      const cols = db.prepare("PRAGMA table_info(orders)").all() as any[];
      if (cols.some(c => c.name === 'last_payment_reminder_at')) {
        db.prepare('UPDATE orders SET last_payment_reminder_at = CURRENT_TIMESTAMP WHERE id = ?').run(orderId);
      } else {
        try { db.exec("ALTER TABLE orders ADD COLUMN last_payment_reminder_at DATETIME"); } catch {}
        try { db.prepare('UPDATE orders SET last_payment_reminder_at = CURRENT_TIMESTAMP WHERE id = ?').run(orderId); } catch {}
      }
      if (cols.some(c => c.name === 'payment_reminder_count')) {
        db.prepare('UPDATE orders SET payment_reminder_count = COALESCE(payment_reminder_count, 0) + 1 WHERE id = ?').run(orderId);
      } else {
        try { db.exec("ALTER TABLE orders ADD COLUMN payment_reminder_count INTEGER DEFAULT 0"); } catch {}
        try { db.prepare('UPDATE orders SET payment_reminder_count = COALESCE(payment_reminder_count, 0) + 1 WHERE id = ?').run(orderId); } catch {}
      }
    } catch {}

    res.json({
      success: true,
      message: `Zahlungserinnerung erfolgreich an ${result.recipient} versandt.`,
      data: {
        recipient: result.recipient,
        sent_at: new Date().toISOString()
      }
    });
  } catch (error: any) {
    console.error('[Payment Reminder] ERROR:', error);
    res.status(500).json({ success: false, error: error.message || 'Interner Fehler.' });
  }
});

// Validiert den Warenkorb serverseitig gegen den aktuell verfügbaren Bestand.
// Wird von jedem Client (Frontend, mehrere Tabs, direkte API-Aufrufe) genutzt, damit
// niemals mehr Artikel als tatsächlich verfügbar in den Warenkorb gelangen.
router.post('/:shopId/cart/validate', (req, res) => {
  try {
    const shopId = resolveShopId(req.params.shopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');

    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    // Sitzungs-Token, damit die EIGENE Checkout-Reservierung nicht gegen den
    // Kunden selbst zählt (er soll den von ihm gehaltenen Artikel kaufen können).
    const stockToken = typeof req.body?.stockToken === 'string' ? req.body.stockToken.trim() : '';

    // Angefragte Menge je Assignment aggregieren (gleicher Artikel in mehreren Zeilen),
    // damit auch wiederholtes Hinzufügen korrekt begrenzt wird.
    const requestedByAssignment = new Map<string, { qty: number; name: string }>();
    const unresolved: any[] = [];

    for (const item of items) {
      const assignment = item?.assignmentId
        ? db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND id = ?').get(shopId, item.assignmentId) as any
        : (item?.productId
            ? db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as any
            : undefined);
      if (!assignment) {
        unresolved.push({
          productId: item?.productId ?? null,
          assignmentId: item?.assignmentId ?? null,
          requested: clampQty(item?.quantity),
          available: null,
          ok: true,
        });
        continue;
      }
      const prev = requestedByAssignment.get(assignment.id) || { qty: 0, name: String(item?.name || '') };
      prev.qty += clampQty(item?.quantity);
      requestedByAssignment.set(assignment.id, prev);
    }

    let ok = true;
    const results: any[] = [];
    for (const [assignmentId, info] of requestedByAssignment) {
      const stock = getAssignmentStock(shopId, assignmentId, stockToken || null);
      const sufficient = !stock.stock_enabled || stock.stock_available >= info.qty;
      if (!sufficient) ok = false;
      results.push({
        assignmentId,
        name: info.name,
        requested: info.qty,
        ...stock,
        ok: sufficient,
      });
    }
    results.push(...unresolved);

    res.json({ success: true, ok, data: results });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Checkout-Reservierung: hält die Artikel einer Checkout-Sitzung kurzzeitig (15 Min),
// damit knapper Bestand (z. B. nur 1 Trikot) nicht gleichzeitig mehrfach verkauft wird.
// Läuft automatisch ab und gibt den Bestand dann wieder frei.
router.post('/:shopId/stock/reserve', (req, res) => {
  try {
    const shopId = resolveShopId(req.params.shopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');

    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token) return res.status(400).json({ success: false, error: 'Kein Sitzungs-Token übergeben.' });

    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const result = reserveStockForToken(shopId, token, items);
    if (!result.ok) {
      const names = result.unavailable.map((u) => u.name || 'Artikel').join(', ');
      return res.json({
        success: true,
        ok: false,
        expiresAt: null,
        unavailable: result.unavailable,
        error: `Leider nicht mehr verfügbar: ${names || 'Artikel'}`,
      });
    }
    res.json({ success: true, ok: true, expiresAt: result.expiresAt, unavailable: [] });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Reservierung einer Checkout-Sitzung freigeben (z. B. Warenkorb geleert / verlassen).
router.post('/:shopId/stock/release', (req, res) => {
  try {
    const shopId = resolveShopId(req.params.shopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (token) releaseStockForToken(shopId, token);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Place a new order from a shop
router.post('/:shopId/orders', async (req, res) => {
  try {
    const { shopId: rawShopId } = req.params;
    const shopId = resolveShopId(rawShopId);
    
    console.log(`[Order] Placing order for Shop: ${rawShopId} -> ${shopId}`);

    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    // Get Shop Owner (Customer ID) and number circle config
    const shop = db.prepare('SELECT customer_id, order_number_circle, next_order_number, donations_enabled, guest_checkout_enabled, notification_email, agb_text FROM shops WHERE id = ?').get(shopId) as { customer_id: string, order_number_circle?: string, next_order_number?: number, donations_enabled?: any, guest_checkout_enabled?: any, notification_email?: string, agb_text?: string };
    if (!shop) return res.status(404).json({ success: false, error: 'Shop-Besitzer nicht gefunden.' });

    const { 
      customerId, 
      items, 
      address, 
      paymentMethod,
      paymentStatus,
      transactionId,
      totalAmount,
      shippingCosts,
      shipping_method,
      pickupOptionId,
      voucherCode,
      agbAccepted,
      categoryAccess,
      stockToken
    } = req.body;

    // Checkout-Reservierung dieser Sitzung (falls vorhanden). Wird beim Bestellabschluss
    // in die Bestellung überführt (Hold gelöscht), damit der eigene Hold nicht blockiert.
    const reservationToken = (typeof stockToken === 'string' && stockToken.trim())
        ? stockToken.trim()
        : (typeof req.headers['x-stock-token'] === 'string' ? String(req.headers['x-stock-token']).trim() : '');

    console.log(`[Order] Data: Customer=${customerId}, Items=${items?.length}, Total=${totalAmount}`);

    if ((shop.guest_checkout_enabled === 0 || shop.guest_checkout_enabled === false) && !customerId) {
        return res.status(403).json({ success: false, error: 'Gastbestellungen sind in diesem Shop deaktiviert. Bitte einloggen oder registrieren.' });
    }

    const categoryAccessMap = categoryAccessFromRequest(req, categoryAccess);
    for (const item of Array.isArray(items) ? items : []) {
        if (!item?.productId) continue;
        const assignment = item.assignmentId
            ? db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND id = ? AND product_id = ?').get(shopId, item.assignmentId, item.productId) as { id: string } | undefined
            : db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as { id: string } | undefined;
        if (assignment && !canAccessAssignmentCategories(shopId, assignment.id, categoryAccessMap)) {
            return res.status(403).json({
                success: false,
                error: 'Zum Bestellen eines oder mehrerer Artikel fehlt das Kategoriepasswort.'
            });
        }
    }

    // Validate address: ALWAYS required (billing address!
    const isPickup = String(shipping_method || 'dhl').trim().toLowerCase() === 'pickup';

    if (!address || !address.firstName || !address.lastName || !address.street || !address.zip || !address.city) {
        return res.status(400).json({ success: false, error: 'Bitte füllen Sie alle Pflichtfelder der Adresse aus.' });
    }

    // E-Mail ist IMMER Pflicht - auch bei Gastbestellungen. Sie ist der zentrale Kontakt
    // für Bestellbestätigung und Statusinfos.
    const contactEmail = String(address.email || '').trim();
    if (!contactEmail || !/^\S+@\S+\.\S+$/.test(contactEmail)) {
        return res.status(400).json({ success: false, error: 'Bitte geben Sie eine gültige E-Mail-Adresse an.' });
    }

    // ⚖️ AGB-/Datenschutz-Zustimmung serverseitig erzwingen (alle Bestell- und Zahlungswege).
    if (agbAccepted !== true) {
        return res.status(400).json({ success: false, error: 'Bitte bestätigen Sie die AGB und die Datenschutzerklärung, um die Bestellung abzuschließen.' });
    }

    // Version der akzeptierten AGB festhalten: Ist ein shop-spezifischer Text gepflegt,
    // wird dieser verwendet, sonst der globale Standardtext. Als "Version" dient ein
    // stabiler Inhalts-Hash, damit später nachvollziehbar ist, welcher AGB-Stand galt.
    const globalContentForAgb = db.prepare("SELECT agb_text FROM global_shop_content WHERE id = 'main'").get() as any;
    const effectiveAgbText = String(shop.agb_text || globalContentForAgb?.agb_text || '').trim();
    const agbVersion = effectiveAgbText
        ? crypto.createHash('sha256').update(effectiveAgbText).digest('hex').slice(0, 12)
        : 'unversioned';
    const agbAcceptedAt = new Date().toISOString();

    // 🎟️ Gutscheincode serverseitig prüfen. Der Rabatt gilt nur auf den Warenwert
    // (nicht auf Versandkosten) und die Gesamtsumme wird hier neu berechnet,
    // damit ein Rabatt nicht über den Client manipuliert werden kann.
    let appliedVoucherCode: string | null = null;
    let discountAmount = 0;
    let finalTotalAmount = Number(totalAmount) || 0;
    const itemsSubtotal = (Array.isArray(items) ? items : []).reduce(
        (sum: number, it: any) => sum + (Number(it?.price) || 0) * (Number(it?.quantity) || 0),
        0
    );

    if (voucherCode && String(voucherCode).trim()) {
        const voucherCheck = validateVoucherForShop({
            shopId,
            code: String(voucherCode),
            subtotal: itemsSubtotal,
            customerEmail: address?.email || null,
            customerId: customerId || null,
        });
        if (!voucherCheck.ok) {
            return res.status(400).json({ success: false, error: voucherCheck.error });
        }
        appliedVoucherCode = voucherCheck.voucher.code;
        discountAmount = voucherCheck.discount;
        finalTotalAmount = Math.max(
            0,
            +(itemsSubtotal - discountAmount + (Number(shippingCosts) || 0)).toFixed(2)
        );
    }

    const orderId = crypto.randomUUID();
    // Zugriffsschlüssel für die Bestellabschlussseite (auch für Gastbestellungen).
    const successToken = createSuccessToken();
    
    // Generate Order Number
    let orderNumber = `${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    // Start transaction
    const transaction = db.transaction(() => {
      // Checkout-Reservierung dieser Sitzung aufheben – sie geht in die Bestellung über.
      // Dadurch blockiert der eigene Hold die eigene Bestellung nicht, während Holds
      // anderer Kunden weiterhin korrekt gegengerechnet werden (kein Überverkauf).
      if (reservationToken) releaseStockForToken(shopId, reservationToken);

      if (shop.order_number_circle) {
          const year = new Date().getFullYear().toString();
          let usedNr: number | null = null;

          try {
              const row = db.prepare(`
                  UPDATE shops
                  SET next_order_number = COALESCE(next_order_number, 1) + 1
                  WHERE id = ?
                  RETURNING (next_order_number - 1) AS used_nr
              `).get(shopId) as any;
              usedNr = Number(row?.used_nr);
          } catch {
              for (let attempt = 0; attempt < 25; attempt++) {
                  const current = db.prepare('SELECT next_order_number FROM shops WHERE id = ?').get(shopId) as any;
                  const currentNr = Number.isFinite(Number(current?.next_order_number)) ? Number(current.next_order_number) : 1;

                  if (current?.next_order_number === null || current?.next_order_number === undefined) {
                      const r = db.prepare('UPDATE shops SET next_order_number = ? WHERE id = ? AND next_order_number IS NULL').run(currentNr + 1, shopId);
                      if (r.changes) { usedNr = currentNr; break; }
                  } else {
                      const r = db.prepare('UPDATE shops SET next_order_number = ? WHERE id = ? AND next_order_number = ?').run(currentNr + 1, shopId, currentNr);
                      if (r.changes) { usedNr = currentNr; break; }
                  }
              }
          }

          if (!Number.isFinite(Number(usedNr))) throw new Error('Failed to allocate order number');

          orderNumber = String(shop.order_number_circle)
              .replace('{YEAR}', year)
              .replace('{NR}', String(usedNr));
      }

      const isPaid = paymentStatus === 'paid';
      const initialStatus = isPaid ? 'active' : 'pending_payment';
      const finalShippingMethod = isPickup ? 'pickup' : (String(shipping_method || 'dhl').trim() || 'dhl');
      const finalPickupStatus = isPickup ? 'pending' : null;
      const finalPickupOptionId = isPickup && pickupOptionId ? String(pickupOptionId) : null;

      db.prepare(`
        INSERT INTO orders (
          id, title, shop_id, shop_customer_id, customer_id,
          customer_name, customer_email, customer_phone, customer_address,
          order_number, total_amount, shipping_costs, payment_method,
          payment_status, transaction_id,
          status, deadline, shipping_method, pickup_status, pickup_option_id,
          voucher_code, discount_amount,
          agb_accepted_at, agb_version, success_token
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        `Shop Bestellung ${orderNumber}`,
        shopId,
        customerId || null,
        shop.customer_id,
        `${address.firstName} ${address.lastName}`,
        contactEmail,
        address.phone || '',
        // customer_address: IMMER echte Rechnungsadresse vom Kunden (auch bei Pickup!)
        `${address.street}, ${address.zip} ${address.city}`,
        orderNumber,
        finalTotalAmount,
        shippingCosts,
        paymentMethod,
        paymentStatus || 'open',
        transactionId || null,
        initialStatus,
        new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
        finalShippingMethod,
        finalPickupStatus,
        finalPickupOptionId,
        appliedVoucherCode,
        discountAmount,
        agbAcceptedAt,
        agbVersion,
        successToken
      );

      // 2. Create Order Items
      const insertItem = db.prepare(`
        INSERT INTO order_items (
          id, order_id, supplier_id, item_name, quantity, price, color, size, notes, item_number, image,
          shop_product_assignment_id, product_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertDonation = db.prepare(`
        INSERT INTO shop_donations (
          id, shop_id, order_id, order_item_id, order_number, order_date, order_total_amount,
          item_name, item_number, quantity, item_total, donation_per_item, donation_total, paid
        ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?, ?, ?, 0)
      `);
      
      const insertFile = db.prepare(`
        INSERT INTO files (
            id, order_id, customer_id, name, path, type, status, print_status, quantity, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      // 2. Create Order Items and Collect Files
      // We aggregate files globally for the entire order to prevent duplicate entries for same file
      const orderAggregatedFiles = new Map<string, { file: any, quantity: number, type: string }>();

      for (const item of items) {
        let supplierId = 'manual';
        if (item.productId) {
            // ... (supplier logic unchanged)
            // 1. Check Shop Assignment first (overrides base product)
            const assignment = db.prepare('SELECT supplier_id FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as { supplier_id: string };
            
            if (assignment && assignment.supplier_id) {
                supplierId = assignment.supplier_id;
            } else {
                // 2. Fallback to Base Product
                const product = db.prepare('SELECT supplier_id FROM customer_products WHERE id = ?').get(item.productId) as { supplier_id: string };
                if (product && product.supplier_id) {
                    supplierId = product.supplier_id;
                }
            }
        }

        let linkedAssignmentId: string | null = null;
        let linkedProductId: string | null = null;

        if (item.productId) {
            const qty = Math.max(1, Number(item.quantity) || 1);
            const assignmentRow = item.assignmentId
                ? db.prepare('SELECT id, product_id FROM shop_product_assignments WHERE shop_id = ? AND id = ?').get(shopId, item.assignmentId) as any
                : db.prepare('SELECT id, product_id FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as any;

            if (assignmentRow) {
                linkedAssignmentId = assignmentRow.id;
                linkedProductId = assignmentRow.product_id || item.productId;

                // Zentrale, atomare Bestandsprüfung innerhalb der Transaktion: Bereits in
                // dieser Bestellung erfasste Positionen sind hier schon verrechnet, sodass eine
                // Mehrfachbestellung desselben Artikels korrekt begrenzt wird (kein Überverkauf).
                const qtyCheck = checkAssignmentAvailability(shopId, assignmentRow.id, qty, reservationToken || null);
                if (!qtyCheck.ok) {
                    throw new Error(`OUT_OF_STOCK:${item.name || 'Artikel'}`);
                }
            }
        }

        const orderItemId = crypto.randomUUID();
        insertItem.run(
          orderItemId,
          orderId,
          supplierId,
          item.name,
          item.quantity,
          item.price,
          item.color || null,
          item.size || null,
          item.personalization || null,
          item.productNumber || null,
          item.image || null,
          linkedAssignmentId,
          linkedProductId
        );

        const donationsEnabled = shop.donations_enabled === 1 || shop.donations_enabled === true;
        if (donationsEnabled && item.productId) {
            const donationRow = db.prepare('SELECT donation_amount FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as any;
            const donationPerItem = donationRow?.donation_amount ? Number(donationRow.donation_amount) : 0;
            if (donationPerItem > 0) {
                const qty = Number(item.quantity) || 1;
                const itemTotal = (Number(item.price) || 0) * qty;
                const donationTotal = donationPerItem * qty;
                insertDonation.run(
                  crypto.randomUUID(),
                  shopId,
                  orderId,
                  orderItemId,
                  orderNumber,
                  totalAmount,
                  item.name,
                  item.productNumber || null,
                  qty,
                  itemTotal,
                  donationPerItem,
                  donationTotal,
                );
            }
        }
        
        // 2.1 Copy files from Product to Order (Preview & Print Data)
        if (item.productId) {
            const assignment = item.assignmentId
                ? db.prepare('SELECT id, product_id, variants FROM shop_product_assignments WHERE shop_id = ? AND id = ?').get(shopId, item.assignmentId) as any
                : db.prepare('SELECT id, product_id, variants FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as any;
            
            const effectiveProductId = assignment?.product_id || item.productId;
            
            let filesToProcess: any[] = [];
            let useAssignments = false;

            if (assignment) {
                // Shop assignments also store print files and their variant restrictions.
                const assignedFiles = db.prepare(`
                    SELECT cpf.*, spi.variant_ids, spi.size_restrictions, spi.attribute_restrictions
                    FROM shop_product_images spi
                    JOIN customer_product_files cpf ON spi.customer_product_file_id = cpf.id
                    WHERE spi.shop_product_assignment_id = ?
                `).all(assignment.id) as any[];

                if (assignedFiles.length > 0) {
                    filesToProcess = assignedFiles;
                    useAssignments = true;
                } else {
                    filesToProcess = db.prepare(`
                        SELECT * FROM customer_product_files WHERE product_id = ? ORDER BY created_at ASC
                    `).all(effectiveProductId) as any[];
                }
            } else {
                filesToProcess = db.prepare(`
                    SELECT * FROM customer_product_files WHERE product_id = ? ORDER BY created_at ASC
                `).all(effectiveProductId) as any[];
            }
            
            // Determine active variant ID and selected values
            let activeVariantIds: string[] = [];
            let selectedVariantValues: Record<string, string> = {};
            let sizeVariantIds: string[] = [];
            let selectedSizeVariantId: string | null = null;

            if (assignment && assignment.variants) {
                try {
                    const variants = JSON.parse(assignment.variants);
                    
                    // Parse item.color (e.g. "Red, Motiv A")
                    // And item.personalization (e.g. "... | Rückendruck: Motiv A")
                    
                    const colorValues = item.color ? item.color.split(',').map((s: string) => s.trim()) : [];
                    
                    // CRITICAL FIX: Also check item.size!
                    // Since we hide redundant sizes from item.color in the frontend,
                    // we must explicitly include item.size here so that variant groups (e.g. "Jako Erwachsen") 
                    // are correctly identified as active when a size is selected.
                    if (item.size) {
                        colorValues.push(String(item.size).trim());
                    }
                    
                    // Also check personalization for explicit "Rückendruck: X" entries
                    if (item.personalization) {
                        const parts = item.personalization.split('|');
                        parts.forEach((part: string) => {
                            if (part.includes(':')) {
                                const [key, val] = part.split(':').map((s: string) => s.trim());
                                // If key is "Rückendruck", add value
                                if (key.includes('Rückendruck')) {
                                    colorValues.push(val);
                                }
                            }
                        });
                    }

                    const parsedVariants: Array<{ id: string, name: string, values: string[] }> = [];
                    for (const [varId, varData] of Object.entries(variants) as any) {
                        const name = typeof varData?.name === 'string' ? varData.name : '';
                        const values = typeof varData?.values === 'string'
                            ? varData.values.split(',').map((s: string) => s.trim()).filter(Boolean)
                            : [];
                        parsedVariants.push({ id: String(varId), name, values });
                    }

                    const isLikelySizeValue = (v: string) =>
                        /^\d{2,3}$/.test(v) ||
                        /^\d{2,3}\/\d{2,3}$/.test(v) ||
                        /^(XXS|XS|S|M|L|XL|XXL|3XL|4XL|5XL|6XL|7XL|8XL)$/i.test(v);

                    for (const v of parsedVariants) {
                        if (v.values.some(isLikelySizeValue)) sizeVariantIds.push(v.id);
                    }

                    if (item.size) {
                        const targetSize = String(item.size).trim();
                        const candidates = parsedVariants
                            .filter(v => sizeVariantIds.includes(v.id))
                            .filter(v => v.values.includes(targetSize));

                        if (candidates.length === 1) {
                            selectedSizeVariantId = candidates[0].id;
                        } else if (candidates.length > 1) {
                            const sizeLooksKids = /^\d{2,3}\/\d{2,3}$/.test(targetSize);
                            const sizeNum = /^\d{2,3}$/.test(targetSize) ? Number.parseInt(targetSize, 10) : NaN;

                            const prefer = (needle: string) => candidates.find(c => c.name.toLowerCase().includes(needle))?.id || null;

                            if (sizeLooksKids) {
                                selectedSizeVariantId = prefer('kinder') || prefer('kid') || prefer('youth') || prefer('junior') || prefer('erwachsen') || prefer('adult') || candidates[0].id;
                            } else if (!Number.isNaN(sizeNum) && sizeNum <= 176) {
                                selectedSizeVariantId = prefer('kinder') || prefer('kid') || prefer('youth') || prefer('junior') || prefer('erwachsen') || prefer('adult') || candidates[0].id;
                            } else {
                                selectedSizeVariantId = prefer('erwachsen') || prefer('adult') || prefer('kinder') || prefer('kid') || candidates[0].id;
                            }
                        }
                    }

                    for (const v of parsedVariants) {
                        if (v.name === item.color) activeVariantIds.push(v.id);

                        const isSizeVariant = sizeVariantIds.includes(v.id);
                        if (isSizeVariant) {
                            if (selectedSizeVariantId && v.id === selectedSizeVariantId && item.size) {
                                activeVariantIds.push(v.id);
                                selectedVariantValues[v.id] = String(item.size).trim();
                            }
                            continue;
                        }

                        const selectedValue = v.values.find(val => colorValues.includes(val));
                        if (selectedValue) {
                            activeVariantIds.push(v.id);
                            selectedVariantValues[v.id] = selectedValue;
                        }
                    }
                } catch (e) {
                    console.error('Error parsing variants:', e);
                }
            }

            // 2.1.1 Print & Vector Data
            for (const file of filesToProcess) {
                if (['print', 'vector', 'photoshop'].includes(file.type)) {
                     let isIncluded = true;

                     // Check filtering if using assigned images
                     if (useAssignments && file.variant_ids) {
                         try {
                             const allowedVariants = typeof file.variant_ids === 'string' 
                                ? JSON.parse(file.variant_ids) 
                                : file.variant_ids;
                             
                             if (allowedVariants.length > 0) {
                                 const allowedSizeVariantIds = allowedVariants.filter((id: string) => sizeVariantIds.includes(id));
                                 if (allowedSizeVariantIds.length > 0 && selectedSizeVariantId) {
                                     const match = allowedSizeVariantIds.includes(selectedSizeVariantId);
                                     if (!match) isIncluded = false;
                                 } else {
                                     const match = allowedVariants.some((id: string) => activeVariantIds.includes(id));
                                     if (!match) isIncluded = false;
                                 }
                             }
                         } catch (e) {}
                     }
                     
                     // Check Attribute Restrictions (Values)
                     if (isIncluded && useAssignments && file.attribute_restrictions) {
                         try {
                             const restrictions = typeof file.attribute_restrictions === 'string' 
                                ? JSON.parse(file.attribute_restrictions) 
                                : file.attribute_restrictions;
                             
                             if (Object.keys(restrictions).length > 0) {
                                 for (const [varId, allowedValues] of Object.entries(restrictions) as any) {
                                     // Special handling for standard variants (e.g. Size/Größe without specific Variant IDs)
                                     if (varId === 'standard') {
                                         if (item.size) {
                                             const itemSize = String(item.size).trim();
                                             // If size is restricted and selected size is NOT in the allowed list
                                             if (allowedValues && allowedValues.length > 0 && !allowedValues.includes(itemSize)) {
                                                 isIncluded = false;
                                                 break;
                                             }
                                         } else if (allowedValues && allowedValues.length > 0) {
                                             // Restriction exists but no size selected
                                             isIncluded = false;
                                             break;
                                         }
                                         continue;
                                     }

                                     // If restriction exists for this variable
                                     if (allowedValues && allowedValues.length > 0) {
                                         const selectedValue = selectedVariantValues[varId];
                                         if (selectedValue) {
                                             // If user selected a value, it MUST be in the allowed list
                                             if (!allowedValues.includes(selectedValue)) {
                                                 isIncluded = false;
                                                 break;
                                             }
                                         } else {
                                             // If user did NOT select a value for this restricted variable -> Exclude
                                             isIncluded = false;
                                             break;
                                         }
                                     }
                                 }
                             }
                         } catch (e) {
                             console.error("Error checking attribute restrictions", e);
                         }
                     }

                     // Check Size Restrictions - STRICT MODE
                     if (isIncluded && useAssignments && file.size_restrictions) {
                         try {
                             const allowedSizes = typeof file.size_restrictions === 'string'
                                 ? JSON.parse(file.size_restrictions)
                                 : file.size_restrictions;
                             if (allowedSizes.length > 0) {
                                 if (item.size) {
                                     const itemSize = String(item.size).trim();
                                     // Check if the itemSize is explicitly in the allowedSizes array
                                     const match = allowedSizes.some((s: string) => s.trim() === itemSize);
                                     if (!match) {
                                         // If strict match fails, try a relaxed match (contains/ends with) 
                                         // because sometimes sizes are formatted like "Jako Erwachsen L" but restricted to "L"
                                         // ODER umgekehrt: itemSize ist "140" und allowedSize ist "140"
                                         // ODER itemSize ist "140" und allowedSize ist "Jako Kindergrößen 140"
                                         const relaxedMatch = allowedSizes.some((s: string) => {
                                             const cleanS = s.trim().toLowerCase();
                                             const cleanItem = itemSize.toLowerCase();
                                             return cleanItem === cleanS || 
                                                    cleanItem.endsWith(` ${cleanS}`) || 
                                                    cleanItem.endsWith(`-${cleanS}`) ||
                                                    cleanS.endsWith(` ${cleanItem}`) || 
                                                    cleanS.endsWith(`-${cleanItem}`);
                                         });
                                         if (!relaxedMatch) {
                                             isIncluded = false;
                                         }
                                     }
                                 } else {
                                     isIncluded = false;
                                 }
                             }
                         } catch (e) {}
                     }

                     if (isIncluded) {
                         const existing = orderAggregatedFiles.get(file.file_url);
                         const qtyToAdd = (item.quantity || 1) * (file.quantity || 1); // Account for multiple prints per item if configured
                         
                         if (existing) {
                             existing.quantity += qtyToAdd;
                         } else {
                             orderAggregatedFiles.set(file.file_url, { 
                                 file: file, 
                                 quantity: qtyToAdd,
                                 type: file.type
                             });
                         }
                     }
                 }
            }

            // 2.1.2 Preview Image
            if (item.image) {
                const selectedPreview = filesToProcess.find(f => f.file_url === item.image);
                const previewUrl = selectedPreview ? selectedPreview.file_url : item.image;
                const previewName = selectedPreview ? (selectedPreview.file_name || 'Vorschau') : 'Vorschau';
                
                // Aggregate previews too to avoid duplicates
                const existing = orderAggregatedFiles.get(previewUrl);
                if (!existing) {
                    orderAggregatedFiles.set(previewUrl, {
                        file: { file_name: previewName, file_url: previewUrl, type: 'preview' },
                        quantity: 1, // Preview usually 1 per unique design
                        type: 'preview'
                    });
                }
            } else {
                // Legacy Fallback
                for (const file of filesToProcess) {
                    if (file.type === 'preview' || file.type === 'view') {
                         const existing = orderAggregatedFiles.get(file.file_url);
                         if (!existing) {
                             orderAggregatedFiles.set(file.file_url, {
                                 file: file,
                                 quantity: 1,
                                 type: 'preview'
                             });
                         }
                    }
                }
            }
        }
      } // End item loop

      // Insert all aggregated files
      for (const { file, quantity, type } of orderAggregatedFiles.values()) {
           insertFile.run(
              crypto.randomUUID(),
              orderId,
              shop.customer_id,
              file.file_name || 'Datei',
              file.file_url,
              type,
               'active',
               'pending',
               quantity,
               new Date().toISOString()
            );
      }
      
      // Update orders.files JSON cache
      const allLinkedFiles = db.prepare("SELECT * FROM files WHERE order_id = ?").all(orderId) as any[];
      if (allLinkedFiles.length > 0) {
          const filesJson = allLinkedFiles.map(f => ({
              name: f.name,
              url: f.path,
              type: f.type,
              quantity: f.quantity // Include quantity
          }));
          db.prepare('UPDATE orders SET files = ? WHERE id = ?').run(JSON.stringify(filesJson), orderId);
      }
    });

    transaction();

    // Post-order processing: Generate Invoice & Send Email
    // We do this AFTER transaction commits to ensure data is available
    try {
        const invoicePath = await generateInvoice(orderId);
        if (invoicePath) {
            console.log(`[Order] Invoice generated: ${invoicePath}`);
            const confirmationSent = await sendOrderConfirmation(orderId, invoicePath);
            // Tatsächlichen Versandzeitpunkt festhalten, damit die Bestellabschlussseite
            // den E-Mail-Versand nur bei Erfolg bestätigt (kein Doppelversand beim Neuladen).
            if (confirmationSent) {
                db.prepare('UPDATE orders SET confirmation_email_sent_at = ? WHERE id = ?').run(new Date().toISOString(), orderId);
            }
            try {
                const global = db.prepare("SELECT order_notification_email FROM global_shop_content WHERE id = 'main'").get() as any;
                // Betreiberbenachrichtigung: shopspezifische Adresse + globale Bestelladresse (dedupliziert).
                // Ohne eine der beiden Angaben wurde bisher stillschweigend nichts versendet.
                const recipients = Array.from(new Set(
                    `${shop?.notification_email || ''},${global?.order_notification_email || ''}`
                        .split(/[,\n;\s]+/)
                        .map(s => s.trim())
                        .filter(s => s.includes('@'))
                ));
                if (recipients.length > 0) {
                    console.log(`[Order] Sending shop notification for ${orderNumber} to: ${recipients.join(', ')}`);
                    const sent = await sendShopOrderNotification(orderId, invoicePath, recipients);
                    if (!sent) console.error(`[Order] Shop notification could not be sent to: ${recipients.join(', ')}`);
                } else {
                    console.warn(`[Order] No shop notification address configured (shop.notification_email / global order_notification_email) – notification skipped for ${orderNumber}.`);
                }
            } catch (e) {
                console.error('[Order] Failed to send internal shop notification:', e);
            }
        } else {
            console.error('[Order] Failed to generate invoice');
        }

        // Send Pickup Confirmation Email if order is pickup
        if (isPickup) {
            try {
                await sendPickupConfirmation(orderId);
                console.log(`[Order] Pickup confirmation email sent for order ${orderId}`);
            } catch (e) {
                console.error('[Order] Failed to send pickup confirmation email:', e);
            }
        }
    } catch (e) {
        console.error('[Order] Error in post-processing:', e);
    }

    res.json({ success: true, data: { id: orderId, orderNumber, successToken } });
  } catch (error: any) {
    const msg = String(error?.message || '');
    // Atomare Bestandsprüfung beim Bestellabschluss: Überverkauf verhindern (HTTP 409).
    if (msg.startsWith('OUT_OF_STOCK:')) {
        const name = msg.replace('OUT_OF_STOCK:', '').trim();
        return res.status(409).json({ success: false, error: `Aktuell ausverkauft: ${name || 'Artikel'}` });
    }
    res.status(500).json({ success: false, error: msg });
  }
});

// Admin: Get all orders for a specific shop
router.get('/:shopId/admin/orders', (req, res) => {
  try {
    const { shopId: rawShopId } = req.params;
    const shopId = resolveShopId(rawShopId);

    if (!shopId) {
        return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });
    }

    const orders = db.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY created_at DESC').all(shopId);
    res.json({ success: true, data: orders });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:shopId/admin/orders/:orderId/regenerate-order-number', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const shop = db.prepare('SELECT order_number_circle FROM shops WHERE id = ?').get(shopId) as any;
    if (!shop?.order_number_circle) return res.status(400).json({ success: false, error: 'Für diesen Shop ist kein Bestellnummernkreis konfiguriert.' });

    const existing = db.prepare('SELECT id, shop_id, order_number, invoice_path FROM orders WHERE id = ?').get(orderId) as any;
    if (!existing) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });
    if (String(existing.shop_id) !== String(shopId)) return res.status(403).json({ success: false, error: 'Bestellung gehört nicht zu diesem Shop.' });

    let newOrderNumber = '';
    const oldInvoicePath = existing.invoice_path ? String(existing.invoice_path) : null;

    const tx = db.transaction(() => {
      const year = new Date().getFullYear().toString();

      for (let attempt = 0; attempt < 10; attempt++) {
        let usedNr: number | null = null;

        try {
          const row = db.prepare(`
            UPDATE shops
            SET next_order_number = COALESCE(next_order_number, 1) + 1
            WHERE id = ?
            RETURNING (next_order_number - 1) AS used_nr
          `).get(shopId) as any;
          usedNr = Number(row?.used_nr);
        } catch {
          for (let i = 0; i < 25; i++) {
            const current = db.prepare('SELECT next_order_number FROM shops WHERE id = ?').get(shopId) as any;
            const currentNr = Number.isFinite(Number(current?.next_order_number)) ? Number(current.next_order_number) : 1;
            if (current?.next_order_number === null || current?.next_order_number === undefined) {
              const r = db.prepare('UPDATE shops SET next_order_number = ? WHERE id = ? AND next_order_number IS NULL').run(currentNr + 1, shopId);
              if (r.changes) { usedNr = currentNr; break; }
            } else {
              const r = db.prepare('UPDATE shops SET next_order_number = ? WHERE id = ? AND next_order_number = ?').run(currentNr + 1, shopId, currentNr);
              if (r.changes) { usedNr = currentNr; break; }
            }
          }
        }

        if (!Number.isFinite(Number(usedNr))) throw new Error('Failed to allocate order number');

        const candidate = String(shop.order_number_circle).replace('{YEAR}', year).replace('{NR}', String(usedNr));

        try {
          db.prepare(`
            UPDATE orders
            SET order_number = ?, title = ?, invoice_number = NULL, invoice_date = NULL, invoice_path = NULL
            WHERE id = ?
          `).run(candidate, `Shop Bestellung ${candidate}`, orderId);

          db.prepare('UPDATE shop_donations SET order_number = ? WHERE order_id = ?').run(candidate, orderId);
          newOrderNumber = candidate;
          return;
        } catch (e: any) {
          const msg = String(e?.message || '');
          if (msg.toLowerCase().includes('unique')) continue;
          throw e;
        }
      }

      throw new Error('Could not generate a unique order number');
    });

    tx();

    if (oldInvoicePath) {
      const p = path.join(DATA_DIR, 'invoices', oldInvoicePath);
      try { if (await fs.pathExists(p)) await fs.remove(p); } catch {}
    }

    const invoicePath = await generateInvoice(orderId);

    res.json({ success: true, data: { orderId, orderNumber: newOrderNumber, invoicePath } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:shopId/admin/orders/:orderId/set-order-number', async (req, res) => {
  try {
    const { shopId: rawShopId, orderId } = req.params;
    const shopId = resolveShopId(rawShopId);
    if (!shopId) return res.status(404).json({ success: false, error: 'Shop nicht gefunden.' });

    const newOrderNumber = String(req.body?.orderNumber || '').trim();
    if (!newOrderNumber) return res.status(400).json({ success: false, error: 'orderNumber ist erforderlich.' });

    const existing = db.prepare('SELECT id, shop_id, order_number, invoice_path FROM orders WHERE id = ?').get(orderId) as any;
    if (!existing) return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });
    if (String(existing.shop_id) !== String(shopId)) return res.status(403).json({ success: false, error: 'Bestellung gehört nicht zu diesem Shop.' });

    const conflict = db.prepare('SELECT id FROM orders WHERE order_number = ? AND id <> ?').get(newOrderNumber, orderId) as any;
    if (conflict) return res.status(409).json({ success: false, error: 'Diese Bestellnummer ist bereits vergeben.' });

    const oldInvoicePath = existing.invoice_path ? String(existing.invoice_path) : null;

    db.prepare(`
      UPDATE orders
      SET order_number = ?, title = ?, invoice_number = NULL, invoice_date = NULL, invoice_path = NULL
      WHERE id = ?
    `).run(newOrderNumber, `Shop Bestellung ${newOrderNumber}`, orderId);

    db.prepare('UPDATE shop_donations SET order_number = ? WHERE order_id = ?').run(newOrderNumber, orderId);

    if (oldInvoicePath) {
      const p = path.join(DATA_DIR, 'invoices', oldInvoicePath);
      try { if (await fs.pathExists(p)) await fs.remove(p); } catch {}
    }

    const invoicePath = await generateInvoice(orderId);
    res.json({ success: true, data: { orderId, orderNumber: newOrderNumber, invoicePath } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Update order status
router.put('/:shopId/admin/orders/:orderId/status', async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, payment_status } = req.body;

    if (!status && !payment_status) {
        return res.status(400).json({ success: false, error: 'Status oder Zahlstatus ist erforderlich.' });
    }

    const before = db.prepare('SELECT status, payment_status FROM orders WHERE id = ?').get(orderId) as { status: string; payment_status: string } | undefined;
    if (!before) {
        return res.status(404).json({ success: false, error: 'Bestellung nicht gefunden.' });
    }

    if (status) {
        db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, orderId);
    }

    if (payment_status) {
        db.prepare('UPDATE orders SET payment_status = ? WHERE id = ?').run(payment_status, orderId);

        // Auto-activate order if paid
        if (payment_status === 'paid' || payment_status === 'completed') {
             const currentStatus = db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as { status: string };
             if (currentStatus && currentStatus.status === 'pending_payment') {
                 db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('active', orderId);
             }
        }
    }

    // Produktionsstart-Mail: NUR wenn der Bearbeitungsstatus explizit auf
    // 'active' ("In Bearbeitung") gesetzt wird. Der Zahlstatus allein – auch wenn er
    // die Bestellung automatisch aktiviert – gilt NICHT als Produktionsstart.
    // Über orders.production_start_email_sent_at wird sichergestellt, dass genau
    // einmal versendet wird (kein Doppelversand bei wiederholtem/anschließendem Speichern).
    let productionMailSent = false;
    let productionMailNote = 'nicht ausgelöst (kein Bearbeitungsstatus "active" gesetzt)';
    if (status === 'active') {
        const flag = db.prepare('SELECT production_start_email_sent_at FROM orders WHERE id = ?').get(orderId) as { production_start_email_sent_at: string | null } | undefined;
        if (flag?.production_start_email_sent_at) {
            productionMailNote = `übersprungen (bereits versendet am ${flag.production_start_email_sent_at})`;
        } else {
            productionMailSent = await sendOrderProductionStarted(orderId);
            if (productionMailSent) {
                const sentAt = new Date().toISOString();
                db.prepare('UPDATE orders SET production_start_email_sent_at = ? WHERE id = ?').run(sentAt, orderId);
                productionMailNote = `versendet am ${sentAt}`;
            } else {
                productionMailNote = 'Versand fehlgeschlagen oder kein Empfänger (nicht markiert – erneuter Versuch bei nächstem Speichern möglich)';
            }
        }
    }

    // Statusabhängige Mails: Zahlungsbestätigung, Bestellabschluss, Stornierung,
    // Rückerstattung. Jede wird genau einmal versendet (Dedup über *_email_sent_at),
    // damit wiederholte Status-/Zahlungsupdates keine Doppel-Mails erzeugen.
    const sendOnce = async (flagColumn: string, sender: () => Promise<boolean>): Promise<string> => {
        const row = db.prepare(`SELECT ${flagColumn} AS flag FROM orders WHERE id = ?`).get(orderId) as { flag: string | null } | undefined;
        if (row?.flag) return `übersprungen (bereits versendet am ${row.flag})`;
        const ok = await sender();
        if (ok) {
            const at = new Date().toISOString();
            db.prepare(`UPDATE orders SET ${flagColumn} = ? WHERE id = ?`).run(at, orderId);
            return `versendet am ${at}`;
        }
        return 'Versand fehlgeschlagen oder kein Empfänger (nicht markiert – erneuter Versuch möglich)';
    };

    const paidNow = payment_status === 'paid' || payment_status === 'completed';
    const wasPaid = before.payment_status === 'paid' || before.payment_status === 'completed';

    let paymentMailNote = 'nicht ausgelöst';
    if (paidNow && !wasPaid) {
        paymentMailNote = await sendOnce('payment_confirmation_email_sent_at', () => sendPaymentConfirmation(orderId));
    }

    let completionMailNote = 'nicht ausgelöst';
    if (status === 'completed') {
        completionMailNote = await sendOnce('completion_email_sent_at', () => sendOrderCompleted(orderId));
    }

    let cancelMailNote = 'nicht ausgelöst';
    if (status === 'cancelled') {
        cancelMailNote = await sendOnce('cancellation_email_sent_at', () => sendOrderCancelled(orderId));
    }

    let refundMailNote = 'nicht ausgelöst';
    if (payment_status === 'refunded' && before.payment_status !== 'refunded') {
        refundMailNote = await sendOnce('refund_email_sent_at', () => sendOrderRefunded(orderId));
    }

    console.log(
        `[OrderStatus] Bestellung ${orderId}: status="${status ?? '-'}" (vorher "${before.status}"), ` +
        `payment_status="${payment_status ?? '-'}" (vorher "${before.payment_status}") → Produktionsstart-Mail: ${productionMailNote}; ` +
        `Zahlungsbestätigung: ${paymentMailNote}; Bestellabschluss: ${completionMailNote}; ` +
        `Stornierung: ${cancelMailNote}; Rückerstattung: ${refundMailNote}`
    );

    res.json({ success: true, productionMailSent });
  } catch (error: any) {
    console.error(`[OrderStatus] Fehler beim Aktualisieren von Bestellung ${req.params.orderId}:`, error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Delete an order
router.delete('/:shopId/admin/orders/:orderId', (req, res) => {
  try {
    const { orderId } = req.params;
    
    // Delete order items first
    db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
    
    // Delete associated files
    db.prepare('DELETE FROM files WHERE order_id = ?').run(orderId);
    
    // Delete the order itself
    db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
    
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Admin: Delete a customer
router.delete('/:shopId/admin/:customerId', (req, res) => {
  try {
    const { customerId } = req.params;
    db.prepare('DELETE FROM shop_customers WHERE id = ?').run(customerId);
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
