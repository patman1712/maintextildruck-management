/**
 * Render-Check für das Custom-Design-V19-E-Mail-System.
 *
 * Nutzt die echten Bestelldaten einer Kopie der Produktiv-Datenbank, spielt die
 * V19-Designdateien (custom-design-lf-v19/) in den betreffenden Shop ein und
 * rendert für JEDEN unterstützten Mailtyp den tatsächlichen HTML-Inhalt.
 *
 * Geprüft wird der real erzeugte HTML-Output (nicht nur Typecheck/Build):
 *   - keine sichtbaren/unaufgelösten Platzhalter ({{ … }})
 *   - Artikel, Summen, Fortschritt vorhanden
 *   - absolute HTTPS-Produktbilder, kein defektes <img>
 *   - jeder Bereich genau einmal (keine Dopplung)
 *   - Kontakt-Mails ohne leere Bestellübersicht/Fortschritt
 *
 * Es wird NICHTS versendet und keine produktive Bestellung verändert – alle
 * Änderungen erfolgen ausschließlich in der temporären DB-Kopie.
 *
 * Aufruf:  npx tsx scripts/email-render-check.ts
 */
import fs from 'fs-extra';
import path from 'path';
import os from 'os';

const SRC_DB = process.env.PROD_DB || '/tmp/prod2.sqlite';
const DESIGN_DIR = path.resolve('custom-design-lf-v19');
const OUT_DIR = path.join(os.tmpdir(), 'v19-render');

if (!fs.existsSync(SRC_DB)) {
    console.error(`Keine Quelldatenbank gefunden: ${SRC_DB}`);
    process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v19-mail-'));
fs.copyFileSync(SRC_DB, path.join(tmpDir, 'database.sqlite'));
process.env.DATA_DIR = tmpDir;
fs.ensureDirSync(OUT_DIR);

const { default: db } = await import('../api/db.js');
const { composeOrderMail } = await import('../api/services/emailTemplates.js');

// --- V19-Designdateien in den Test-Shop einspielen ---
const readDesign = (name: string): string | null => {
    const p = path.join(DESIGN_DIR, name);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};

const frame = readDesign('email.html');
const message = readDesign('email-message.html');
const progress = readDesign('email-progress.html');
const orderItems = readDesign('email-order-items.html') ?? readDesign('email-order_items.html');
const orderTotals = readDesign('email-order-totals.html') ?? readDesign('email-order_totals.html');
const emailTexts = readDesign('email-texts.json');

// Shop mit LF-Design automatisch ermitteln: bevorzugt der Shop der Testbestellung,
// sonst der erste Shop mit hinterlegtem custom_email_html.
const targetOrder = db.prepare(
    "SELECT * FROM orders WHERE order_number = 'lf-gamer-2026-1' LIMIT 1"
).get() as any;
let shop = targetOrder
    ? db.prepare('SELECT * FROM shops WHERE id = ?').get(targetOrder.shop_id) as any
    : null;
if (!shop) {
    shop = db.prepare("SELECT * FROM shops WHERE custom_email_html IS NOT NULL AND custom_email_html != '' LIMIT 1").get() as any;
}
if (!shop) {
    console.error('Kein Custom-Design-Shop gefunden.');
    process.exit(1);
}

const partials: Record<string, string> = {};
if (message) partials.message = message;
if (progress) partials.progress = progress;
if (orderItems) partials.order_items = orderItems;
if (orderTotals) partials.order_totals = orderTotals;

db.prepare(`
  UPDATE shops
  SET custom_email_html = ?, custom_email_partials = ?, custom_email_texts = ?
  WHERE id = ?
`).run(frame, JSON.stringify(partials), emailTexts, shop.id);

console.log(`Test-Shop: ${shop.name} (${shop.id})`);

const order = targetOrder || (db.prepare('SELECT * FROM orders WHERE shop_id = ? ORDER BY created_at DESC LIMIT 1').get(shop.id) as any);
if (!order) {
    console.error('Keine Testbestellung gefunden.');
    process.exit(1);
}
const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id) as any[];
console.log(`Testbestellung: ${order.order_number} · ${items.length} Position(en)`);

const vars = {
    shop_name: shop.name || 'Shop',
    customer_name: order.customer_name || 'Kundin',
    order_number: order.order_number,
    subject: 'Render-Check',
    year: '2026',
    logo_url: shop.logo_url || '',
    email_logo_url: shop.email_logo_url || '',
    primary_color: shop.primary_color || '#f45116',
    secondary_color: shop.secondary_color || '#111111',
    footer_text: ''
};

// Sections je Mailtyp – identisch zu den echten Sendern in api/services/email.ts.
const SECTIONS: Record<string, any[]> = {
    order_confirmation: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    production_started: [{ key: 'items' }, { key: 'totals' }, { key: 'progress' }],
    shipment: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    pickup_confirmation: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    pickup_ready: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    payment_reminder: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    payment_confirmation: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    order_completed: [{ key: 'progress' }, { key: 'items' }, { key: 'totals' }],
    order_cancelled: [{ key: 'items' }, { key: 'totals' }],
    order_refunded: [{ key: 'totals' }, { key: 'items' }],
    shop_notification: [{ key: 'items' }, { key: 'totals' }],
    contact: []
};

