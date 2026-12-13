/**
 * Integrationstest der zentralen Bestandsverwaltung.
 *
 * Startet den echten Express-Server (api/app.ts) gegen eine temporäre SQLite-DB
 * und prüft den kompletten Bestell-/Bestandsprozess über die öffentliche API:
 *   1 = verkauft 0  -> verfügbar 1
 *   1 bestellen     -> verfügbar 0
 *   Gesamt auf 2    -> verfügbar 1
 *   max 1 in den Warenkorb (cart/validate)
 *   erneut bestellen -> verfügbar 0
 *   Storno -> Bestand freigegeben
 *   gleichzeitige Bestellungen bei 1 Artikel -> genau 1 Erfolg
 *   keine negativen Bestände, keine Doppelabzüge
 *
 * Ausführen: npx tsx scripts/test_stock_integration.ts
 */
import fs from 'fs-extra';
import path from 'path';
import os from 'os';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-it-'));
process.env.DATA_DIR = tmpDir;

const { default: app } = await import('../api/app.js');
const { default: db, backfillOrderItemStockLinks } = await import('../api/db.js');

const SHOP_ID = 'shop-test';
const PRODUCT_ID = 'prod-it';
const ASSIGNMENT_ID = 'asg-it';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed++;
    console.log(`  ✅ ${label}`);
  } else {
    failed++;
    console.log(`  ❌ ${label}${detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
  }
}

const server = app.listen(0);
await new Promise<void>((resolve) => server.once('listening', () => resolve()));
const port = (server.address() as any).port;
const base = `http://127.0.0.1:${port}`;

// --- Seed ---
db.prepare("INSERT INTO customers (id, name) VALUES ('cust-it','IT Kunde')").run();
db.prepare(
  "INSERT INTO shops (id, customer_id, name, domain_slug) VALUES (?, 'cust-it', 'IT Shop', 'shop-test')"
).run(SHOP_ID);
db.prepare(
  "INSERT INTO customer_products (id, customer_id, name, product_number) VALUES (?, 'cust-it', 'Test Trikot', 'LF-001')"
).run(PRODUCT_ID);
db.prepare(
  `INSERT INTO shop_product_assignments (id, shop_id, product_id, price, is_active, stock_enabled, stock_quantity)
   VALUES (?, ?, ?, 700, 1, 1, 1)`
).run(ASSIGNMENT_ID, SHOP_ID, PRODUCT_ID);

const getProduct = async (): Promise<any> => {
  const res = await fetch(`${base}/api/shops/${SHOP_ID}/products`);
  const json = await res.json();
  const list = json?.data?.products || json?.data || [];
  return list.find((p: any) => p.assignment_id === ASSIGNMENT_ID || p.id === ASSIGNMENT_ID);
};

const setStock = (qty: number) =>
  db.prepare('UPDATE shop_product_assignments SET stock_quantity = ? WHERE id = ?').run(qty, ASSIGNMENT_ID);

const clearOrders = () => {
  db.prepare('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shop_id = ?)').run(SHOP_ID);
  db.prepare('DELETE FROM orders WHERE shop_id = ?').run(SHOP_ID);
};

const orderPayload = (qty: number, paymentStatus = 'paid') => ({
  customerId: null,
  items: [
    {
      productId: PRODUCT_ID,
      assignmentId: ASSIGNMENT_ID,
      name: 'Test Trikot',
      quantity: qty,
      price: 700,
      productNumber: 'LF-001',
    },
  ],
  address: {
    firstName: 'Max',
    lastName: 'Muster',
    street: 'Teststr. 1',
    zip: '12345',
    city: 'Stadt',
    email: 'max@example.com',
  },
  paymentMethod: 'invoice',
  paymentStatus,
  totalAmount: 700 * qty,
  shippingCosts: 0,
  shipping_method: 'pickup',
  agbAccepted: true,
});

const placeOrder = async (qty: number, paymentStatus = 'paid') => {
  const res = await fetch(`${base}/api/shop-customers/${SHOP_ID}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(orderPayload(qty, paymentStatus)),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
};

const validateCart = async (qty: number) => {
  const res = await fetch(`${base}/api/shop-customers/${SHOP_ID}/cart/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ productId: PRODUCT_ID, assignmentId: ASSIGNMENT_ID, name: 'Test Trikot', quantity: qty }],
    }),
  });
  return res.json();
};

// --- Tests ---
console.log('\n[1] Gesamtbestand 1, verkauft 0 -> verfügbar 1');
setStock(1);
clearOrders();
{
  const p = await getProduct();
  check('available = true', p.available === true, p.available);
  check('stock_available = 1', p.stock_available === 1, p.stock_available);
  check('stock_total = 1', p.stock_total === 1, p.stock_total);
  check('stock_sold = 0', p.stock_sold === 0, p.stock_sold);
  check('available ist echter Boolean', typeof p.available === 'boolean', typeof p.available);
  const v2 = await validateCart(2);
  check('Warenkorb 2 Stück wird blockiert', v2.ok === false, v2.ok);
  const v1 = await validateCart(1);
  check('Warenkorb 1 Stück ist erlaubt', v1.ok === true, v1.ok);
}

