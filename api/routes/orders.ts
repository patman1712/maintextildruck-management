import { Router, type Request, type Response } from 'express';
import db, { DATA_DIR } from '../db.js';
import { generateInvoice } from '../services/invoice.js';
import { generateOrderConfirmationBuffer } from '../services/orderConfirmation.js';
import { sendOrderConfirmation } from '../services/email.js';
import path from 'path';
import fs from 'fs-extra';

const router = Router();

// Schema-Check & statische Statements nur EINMAL beim Start kompilieren
// (zuvor lief PRAGMA table_info + prepare bei JEDEM /api/orders-Request).
const DTF_JOBS_HAS_CREATED_AT = (db.prepare('PRAGMA table_info(dtf_jobs)').all() as any[])
  .some((col: any) => col.name === 'created_at');
const DTF_JOBS_SELECT = db.prepare(`SELECT id${DTF_JOBS_HAS_CREATED_AT ? ', created_at' : ''}, order_ids_json FROM dtf_jobs`);
const DTF_FILES_SELECT = db.prepare(`
  SELECT order_id, MIN(created_at) as first_date
  FROM files
  WHERE order_id IS NOT NULL
    AND (type = 'dtf' OR type = 'print')
    AND COALESCE(print_status, 'pending') IN ('ordered', 'completed')
  GROUP BY order_id
`);
const ORDER_SET_DTF_PRINTED = db.prepare('UPDATE orders SET dtf_printed_at = ? WHERE id = ? AND dtf_printed_at IS NULL');
const ORDER_RESET_DTF_PRINTED = db.prepare('UPDATE orders SET dtf_printed_at = NULL WHERE id = ?');

// Vorkasse-/Überweisungsaufträge gelten erst nach Zahlungseingang als bezahlt.
const isVorkasseUnpaidRow = (row: { payment_method?: string | null; payment_status?: string | null }) => {
  const method = String(row?.payment_method || '').toLowerCase().trim();
  const isVorkasse = method === 'vorkasse' || method === 'advance' || method === 'bank_transfer'
    || method === 'überweisung' || method === 'uberweisung'
    || method.includes('vorkass') || method.includes('uberweis') || method.includes('bank');
  if (!isVorkasse) return false;
  const status = String(row?.payment_status || '').toLowerCase().trim();
  return !(status === 'paid' || status === 'completed');
};

// Ware und Druckdaten dürfen erst nach Kundenfreigabe UND Zahlungseingang bestellt werden.
const orderBlocksPurchasing = (orderId: string) => {
  const order = db.prepare('SELECT approval_token, approval_status, payment_method, payment_status FROM orders WHERE id = ?').get(orderId) as any;
  if (!order) return false;
  if (order.approval_token && order.approval_status !== 'approved') return true;
  return isVorkasseUnpaidRow(order);
};