// Ausgangs-Order-Zustand je Mailtyp (nur fürs Rendern, keine DB-Änderung).
const ORDER_STATE: Record<string, Partial<any>> = {
    shipment: { status: 'shipped', tracking_number: '00340434161094000000' },
    pickup_confirmation: { shipping_method: 'pickup', status: 'active' },
    pickup_ready: { shipping_method: 'pickup', status: 'active', pickup_status: 'ready', pickup_code: 'A1B2C3', pickup_compartment: 'Fach 12' },
    payment_reminder: { status: 'pending_payment', payment_status: 'pending', payment_method: 'Vorkasse' },
    payment_confirmation: { status: 'active', payment_status: 'paid' },
    order_completed: { status: 'completed', payment_status: 'paid' },
    order_cancelled: { status: 'cancelled' },
    order_refunded: { status: 'completed', payment_status: 'refunded' },
    order_confirmation: { status: 'active', payment_status: 'paid' }
};

const MAIL_TYPES = Object.keys(SECTIONS);
const failures: string[] = [];
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

const render = (mailType: string): string => {
    const orderForType = {
        ...order,
        // Bestelldetailseite erfordert ein Erfolgs-Token (vom Checkout vergeben).
        success_token: order.success_token || 'rendercheck-token',
        ...(ORDER_STATE[mailType] || {})
    };
    const { html } = composeOrderMail({
        shopId: shop.id,
        order: orderForType,
        items,
        mailType: mailType as any,
        vars,
        defaultMessageHtml: `<h2>${mailType}</h2><p>Standardtext</p>`,
        sections: SECTIONS[mailType],
        hasInvoice: mailType === 'order_confirmation' || mailType === 'shop_notification',
        buildStandard: (c: string) => `<div>${c}</div>`
    });
    return html;
};

const isOrderMail = (mailType: string) => mailType !== 'contact';

for (const mailType of MAIL_TYPES) {
    const html = render(mailType);
    fs.writeFileSync(path.join(OUT_DIR, `${mailType}.html`), html);
    const problems: string[] = [];

    // 1) Keine unaufgelösten Platzhalter
    if (/\{\{/.test(html)) problems.push(`unaufgelöste Platzhalter: ${(html.match(/\{\{[^}]*\}\}/g) || []).slice(0, 5).join(', ')}`);
    if (/<\/?iframe|<script/i.test(html)) problems.push('Script/Iframe im Output');

    if (isOrderMail(mailType)) {
        // 2) Grundbestandteile
        if (!html.includes('Gesamtbetrag')) problems.push('Gesamtbetrag fehlt');
        if (!html.includes('Warenwert')) problems.push('Warenwert fehlt');
        // 3) Mindestens erste Position
        const firstName = String(items[0]?.item_name || '').trim();
        if (firstName && !html.includes(firstName)) problems.push(`Artikel "${firstName}" fehlt`);
        // 4) Bereiche jeweils genau einmal (keine Dopplung)
        if (count(html, 'Einzelpreis') !== 1) problems.push(`Artikelkopf ${count(html, 'Einzelpreis')}x`);
        if (count(html, 'Warenwert') !== 1) problems.push(`Warenwert ${count(html, 'Warenwert')}x`);
        if (SECTIONS[mailType].some(s => s.key === 'progress') && count(html, 'Bestellstatus') < 1) problems.push('Fortschritt fehlt');
    } else {
        // Kontakt-Mail: keine leeren Bestellbereiche
        if (html.includes('Gesamtbetrag')) problems.push('Kontakt-Mail enthält Gesamtbetrag');
        if (html.includes('Warenwert')) problems.push('Kontakt-Mail enthält Warenwert');
    }

    // 5) Produktbilder: absolute HTTPS-URL oder gar kein <img src="">
    const badImg = /<img[^>]+src=""[^>]*>/i.test(html);
    if (badImg) problems.push('leeres <img src="">');
    const imgMatch = html.match(/<img[^>]+src="(https:\/\/[^"]+)"[^>]*>/i);
    if (isOrderMail(mailType) && items.some((it: any) => it.image) && !imgMatch) problems.push('kein absolutes HTTPS-Produktbild');

    // 6) Buttons
    if (isOrderMail(mailType) && mailType !== 'shop_notification') {
        if (!html.includes('Meine Bestellung ansehen')) problems.push('Bestell-Button fehlt');
        if (!/order-success\/rendercheck-token/.test(html)) problems.push('Bestell-Button-Link fehlt');
    }
    if (mailType === 'shipment' && !/dhl\.de\/de\/privatkunden\/dhl-sendungsverfolgung[^"]*piececode=/.test(html)) {
        problems.push('Tracking-Button fehlt');
    }
    // Vorkasse-Mail muss Bankverbindung, offenen Betrag und Verwendungszweck zeigen.
    if (mailType === 'payment_reminder') {
        for (const needle of ['IBAN', 'Offener Betrag', 'Verwendungszweck']) {
            if (!html.includes(needle)) problems.push(`${needle} fehlt`);
        }
    }

    const status = problems.length ? 'FEHLER' : 'ok';
    console.log(`  [${status}] ${mailType.padEnd(20)} len=${String(html.length).padStart(6)}${problems.length ? '  → ' + problems.join(' | ') : ''}`);
    if (problems.length) failures.push(`${mailType}: ${problems.join(' | ')}`);
}

console.log(`\nHTML-Ausgaben: ${OUT_DIR}`);
if (failures.length) {
    console.error(`\n${failures.length} Mailtyp(en) mit Fehlern:`);
    for (const f of failures) console.error(' - ' + f);
    process.exit(1);
}
console.log('\nAlle Mailtypen erfolgreich gerendert.');