console.log('\n[2] Ein Trikot bestellen -> verfügbar 0');
{
  const o = await placeOrder(1);
  check('Bestellung erfolgreich (200)', o.status === 200, o);
  const p = await getProduct();
  check('available = false', p.available === false, p.available);
  check('stock_available = 0', p.stock_available === 0, p.stock_available);
  check('stock_sold = 1', p.stock_sold === 1, p.stock_sold);
  const v1 = await validateCart(1);
  check('Warenkorb 1 Stück wird jetzt blockiert', v1.ok === false, v1.ok);
  const o2 = await placeOrder(1);
  check('Erneute Bestellung wird verhindert (409)', o2.status === 409, o2);
}

console.log('\n[3] Gesamtbestand nachträglich auf 2 -> verfügbar 1');
setStock(2);
{
  const p = await getProduct();
  check('available = true', p.available === true, p.available);
  check('stock_total = 2', p.stock_total === 2, p.stock_total);
  check('stock_sold = 1 (Verkauf weiterhin berücksichtigt)', p.stock_sold === 1, p.stock_sold);
  check('stock_available = 1', p.stock_available === 1, p.stock_available);
  const v2 = await validateCart(2);
  check('Warenkorb 2 Stück blockiert', v2.ok === false, v2.ok);
  const v1 = await validateCart(1);
  check('Warenkorb 1 Stück erlaubt', v1.ok === true, v1.ok);
}

console.log('\n[4] Erneut bestellen -> verfügbar 0, sold_out');
{
  const o = await placeOrder(1);
  check('Bestellung erfolgreich (200)', o.status === 200, o);
  const p = await getProduct();
  check('available = false', p.available === false, p.available);
  check('sold_out = true', p.sold_out === true, p.sold_out);
  check('stock_sold = 2', p.stock_sold === 2, p.stock_sold);
  check('stock_available = 0 (kein negativer Bestand)', p.stock_available === 0, p.stock_available);
}

console.log('\n[5] Storno gibt Bestand frei');
{
  const firstOrder = db
    .prepare("SELECT id FROM orders WHERE shop_id = ? ORDER BY created_at ASC LIMIT 1")
    .get(SHOP_ID) as any;
  db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(firstOrder.id);
  const p = await getProduct();
  check('stock_sold = 1 nach Storno', p.stock_sold === 1, p.stock_sold);
  check('stock_available = 1', p.stock_available === 1, p.stock_available);
  check('available = true', p.available === true, p.available);
}

console.log('\n[6] Keine Doppelabzüge: dieselbe Bestellung wird nur einmal gezählt');
{
  // Gesamt 5, eine bezahlte Bestellung mit 2 Stück -> sold 2 (nicht 4)
  setStock(5);
  clearOrders();
  await placeOrder(2);
  const p = await getProduct();
  check('stock_sold = 2', p.stock_sold === 2, p.stock_sold);
  check('stock_available = 3', p.stock_available === 3, p.stock_available);
}

console.log('\n[7] Gleichzeitige Bestellungen bei nur 1 verfügbaren Artikel');
{
  setStock(1);
  clearOrders();
  const [a, b] = await Promise.all([placeOrder(1), placeOrder(1)]);
  const statuses = [a.status, b.status].sort();
  check('genau eine Bestellung erfolgreich', statuses[0] === 200 && statuses[1] === 409, statuses);
  const p = await getProduct();
  check('stock_available = 0 (kein Überverkauf)', p.stock_available === 0, p.stock_available);
  check('stock_sold = 1 (kein Doppelabzug)', p.stock_sold === 1, p.stock_sold);
}

console.log('\n[8] Reservierung (offene Zahlung) reduziert ebenfalls');
{
  setStock(3);
  clearOrders();
  await placeOrder(1, 'open');
  const p = await getProduct();
  check('stock_reserved = 1', p.stock_reserved === 1, p.stock_reserved);
  check('stock_sold = 0', p.stock_sold === 0, p.stock_sold);
  check('stock_available = 2', p.stock_available === 2, p.stock_available);
}

console.log('\n[9] Bestehende Daten: alte Bestellposition ohne Verknüpfung wird nachgezogen');
{
  setStock(3);
  clearOrders();
  // Legacy-Bestellung simulieren: Bestellposition OHNE shop_product_assignment_id.
  db.prepare(
    `INSERT INTO orders (id, title, shop_id, customer_name, deadline, status, payment_status, total_amount, order_number)
     VALUES ('legacy-o1', 'Legacy Bestellung', ?, 'Max Muster', '2026-12-31', 'active', 'paid', 700, 'LEG-1')`
  ).run(SHOP_ID);
  db.prepare(
    `INSERT INTO order_items (id, order_id, supplier_id, item_name, quantity, price, item_number)
     VALUES ('legacy-i1', 'legacy-o1', 'manual', 'Test Trikot', 1, 700, 'LF-001')`
  ).run();

  const before = await getProduct();
  check('vor Backfill: stock_sold = 0 (nicht verknüpft)', before.stock_sold === 0, before.stock_sold);

  const linkedCount = backfillOrderItemStockLinks();
  check('Backfill verknüpft genau 1 Position', linkedCount === 1, linkedCount);

  const after = await getProduct();
  check('nach Backfill: stock_sold = 1', after.stock_sold === 1, after.stock_sold);
  check('nach Backfill: stock_available = 2', after.stock_available === 2, after.stock_available);

  const again = backfillOrderItemStockLinks();
  check('Backfill ist idempotent (0 erneut)', again === 0, again);
}

console.log(`\n========== Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen ==========\n`);

server.close();
try { fs.removeSync(tmpDir); } catch {}
process.exit(failed === 0 ? 0 : 1);