// GET all orders
router.get('/', (req: Request, res: Response) => {
  const includeDeleted = String((req.query as any)?.includeDeleted || '') === 'true';
  const onlyTrash = String((req.query as any)?.trash || '') === 'true';
  const where =
    includeDeleted ? '' :
    onlyTrash ? 'WHERE deleted_at IS NOT NULL' :
    'WHERE deleted_at IS NULL';
  const orderBy =
    onlyTrash ? 'ORDER BY deleted_at DESC, created_at DESC' :
    'ORDER BY created_at DESC';

  const stmt = db.prepare(`SELECT * FROM orders ${where} ${orderBy}`);
  const rows = stmt.all();
  
  const safeJsonParse = (raw: any, fallback: any): any => {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) {
      console.error('JSON parse failed for orders column:', String(raw).slice(0, 80), e);
      return fallback;
    }
  };

  // ======================================================
  // 🔥 DTF PRINTED AT LIVE FALLBACK (ROOT CAUSE FIX!)
  // Problem: Aufträge hatten dtf_printed_at NULL, obwohl DTF-Dateien oder DTF-Jobs existieren!
  // => Live berechnen + in DB persistieren, damit nächstes Mal schnell!
  // ======================================================
  try {
    // --- Quelle 1: dtf_jobs.order_ids_json (Bögen generiert) ---
    const jobs = DTF_JOBS_SELECT.all() as any[];
    const jobOrderTs: Record<string, string> = {};
    for (const job of jobs) {
      let jobTs = DTF_JOBS_HAS_CREATED_AT ? job.created_at : null;
      if (!jobTs) {
        const m = /(\d{10})/.exec(job.id || '');
        jobTs = m ? new Date(Number(m[1]) * 1000).toISOString() : new Date().toISOString();
      }
      let orderIds: string[] = [];
      try { orderIds = JSON.parse(job.order_ids_json || '[]'); } catch {}
      if (!Array.isArray(orderIds)) continue;
      for (const orderId of orderIds) {
        if (!orderId) continue;
        // Nimm das NEUESTE Datum, falls mehrere Jobs für einen Auftrag
        if (!jobOrderTs[orderId] || new Date(jobTs).getTime() > new Date(jobOrderTs[orderId]).getTime()) {
          jobOrderTs[orderId] = jobTs;
        }
      }
    }

    // --- Quelle 2: files.order_id (Direkt im Auftrag hochgeladene DTF/Druckdateien!) ---
    // ⚠️ WICHTIG: NUR Dateien mit print_status = 'ordered' oder 'completed' zählen!
    //            Pending Dateien (rotes Symbol) = noch NICHT gedruckt!
    const fileOrderTs: Record<string, string> = {};
    try {
      const fileRows = DTF_FILES_SELECT.all() as any[];
      for (const fr of fileRows) {
        if (fr.order_id && fr.first_date) fileOrderTs[fr.order_id] = fr.first_date;
      }
    } catch (fileErr) { /* ignorieren falls Tabelle fehlt */ }

    // --- Zusatzquelle 3: orders.files JSON (Alte Dateien direkt im JSON!) ---
    // ⚠️ AUCH HIER: NUR wenn mindestens eine Datei mit status='ordered' vorhanden ist!
    const jsonFileOrderTs: Record<string, string> = {};

    // --- Jetzt: NULL Orders berechnen + bulk update! ---
    const updateStmt = ORDER_SET_DTF_PRINTED;
    const orderIdsToUpdate: Array<[string, string]> = [];
    // --- 🔥 ZUSATZ: Bereits falsch gesetzte dtf_printed_at (alte Retro-Fills) WIEDER RÜCKGÄNGIG machen!
    //    Wenn eine Order aktuell ein dtf_printed_at hat, aber
    //    KEIN dtf_job referenziert UND KEINE ordered/completed Druckdatei hat → auf NULL setzen!
    const resetStmt = ORDER_RESET_DTF_PRINTED;
    const orderIdsToReset: string[] = [];

    const orders = rows.map((row: any) => {
      let printedAt = row.dtf_printed_at;

      // Wenn NULL, dann Fallback prüfen!
      if (printedAt === null || printedAt === undefined) {
        // Fallback A: dtf_jobs
        if (jobOrderTs[row.id]) {
          printedAt = jobOrderTs[row.id];
        }
        // Fallback B: files Tabelle
        if (!printedAt && fileOrderTs[row.id]) {
          printedAt = fileOrderTs[row.id];
        }
        // Fallback C: orders.files JSON nach dtf/print durchsuchen
        // ⚠️ AUSSCHLIESSLICH wenn mindestens eine Datei mit status='ordered'/'completed' drin ist!
        if (!printedAt) {
          try {
            const embedded = safeJsonParse(row.files, []);
            if (Array.isArray(embedded) && embedded.length > 0) {
              const hasDtfFile = embedded.some((f: any) => {
                const t = String(f?.type || '').toLowerCase();
                const fs = String(f?.status || f?.print_status || 'pending').toLowerCase();
                const isDtfOrPrint = t === 'dtf' || t === 'print' || f?.name?.toLowerCase?.().includes('dtf');
                const isOrderedOrDone = fs === 'ordered' || fs === 'completed';
                return isDtfOrPrint && isOrderedOrDone;
              });
              if (hasDtfFile) {
                printedAt = row.created_at || new Date().toISOString();
                jsonFileOrderTs[row.id] = printedAt;
              }
            }
          } catch {}
        }

        // Gefunden! Für bulk update vormerken
        if (printedAt) orderIdsToUpdate.push([printedAt, row.id]);
      } else {
        // ✅ printedAt war bereits in DB gesetzt (nicht NULL) → JETZT PRÜFEN: Ist das überhaupt gerechtfertigt?
        // Wenn: KEIN dtf_job für diese Order existiert
        // UND: Keine Datei in files Tabelle mit ordered/completed
        // UND: Keine Datei im orders.files JSON mit ordered/completed status
        // → DANN: Falsch-positiv! Zurücksetzen auf NULL (User sieht rotes Symbol → KEIN "GEDRUCKT"-Label!)
        const hasJob = !!jobOrderTs[row.id];
        const hasOrderedFile = !!fileOrderTs[row.id];
        let hasOrderedJsonFile = false;
        try {
          const embedded = safeJsonParse(row.files, []);
          if (Array.isArray(embedded)) {
            hasOrderedJsonFile = embedded.some((f: any) => {
              const t = String(f?.type || '').toLowerCase();
              const fs = String(f?.status || f?.print_status || 'pending').toLowerCase();
              const isDtfOrPrint = t === 'dtf' || t === 'print' || String(f?.name || '').toLowerCase().includes('dtf');
              const isOrderedOrDone = fs === 'ordered' || fs === 'completed';
              return isDtfOrPrint && isOrderedOrDone;
            });
          }
        } catch {}
        if (!hasJob && !hasOrderedFile && !hasOrderedJsonFile) {
          printedAt = null;
          orderIdsToReset.push(row.id);
        }
      }

      return {
        id: row.id,
        title: row.title,
        orderNumber: row.order_number,
        customerId: row.customer_id,
        customer_name: row.customer_name,
        customer_contact_person: row.customer_contact_person,
        customer_email: row.customer_email,
        customer_phone: row.customer_phone,
        customer_address: row.customer_address,
        deadline: row.deadline,
        status: row.status,
        orderType: row.order_type || 'standard',
        processing: !!row.processing,
        produced: !!row.produced,
        productionStatus: row.production_status,
        invoiced: !!row.invoiced,
        invoicedAt: row.invoiced_at,
        invoicedBy: row.invoiced_by,
        manualInvoiceReference: row.manual_invoice_reference,
        manualInvoiceNote: row.manual_invoice_note,
        deletedAt: row.deleted_at,
        deletedBy: row.deleted_by,
        printStatus: row.print_status,
        description: row.description,
        sampleItems: safeJsonParse(row.sample_items, []),
        employees: safeJsonParse(row.employees, []),
        files: safeJsonParse(row.files, []),
        created_at: row.created_at,
        approvalStatus: row.approval_status,
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
        rejectionReason: row.rejection_reason,
        approvalToken: row.approval_token,
        approvalComment: row.approval_comment,
        shopwareOrderId: row.shopware_order_id,
        shopId: row.shop_id,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        // --- Pickup + DTF Druck-Felder (NEU! dtf_printed_at garantiert jetzt NICHT NULL wenn Dateien da!) ---
        shipping_method: row.shipping_method || 'dhl',
        pickup_code: row.pickup_code,
        pickup_compartment: row.pickup_compartment,
        pickup_status: row.pickup_status,
        dtf_printed_at: printedAt || null,
        printCosts: safeJsonParse(row.print_costs, []),
        steps: safeJsonParse(row.steps, { processing: !!row.processing, produced: !!row.produced, invoiced: !!row.invoiced })
      };
    });

    // Bulk persistieren (damit nächstes Mal direkt da, Live-Berechnung beim 1. Request reicht!)
    if (orderIdsToUpdate.length > 0 || orderIdsToReset.length > 0) {
      const tx = db.transaction(() => {
        for (const [ts, id] of orderIdsToUpdate) updateStmt.run(ts, id);
        for (const rid of orderIdsToReset) resetStmt.run(rid);
      });
      tx();
      console.log(
        `DTF Live Fallback (orders GET): ` +
        `${orderIdsToUpdate.length} Orders NEU mit dtf_printed_at befüllt + ` +
        `${orderIdsToReset.length} Orders ZURÜCKGESETZT (falsch-positiv ohne ordered-Druckdateien!)`
      );
    }

    res.json({ success: true, data: orders });
  } catch (bigErr: any) {
    console.error('DTF Live Fallback Fehler (unschädlich, fallback to raw orders):', bigErr);
    const orders = rows.map((row: any) => ({
      id: row.id,
      title: row.title,
      orderNumber: row.order_number,
      customerId: row.customer_id,
      customer_name: row.customer_name,
      customer_contact_person: row.customer_contact_person,
      customer_email: row.customer_email,
      customer_phone: row.customer_phone,
      customer_address: row.customer_address,
      deadline: row.deadline,
      status: row.status,
      orderType: row.order_type || 'standard',
      processing: !!row.processing,
      produced: !!row.produced,
      productionStatus: row.production_status,
      invoiced: !!row.invoiced,
      invoicedAt: row.invoiced_at,
      invoicedBy: row.invoiced_by,
      manualInvoiceReference: row.manual_invoice_reference,
      manualInvoiceNote: row.manual_invoice_note,
      deletedAt: row.deleted_at,
      deletedBy: row.deleted_by,
      printStatus: row.print_status,
      description: row.description,
      sampleItems: safeJsonParse(row.sample_items, []),
      employees: safeJsonParse(row.employees, []),
      files: safeJsonParse(row.files, []),
      created_at: row.created_at,
      approvalStatus: row.approval_status,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at,
      rejectionReason: row.rejection_reason,
      approvalToken: row.approval_token,
      approvalComment: row.approval_comment,
      shopwareOrderId: row.shopware_order_id,
      shopId: row.shop_id,
      paymentMethod: row.payment_method,
      paymentStatus: row.payment_status,
      shipping_method: row.shipping_method || 'dhl',
      pickup_code: row.pickup_code,
      pickup_compartment: row.pickup_compartment,
      pickup_status: row.pickup_status,
      dtf_printed_at: row.dtf_printed_at,
      printCosts: safeJsonParse(row.print_costs, []),
      steps: safeJsonParse(row.steps, { processing: !!row.processing, produced: !!row.produced, invoiced: !!row.invoiced })
    }));
    res.json({ success: true, data: orders });
  }
});

router.post('/:id/restore', (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT id FROM orders WHERE id = ?').get(id) as any;
  if (!existing) return res.status(404).json({ success: false, error: 'Order not found' });
  db.prepare('UPDATE orders SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(id);
  res.json({ success: true, message: 'Order restored' });
});

router.delete('/trash/empty', (req: Request, res: Response) => {
  try {
    const deletedOrders = db.prepare('SELECT id FROM orders WHERE deleted_at IS NOT NULL').all() as any[];
    const ids = deletedOrders.map(o => o.id).filter(Boolean);

    const unlinkFiles = db.prepare('UPDATE files SET order_id = NULL WHERE order_id = ?');
    const deleteOrderItems = db.prepare('DELETE FROM order_items WHERE order_id = ?');
    const deleteOrder = db.prepare('DELETE FROM orders WHERE id = ?');

    const run = db.transaction(() => {
      for (const id of ids) {
        unlinkFiles.run(id);
        deleteOrderItems.run(id);
        deleteOrder.run(id);
      }
    });
    run();

    res.json({ success: true, deletedCount: ids.length });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to empty trash' });
  }
});

router.get('/invoice/:orderNumber', async (req: Request, res: Response) => {
  try {
    const { orderNumber } = req.params;
    const regenerate = String(req.query?.regenerate || '') === 'true';

    const row = db.prepare('SELECT id, invoice_path, invoice_number FROM orders WHERE order_number = ?').get(orderNumber) as any;
    if (!row) return res.status(404).json({ success: false, error: 'Order not found' });

    if (regenerate || !row.invoice_path) {
      const invoicePath = await generateInvoice(row.id);
      if (!invoicePath) return res.status(500).json({ success: false, error: 'Invoice generation failed' });
    }

    const order = db.prepare('SELECT invoice_path, invoice_number FROM orders WHERE id = ?').get(row.id) as any;
    if (!order?.invoice_path) return res.status(404).json({ success: false, error: 'Rechnung nicht gefunden.' });

    const filePath = path.join(DATA_DIR, 'invoices', order.invoice_path);
    if (!fs.existsSync(filePath)) {
      const invoicePath = await generateInvoice(row.id);
      if (!invoicePath) return res.status(500).json({ success: false, error: 'Invoice generation failed' });
    }

    const order2 = db.prepare('SELECT invoice_path, invoice_number FROM orders WHERE id = ?').get(row.id) as any;
    const filePath2 = path.join(DATA_DIR, 'invoices', order2.invoice_path);
    if (!fs.existsSync(filePath2)) return res.status(404).json({ success: false, error: 'Rechnungsdatei nicht gefunden.' });

    res.download(filePath2, `Rechnung_${order2.invoice_number || orderNumber}.pdf`);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/regenerate-invoice/:orderNumber', async (req: Request, res: Response) => {
  try {
    const { orderNumber } = req.params;
    const order = db.prepare('SELECT id FROM orders WHERE order_number = ?').get(orderNumber) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });

    const invoicePath = await generateInvoice(order.id);
    if (!invoicePath) return res.status(500).json({ success: false, error: 'Invoice generation failed' });

    res.json({ success: true, data: { orderId: order.id } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/regenerate-invoice', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const order = db.prepare('SELECT id FROM orders WHERE id = ?').get(id) as any;
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });

    const invoicePath = await generateInvoice(id);
    if (!invoicePath) return res.status(500).json({ success: false, error: 'Invoice generation failed' });

    res.json({ success: true, data: { orderId: id } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST new order
router.post('/', async (req: Request, res: Response) => {
  const { 
    id, title, order_number, customer_id, customer_name, customer_email, customer_phone, customer_address, customer_contact_person, 
    deadline, status, order_type, processing, produced, production_status, invoiced, print_status, description, sample_items, employees, files, shop_id,
    shipping_method, pickup_code, pickup_compartment, pickup_status, dtf_printed_at, print_costs
  } = req.body;

  console.log('Received order payload:', req.body);
  
  try {
    // Robuste Default-Werte für NOT NULL Spalten
    const today = new Date().toISOString().split('T')[0];
    const safeDeadline = (typeof deadline === 'string' && deadline.trim().length > 0) ? deadline.trim() : today;
    const safeTitle = (typeof title === 'string' && title.trim().length > 0) ? title.trim() : 'Auftrag';
    const safeCustomerName = (typeof customer_name === 'string' && customer_name.trim().length > 0) ? customer_name.trim() : 'Unbekannter Kunde';
    const safeStatus = (typeof status === 'string' && status.trim().length > 0) ? status.trim() : 'active';
    const safeOrderType = (typeof order_type === 'string' && order_type.trim().length > 0) ? order_type.trim() : 'standard';
    const safeId = (typeof id === 'string' && id.trim().length > 0) ? id.trim() : Math.random().toString(36).substr(2, 9);
    const isPickup = String(shipping_method || 'dhl').trim().toLowerCase() === 'pickup';
    const safeShippingMethod = isPickup ? 'pickup' : (String(shipping_method || 'dhl').trim() || 'dhl');
    const safePickupStatus = isPickup ? (String(pickup_status || 'pending').trim() || 'pending') : null;

    const stmt = db.prepare(`
      INSERT INTO orders (
        id, title, order_number, customer_id, customer_name, customer_email, customer_phone, customer_address, customer_contact_person,
        deadline, status, order_type, processing, produced, production_status, invoiced, print_status, description, sample_items, employees, files, shop_id,
        shipping_method, pickup_code, pickup_compartment, pickup_status, dtf_printed_at, print_costs
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      safeId, safeTitle, order_number || null, customer_id || null, safeCustomerName, customer_email || null, customer_phone || null, customer_address || null, customer_contact_person || null,
      safeDeadline, safeStatus, safeOrderType, processing ? 1 : 0, produced ? 1 : 0, production_status || null, invoiced ? 1 : 0, 
      print_status || 'pending',
      description || null, JSON.stringify(sample_items || []), JSON.stringify(employees || []), JSON.stringify(files || []), shop_id || null,
      safeShippingMethod,
      pickup_code || null,
      pickup_compartment || null,
      safePickupStatus,
      dtf_printed_at || null,
      JSON.stringify(print_costs || [])
    );
    
    // Also save files to the dedicated 'files' table for independent persistence
    if (files && Array.isArray(files)) {
      const checkFile = db.prepare('SELECT id, type FROM files WHERE path = ?');
      const insertFile = db.prepare(`
        INSERT INTO files (id, customer_id, order_id, name, original_name, path, type, thumbnail, quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      
      files.forEach((file: any) => {
        if (file.url) {
          try {
            const existing = checkFile.get(file.url);
            if (!existing) {
              const fileId = Math.random().toString(36).substr(2, 9);
              const thumb = file.thumbnail || file.thumbnail_url || file.thumbnailUrl || null;
              const fileType = typeof file.type === 'string' && file.type.trim() ? file.type.trim() : 'unknown';
              insertFile.run(
                fileId, 
                customer_id || null, 
                id, 
                file.customName || file.name || 'Unbenannt', 
                file.name || 'Unbenannt', 
                file.url, 
                fileType,
                thumb,
                file.quantity || 1
              );
            } else {
              const incomingType = typeof file.type === 'string' && file.type.trim() ? file.type.trim() : '';
              const existingType = typeof (existing as any)?.type === 'string' ? String((existing as any).type).trim() : '';
              if (incomingType && (!existingType || existingType === 'unknown')) {
                db.prepare('UPDATE files SET type = ? WHERE id = ?').run(incomingType, (existing as any).id);
              }
            }
          } catch (e) {
            console.error('Error inserting file in orders POST:', e);
          }
        }
      });
    }

    console.log('Order added successfully:', id);

    res.json({ success: true, message: 'Order added' });
  } catch (error) {
    console.error('Error adding order to database:', error);
    res.status(500).json({ success: false, error: 'Failed to add order', details: error.message });
  }
});

// PUT update order
router.put('/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  const updates = req.body;
  console.log(`PUT /orders/${id} updates:`, Object.keys(updates));
  if (updates.files) console.log(`PUT /orders/${id} files count:`, updates.files.length);
  
  const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Order not found' });
  }

  // Construct dynamic update query
  const fields = [];
  const values = [];

  if (updates.title !== undefined) { fields.push('title = ?'); values.push(updates.title); }
  if (updates.order_number !== undefined) { fields.push('order_number = ?'); values.push(updates.order_number); }
  if (updates.customer_id !== undefined) { fields.push('customer_id = ?'); values.push(updates.customer_id); }
  if (updates.customer_name !== undefined) { fields.push('customer_name = ?'); values.push(updates.customer_name); }
  if (updates.customer_email !== undefined) { fields.push('customer_email = ?'); values.push(updates.customer_email); }
  if (updates.customer_phone !== undefined) { fields.push('customer_phone = ?'); values.push(updates.customer_phone); }
  if (updates.customer_address !== undefined) { fields.push('customer_address = ?'); values.push(updates.customer_address); }
  if (updates.customer_contact_person !== undefined) { fields.push('customer_contact_person = ?'); values.push(updates.customer_contact_person); }
  if (updates.deadline !== undefined) { fields.push('deadline = ?'); values.push(updates.deadline); }
  if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
  if (updates.order_type !== undefined) { fields.push('order_type = ?'); values.push(updates.order_type); }
  if (updates.processing !== undefined) { fields.push('processing = ?'); values.push(updates.processing ? 1 : 0); }
  if (updates.produced !== undefined) { fields.push('produced = ?'); values.push(updates.produced ? 1 : 0); }
  if (updates.production_status !== undefined) { fields.push('production_status = ?'); values.push(updates.production_status); }
  if (updates.invoiced !== undefined) { fields.push('invoiced = ?'); values.push(updates.invoiced ? 1 : 0); }
  if (updates.invoiced_at !== undefined) { fields.push('invoiced_at = ?'); values.push(updates.invoiced_at); }
  if (updates.invoiced_by !== undefined) { fields.push('invoiced_by = ?'); values.push(updates.invoiced_by); }
  if (updates.manual_invoice_reference !== undefined) { fields.push('manual_invoice_reference = ?'); values.push(updates.manual_invoice_reference); }
  if (updates.manual_invoice_note !== undefined) { fields.push('manual_invoice_note = ?'); values.push(updates.manual_invoice_note); }
  if (updates.print_status !== undefined) { fields.push('print_status = ?'); values.push(updates.print_status); }
  if (updates.description !== undefined) { fields.push('description = ?'); values.push(updates.description); }
  if (updates.sample_items !== undefined) { fields.push('sample_items = ?'); values.push(JSON.stringify(updates.sample_items)); }
  if (updates.employees !== undefined) { fields.push('employees = ?'); values.push(JSON.stringify(updates.employees)); }
  if (updates.files !== undefined) { fields.push('files = ?'); values.push(JSON.stringify(updates.files)); }

  if (updates.dtf_printed_at !== undefined) {
    const existingVal = existing.dtf_printed_at;
    const incomingVal = updates.dtf_printed_at;
    const finalVal = existingVal ? (incomingVal || existingVal) : incomingVal;
    if (finalVal) { fields.push('dtf_printed_at = ?'); values.push(finalVal); }
  }
  if (updates.shipping_method !== undefined) { fields.push('shipping_method = ?'); values.push(updates.shipping_method || 'dhl'); }
  if (updates.pickup_code !== undefined) { fields.push('pickup_code = ?'); values.push(updates.pickup_code || null); }
  if (updates.pickup_compartment !== undefined) { fields.push('pickup_compartment = ?'); values.push(updates.pickup_compartment || null); }
  if (updates.pickup_status !== undefined) { fields.push('pickup_status = ?'); values.push(updates.pickup_status || null); }
  if (updates.print_costs !== undefined) { fields.push('print_costs = ?'); values.push(JSON.stringify(updates.print_costs || [])); }

  // Check if invoice needs to be generated (if invoiced flag changed to true)
  const shouldGenerateInvoice = updates.invoiced === true && !existing.invoiced;

  if (fields.length > 0) {
      values.push(id);
      const stmt = db.prepare(`UPDATE orders SET ${fields.join(', ')} WHERE id = ?`);
      stmt.run(...values);
  }

  // Handle Invoice Generation & Email
  const isOnlineOrder = !!existing.shop_customer_id || !!existing.shopware_order_id;
  if (shouldGenerateInvoice && isOnlineOrder) {
      try {
          console.log(`Generating invoice for order ${id}...`);
          const invoicePath = await generateInvoice(id);
          if (invoicePath) {
              console.log(`Invoice generated at: ${invoicePath}`);
              
              // Send Email with Invoice
              console.log(`Sending invoice email to customer...`);
              const emailSent = await sendOrderConfirmation(id, invoicePath);
              if (emailSent) {
                  console.log('Invoice email sent successfully.');
              } else {
                  console.warn('Failed to send invoice email.');
              }
          }
      } catch (e) {
          console.error('Error in invoice workflow:', e);
      }
  }

  // Also update files table if files are in the update payload
  if (updates.files && Array.isArray(updates.files)) {
    const checkFile = db.prepare('SELECT id, type FROM files WHERE path = ?');
    const insertFile = db.prepare(`
      INSERT INTO files (id, customer_id, order_id, name, original_name, path, type, thumbnail, status, print_status, quantity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    updates.files.forEach((file: any) => {
      if (file.url) {
        try {
          const existingFile = checkFile.get(file.url) as any;
          const thumb = file.thumbnail || file.thumbnail_url || file.thumbnailUrl || null;
          if (!existingFile) {
            const fileId = Math.random().toString(36).substr(2, 9);
            // Use outer 'existing' (order) for customer_id fallback
            const customerId = updates.customer_id || existing.customer_id || null;
            const status = 'active';
            const printStatus = file.status === 'ordered' ? 'ordered' : (file.printStatus || file.print_status || 'pending');
            const fileType = typeof file.type === 'string' && file.type.trim() ? file.type.trim() : 'unknown';
            
            insertFile.run(
              fileId, 
              customerId, 
              id, 
              file.customName || file.name || 'Unbenannt', 
              file.name || 'Unbenannt', 
              file.url, 
              fileType,
              thumb,
              status,
              printStatus,
              file.quantity || 1
            );
          } else {
            // Update quantity for existing file
            const printStatus = file.status === 'ordered' ? 'ordered' : (file.printStatus || file.print_status || null);
            db.prepare('UPDATE files SET quantity = ?, thumbnail = COALESCE(?, thumbnail), print_status = COALESCE(?, print_status) WHERE id = ?').run(file.quantity || 1, thumb, printStatus, existingFile.id);
            const incomingType = typeof file.type === 'string' && file.type.trim() ? file.type.trim() : '';
            const existingType = typeof existingFile?.type === 'string' ? String(existingFile.type).trim() : '';
            if (incomingType && (!existingType || existingType === 'unknown')) {
              db.prepare('UPDATE files SET type = ? WHERE id = ?').run(incomingType, existingFile.id);
            }
          }
        } catch (e) {
          console.error('Error inserting/updating file in orders PUT:', e);
        }
      }
    });
  }

  const safeJsonParsePut = (raw: any, fallback: any): any => {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) {
      console.error('JSON parse failed in PUT orders:', String(raw).slice(0, 80), e);
      return fallback;
    }
  };

  const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;
  const mapped = {
    id: updatedRow.id,
    title: updatedRow.title,
    orderNumber: updatedRow.order_number,
    customerId: updatedRow.customer_id,
    customer_name: updatedRow.customer_name,
    customer_contact_person: updatedRow.customer_contact_person,
    customer_email: updatedRow.customer_email,
    customer_phone: updatedRow.customer_phone,
    customer_address: updatedRow.customer_address,
    deadline: updatedRow.deadline,
    status: updatedRow.status,
    orderType: updatedRow.order_type || 'standard',
    processing: !!updatedRow.processing,
    produced: !!updatedRow.produced,
    invoiced: !!updatedRow.invoiced,
    invoicedAt: updatedRow.invoiced_at,
    invoicedBy: updatedRow.invoiced_by,
    manualInvoiceReference: updatedRow.manual_invoice_reference,
    manualInvoiceNote: updatedRow.manual_invoice_note,
    printStatus: updatedRow.print_status,
    description: updatedRow.description,
    sampleItems: safeJsonParsePut(updatedRow.sample_items, []),
    employees: safeJsonParsePut(updatedRow.employees, []),
    files: safeJsonParsePut(updatedRow.files, []),
    created_at: updatedRow.created_at,
    approvalStatus: updatedRow.approval_status,
    approvedBy: updatedRow.approved_by,
    approvedAt: updatedRow.approved_at,
    rejectionReason: updatedRow.rejection_reason,
    approvalToken: updatedRow.approval_token,
    approvalComment: updatedRow.approval_comment,
    shopwareOrderId: updatedRow.shopware_order_id,
    // --- Pickup + DTF Druck-Felder (NEU!) ---
    shipping_method: updatedRow.shipping_method || 'dhl',
    pickup_code: updatedRow.pickup_code,
    pickup_compartment: updatedRow.pickup_compartment,
    pickup_status: updatedRow.pickup_status,
    dtf_printed_at: updatedRow.dtf_printed_at,
    printCosts: safeJsonParsePut(updatedRow.print_costs, []),
    steps: safeJsonParsePut(updatedRow.steps, { processing: !!updatedRow.processing, produced: !!updatedRow.produced, invoiced: !!updatedRow.invoiced })
  };

  res.json({ success: true, message: 'Order updated', data: mapped });
});

// DELETE order
router.delete('/:id', (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const deletedBy = typeof (req.body as any)?.deleted_by === 'string' ? (req.body as any).deleted_by : null;
    const result = db.prepare('UPDATE orders SET deleted_at = CURRENT_TIMESTAMP, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').run(deletedBy, id);

    if (result.changes > 0) {
      res.json({ success: true, message: 'Order trashed' });
      return;
    }

    const exists = db.prepare('SELECT id FROM orders WHERE id = ?').get(id) as any;
    if (!exists) {
      res.status(404).json({ success: false, error: 'Order not found' });
      return;
    }

    res.json({ success: true, message: 'Order already trashed' });
  } catch (error: any) {
    console.error('Error trashing order:', error);
    res.status(500).json({ success: false, error: 'Failed to trash order' });
  }
});

// --- Public Digital Proof Routes ---

// POST generate public token
router.post('/:id/generate-token', (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const existing = db.prepare('SELECT approval_token FROM orders WHERE id = ?').get(id) as any;
    if (existing && existing.approval_token) {
      return res.json({ success: true, token: existing.approval_token });
    }

    const token = Math.random().toString(36).substring(2) + Math.random().toString(36).substring(2);
    db.prepare('UPDATE orders SET approval_token = ? WHERE id = ?').run(token, id);
    res.json({ success: true, token });
  } catch (error) {
    console.error('Error generating token:', error);
    res.status(500).json({ success: false, error: 'Failed to generate token' });
  }
});

// GET public order details
router.get('/public/:token', (req: Request, res: Response) => {
  const { token } = req.params;
  try {
    const order = db.prepare('SELECT * FROM orders WHERE approval_token = ?').get(token) as any;
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found or invalid token' });
    }

    // Parse necessary fields
    const agbSetting = db.prepare("SELECT value FROM settings WHERE key = 'agb_text'").get() as any;
    const safeOrder = {
      id: order.id,
      title: order.title,
      orderNumber: order.order_number,
      customerName: order.customer_name,
      deadline: order.deadline,
      description: order.description,
      files: order.files ? JSON.parse(order.files) : [],
      printCosts: order.print_costs ? JSON.parse(order.print_costs) : [],
      approvalStatus: order.approval_status,
      approvedBy: order.approved_by,
      approvedAt: order.approved_at,
      rejectionReason: order.rejection_reason,
      approvalComment: order.approval_comment,
      agbAcceptedAt: order.agb_accepted_at,
      agbText: agbSetting?.value || ''
    };

    // Also fetch items
    const items = db.prepare(`
      SELECT oi.*, s.name as supplier_name 
      FROM order_items oi
      LEFT JOIN suppliers s ON oi.supplier_id = s.id
      WHERE oi.order_id = ?
    `).all(order.id);

    res.json({ success: true, order: safeOrder, items });
  } catch (error) {
    console.error('Error fetching public order:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch order' });
  }
});

// GET public order confirmation (Auftragsbestätigung) als PDF
router.get('/public/:token/confirmation-pdf', async (req: Request, res: Response) => {
  const { token } = req.params;
  try {
    const order = db.prepare('SELECT id, order_number FROM orders WHERE approval_token = ?').get(token) as any;
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found or invalid token' });
    }
    const pdf = await generateOrderConfirmationBuffer(order.id);
    if (!pdf) {
      return res.status(500).json({ success: false, error: 'Failed to generate PDF' });
    }
    const fileName = `Auftragsbestaetigung_${String(order.order_number || order.id).replace(/[^\w\-]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(pdf);
  } catch (error) {
    console.error('Error generating public confirmation PDF:', error);
    res.status(500).json({ success: false, error: 'Failed to generate PDF' });
  }
});

// POST approve order
router.post('/public/:token/approve', (req: Request, res: Response) => {
  const { token } = req.params;
  const { name, comment, agbAccepted } = req.body;
  
  if (!name) return res.status(400).json({ success: false, error: 'Name required' });
  if (!agbAccepted) return res.status(400).json({ success: false, error: 'AGB müssen bestätigt werden' });

  try {
    const result = db.prepare(`
      UPDATE orders 
      SET approval_status = 'approved', approved_by = ?, approved_at = ?, approval_comment = ?, agb_accepted_at = ?
      WHERE approval_token = ?
    `).run(name, new Date().toISOString(), comment || '', new Date().toISOString(), token);

    if (result.changes > 0) {
      res.json({ success: true });
    } else {
      res.status(404).json({ success: false, error: 'Order not found' });
    }
  } catch (error) {
    console.error('Error approving order:', error);
    res.status(500).json({ success: false, error: 'Failed to approve' });
  }
});

// POST reject order
router.post('/public/:token/reject', (req: Request, res: Response) => {
  const { token } = req.params;
  const { reason } = req.body;

  try {
    const result = db.prepare(`
      UPDATE orders 
      SET approval_status = 'rejected', rejection_reason = ?, approved_at = NULL, approved_by = NULL 
      WHERE approval_token = ?
    `).run(reason || '', token);

    if (result.changes > 0) {
      res.json({ success: true });
    } else {
      res.status(404).json({ success: false, error: 'Order not found' });
    }
  } catch (error) {
    console.error('Error rejecting order:', error);
    res.status(500).json({ success: false, error: 'Failed to reject' });
  }
});

// GET order items (all or specific order)
router.get('/items/all', (req: Request, res: Response) => {
  try {
    const items = db.prepare(`
      SELECT oi.*, s.name as supplier_name 
      FROM order_items oi
      LEFT JOIN suppliers s ON oi.supplier_id = s.id
      ORDER BY oi.created_at DESC
    `).all();
    res.json({ success: true, data: items });
  } catch (error) {
    console.error('Error fetching order items:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch items' });
  }
});

// POST order item
router.post('/:orderId/items', (req: Request, res: Response) => {
  const { orderId } = req.params;
  const { supplier_id, item_name, item_number, manual_order_number, color, size, quantity, notes, price, discount_percent } = req.body;
  
  if (!supplier_id) {
    res.status(400).json({ success: false, error: 'Lieferant fehlt' });
    return;
  }
  if (!item_name) {
    res.status(400).json({ success: false, error: 'Artikelname fehlt' });
    return;
  }

  try {
    const id = Math.random().toString(36).substr(2, 9);
    
    db.prepare(`
      INSERT INTO order_items (id, order_id, supplier_id, item_name, item_number, manual_order_number, color, size, quantity, notes, price, discount_percent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, orderId, supplier_id, item_name, item_number, manual_order_number, color, size, quantity || 1, notes, price || null, discount_percent || 0);
    
    res.json({ success: true, message: 'Item added', id });
  } catch (error) {
    console.error('Error adding order item:', error);
    res.status(500).json({ success: false, error: 'Failed to add item' });
  }
});

// POST split order item (Partial Delivery)
router.post('/:orderId/items/:itemId/split', (req: Request, res: Response) => {
  const { orderId, itemId } = req.params;
  const { receivedQuantity, remainingNotes, expectedDate, receivedNotes } = req.body;
  
  if (!receivedQuantity) {
      return res.status(400).json({ success: false, error: 'Received quantity required' });
  }

  try {
      if (orderBlocksPurchasing(orderId)) {
          return res.status(409).json({ success: false, error: 'Ware kann erst nach Kundenfreigabe bzw. Zahlungseingang bearbeitet werden.' });
      }

      // 1. Get original item
      const item = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(itemId, orderId) as any;
      
      if (!item) {
          return res.status(404).json({ success: false, error: 'Item not found' });
      }
      
      if (receivedQuantity > item.quantity) {
          return res.status(400).json({ success: false, error: 'Received quantity cannot exceed total quantity' });
      }
      
      const remainingQuantity = item.quantity - receivedQuantity;
      const newItemId = Math.random().toString(36).substr(2, 9);
      const now = new Date().toISOString();
      
      // Transaction to ensure atomicity
      const transaction = db.transaction(() => {
          // Check if user explicitly wants to keep a "Remaining" part (Partial Delivery) even if quantity is exhausted
          const forcePartial = !!remainingNotes || !!expectedDate;

          // If full delivery (no remaining quantity AND no remaining notes), we just mark the original item as received
          if (remainingQuantity <= 0 && !forcePartial) {
              let updatedReceivedNotes = item.notes || '';
              // For full delivery, update size to match the received notes if provided
              const newReceivedSize = receivedNotes || item.size;

              db.prepare(`
                  UPDATE order_items 
                  SET quantity = ?, status = 'received', received_at = ?, received_by = ?, notes = ?, size = ?
                  WHERE id = ?
              `).run(receivedQuantity, now, 'System', updatedReceivedNotes, newReceivedSize, itemId);
          } else {
              // If partial delivery, we want the "Remaining" part to stay as the original item (to preserve ID/context)
              // And the "Received" part to be split off as a new item (which goes to history)
              
              // 1. Update original item (Remaining)
              let updatedRemainingNotes = item.notes || '';
              // Don't append remainingNotes to notes anymore, as it goes to size
              if (expectedDate) updatedRemainingNotes += ` | Erwartet: ${expectedDate}`;
              
              // Use remainingNotes as the new SIZE description if provided, otherwise keep original
              const newRemainingSize = remainingNotes || item.size;
              
              // If forced partial but remainingQuantity <= 0, we set it to 0 to keep it visible but technically empty
              // Or should we duplicate quantity? Let's use 0 to avoid inflating totals.
              const finalRemainingQuantity = remainingQuantity <= 0 ? 0 : remainingQuantity;

              db.prepare(`
                  UPDATE order_items 
                  SET quantity = ?, status = 'ordered', notes = ?, size = ?
                  WHERE id = ?
              `).run(finalRemainingQuantity, updatedRemainingNotes, newRemainingSize, itemId);
              
              // 2. Create new item (Received)
              // Use receivedNotes as the new SIZE description if provided
              const newReceivedSize = receivedNotes || item.size;
              
              db.prepare(`
                  INSERT INTO order_items (
                      id, order_id, supplier_id, item_name, item_number, manual_order_number, 
                      color, size, quantity, notes, price, discount_percent, status, received_by, received_at, ordered_by, ordered_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?)
              `).run(
                  newItemId, orderId, item.supplier_id, item.item_name, item.item_number, item.manual_order_number,
                  item.color, newReceivedSize, receivedQuantity, item.notes, item.price, item.discount_percent || 0,
                  'System', now, item.ordered_by, item.ordered_at
              );
          }
      });
      
      transaction();
      
      // Fetch updated/new items to return
      const updatedItem = db.prepare('SELECT * FROM order_items WHERE id = ?').get(itemId);
      // If we forced partial, we definitely created a new item, so fetch it regardless of remainingQuantity check
      const forcePartial = !!remainingNotes || !!expectedDate;
      const newItem = (remainingQuantity > 0 || forcePartial) ? db.prepare('SELECT * FROM order_items WHERE id = ?').get(newItemId) : null;
      
      res.json({ success: true, updatedItem, newItem });
      
  } catch (error) {
      console.error('Error splitting order item:', error);
      res.status(500).json({ success: false, error: 'Failed to split item' });
  }
});

// PUT update order item
router.put('/:orderId/items/:itemId', (req: Request, res: Response) => {
  const { orderId, itemId } = req.params;
  const updates = req.body;
  
  try {
    if (updates.status && updates.status !== 'pending' && orderBlocksPurchasing(orderId)) {
      return res.status(409).json({ success: false, error: 'Ware kann erst nach Kundenfreigabe bzw. Zahlungseingang bestellt werden.' });
    }

    const fields = [];
    const values = [];
    
    if (updates.supplier_id !== undefined) { fields.push('supplier_id = ?'); values.push(updates.supplier_id); }
    if (updates.item_name !== undefined) { fields.push('item_name = ?'); values.push(updates.item_name); }
    if (updates.item_number !== undefined) { fields.push('item_number = ?'); values.push(updates.item_number); }
    if (updates.manual_order_number !== undefined) { fields.push('manual_order_number = ?'); values.push(updates.manual_order_number); }
    if (updates.color !== undefined) { fields.push('color = ?'); values.push(updates.color); }
    if (updates.size !== undefined) { fields.push('size = ?'); values.push(updates.size); }
    if (updates.quantity !== undefined) { fields.push('quantity = ?'); values.push(updates.quantity); }
    if (updates.price !== undefined) { fields.push('price = ?'); values.push(updates.price); }
    if (updates.discount_percent !== undefined) { fields.push('discount_percent = ?'); values.push(updates.discount_percent); }
    if (updates.notes !== undefined) { fields.push('notes = ?'); values.push(updates.notes); }
    if (updates.status !== undefined) { 
        fields.push('status = ?'); 
        values.push(updates.status);

        // Tracking Logic
        if (updates.status === 'ordered') {
            fields.push('ordered_at = ?');
            values.push(new Date().toISOString());
            if (updates.updatedBy) {
                fields.push('ordered_by = ?');
                values.push(updates.updatedBy);
            }
        } else if (updates.status === 'received') {
            fields.push('received_at = ?');
            values.push(new Date().toISOString());
            if (updates.updatedBy) {
                fields.push('received_by = ?');
                values.push(updates.updatedBy);
            }
        }
    }
    
    if (fields.length === 0) return res.json({ success: true, message: 'No changes' });
    
    values.push(itemId);
    db.prepare(`UPDATE order_items SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    
    res.json({ success: true, message: 'Item updated' });
  } catch (error) {
    console.error('Error updating order item:', error);
    res.status(500).json({ success: false, error: 'Failed to update item' });
  }
});

// DELETE order item
router.delete('/:orderId/items/:itemId', (req: Request, res: Response) => {
  const { itemId } = req.params;
  try {
    db.prepare('DELETE FROM order_items WHERE id = ?').run(itemId);
    res.json({ success: true, message: 'Item deleted' });
  } catch (error) {
    console.error('Error deleting order item:', error);
    res.status(500).json({ success: false, error: 'Failed to delete item' });
  }
});

export default router;
