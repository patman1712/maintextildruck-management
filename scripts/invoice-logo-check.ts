// Isolierter Test der Logo-Darstellung im Rechnungsgenerator.
// Legt eine eigene, temporäre Datenbank an (DATA_DIR) und erzeugt für
// verschiedene Logoformate je eine Testrechnung. Gibt Seitenanzahl der
// gerenderten PDFs aus. Verändert KEINE echte Datenbank.
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import sharp from 'sharp';

const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-logo-'));
process.env.DATA_DIR = TEST_DIR;
console.log('Test-DATA_DIR:', TEST_DIR);

const uploads = path.join(TEST_DIR, 'uploads');
fs.ensureDirSync(uploads);

// --- Test-Logos erzeugen -----------------------------------------------------
const svgLogo = (w: number, h: number, pad: number, bg: string, color: string) => {
    const bgRect = bg === 'transparent' ? '' : `<rect width="${w}" height="${h}" fill="${bg}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        ${bgRect}
        <rect x="${pad}" y="${pad}" width="${w - 2 * pad}" height="${h - 2 * pad}" rx="14" fill="${color}"/>
        <text x="50%" y="54%" font-family="Arial, sans-serif" font-size="${Math.max(16, Math.min(w, h) / 4)}"
              fill="#ffffff" text-anchor="middle" dominant-baseline="middle" font-weight="bold">LOGO</text>
    </svg>`;
};

const makePng = async (file: string, w: number, h: number, pad: number, bg: string, color: string) => {
    await sharp(Buffer.from(svgLogo(w, h, pad, bg, color))).png().toFile(path.join(uploads, file));
};

const variants: Array<{ key: string; label: string; file: string; note: string }> = [
    { key: 'wide', label: 'Breites Logo', file: 'logo-wide.png', note: '1200x300, transparent, ohne Rand' },
    { key: 'square', label: 'Quadratisches Logo', file: 'logo-square.png', note: '800x800' },
    { key: 'portrait', label: 'Hochformatiges Logo', file: 'logo-portrait.png', note: '400x1000' },
    { key: 'transparent', label: 'Transparentes PNG', file: 'logo-transparent.png', note: '800x500, 80px transparenter Rand' },
    { key: 'svg', label: 'SVG (Vektor)', file: 'logo.svg', note: '1200x300 SVG' },
    { key: 'whiteborder', label: 'Logo mit weißen Außenrändern', file: 'logo-whiteborder.png', note: '1000x400, 100px weißer Rand' },
];

const main = async () => {
    await makePng('logo-wide.png', 1200, 300, 0, 'transparent', '#c00000');
    await makePng('logo-square.png', 800, 800, 0, 'transparent', '#1e3a8a');
    await makePng('logo-portrait.png', 400, 1000, 0, 'transparent', '#166534');
    await makePng('logo-transparent.png', 800, 500, 80, 'transparent', '#7c3aed');
    await makePng('logo-whiteborder.png', 1000, 400, 100, '#ffffff', '#b91c1c');
    // SVG als echte Datei
    fs.writeFileSync(path.join(uploads, 'logo.svg'), svgLogo(1200, 300, 0, 'transparent', '#0f766e'));

    // DB/Module erst nach gesetztem DATA_DIR laden
    const { default: db } = await import('../api/db.js');
    const { generateInvoice } = await import('../api/services/invoice.js');
    const { PDFDocument } = await import('pdf-lib');

    // Stammdaten
    db.prepare("INSERT OR IGNORE INTO customers (id, name) VALUES ('test-cust', 'Test Kunde')").run();
    db.prepare(`UPDATE global_shop_content SET
        company_name = 'Main Textildruck GmbH',
        company_address = 'Brüder-Grimm-Straße 5\n63179 Obertshausen',
        ceo_name = 'Alexander Seitz',
        contact_email = 'info@maintextildruck.com',
        contact_phone = '06104 123456',
        bank_name = 'Kreissparkasse',
        bank_iban = 'DE12 3456 7890 1234 5678 90',
        bank_bic = 'HELADEFXXX',
        tax_number = '123/456/789',
        vat_id = 'DE123456789',
        commercial_register = 'HRB 12345'
        WHERE id = 'main'`).run();

    const shopId = 'test-shop';
    db.prepare(`INSERT OR REPLACE INTO shops (id, customer_id, name, logo_url, custom_invoice_design)
        VALUES (?, 'test-cust', 'Test Shop', ?, NULL)`).run(shopId, '/uploads/logo-wide.png');

    const year = new Date().getFullYear();
    const previewOrder = {
        id: `preview-${shopId}`,
        order_number: `TEST-${year}-0001`,
        shop_id: shopId,
        shop_customer_id: null,
        customer_name: 'Max Mustermann',
        customer_address: 'Musterstraße 12, 12345 Musterstadt',
        company: null,
        created_at: new Date().toISOString(),
        payment_method: 'Vorkasse',
        total_amount: 84.70,
        shipping_costs: 0,
        status: 'preview',
        invoice_number: `TEST-${year}-0001`,
        invoice_date: new Date().toISOString(),
    };
    const previewItems = [
        { item_name: 'Beispiel T-Shirt (Motiv: Testmotiv)', quantity: 2, price: 19.90, color: 'Schwarz', size: 'L', item_number: 'TS-001', notes: null },
        { item_name: 'Beispiel Hoodie (Motiv: Testmotiv)', quantity: 1, price: 44.90, color: 'Grau', size: 'XL', item_number: 'HD-002', notes: null },
    ];

    const outDir = path.join(TEST_DIR, 'out');
    fs.ensureDirSync(outDir);

    console.log('\n=== Logoformat-Tests ===');
    for (const v of variants) {
        // Logo + optionales Design setzen
        db.prepare('UPDATE shops SET logo_url = ?, custom_invoice_design = ? WHERE id = ?')
            .run(`/uploads/${v.file}`, null, shopId);

        const fileName = `invoice_${v.key}.pdf`;
        const filePath = await generateInvoice(previewOrder.id, {
            previewData: { order: previewOrder, items: previewItems },
            doNotSaveToOrder: true,
            customFileName: fileName,
        });
        if (!filePath || !fs.existsSync(filePath)) {
            console.log(`- ${v.label}: FEHLER (kein PDF erzeugt)`);
            continue;
        }
        const pdf = await PDFDocument.load(fs.readFileSync(filePath));
        const pages = pdf.getPageCount();
        // PDF für die visuelle Prüfung kopieren
        const dest = path.join(outDir, fileName);
        fs.copySync(filePath, dest);
        console.log(`- ${v.label.padEnd(28)} | ${String(pages).padStart(2)} Seite(n) | ${v.note} -> ${dest}`);
    }

    // Positions-Tests über invoice.json (rechts/zentriert, eigene Maße)
    console.log('\n=== invoice.json Konfiguration (Position/Größe) ===');
    const designTests = [
        { key: 'pos-right', design: { logo_max_width_mm: 60, logo_max_height_mm: 20, logo_position: 'right' }, note: 'rechts, 60x20' },
        { key: 'pos-center', design: { logo_max_width_mm: 50, logo_max_height_mm: 18, logo_position: 'center' }, note: 'zentriert, 50x18' },
        { key: 'small', design: { logo_max_width_mm: 35, logo_max_height_mm: 12 }, note: 'klein, 35x12, links' },
    ];
    for (const t of designTests) {
        db.prepare('UPDATE shops SET logo_url = ?, custom_invoice_design = ? WHERE id = ?')
            .run('/uploads/logo-wide.png', JSON.stringify(t.design), shopId);
        const fileName = `invoice_${t.key}.pdf`;
        const filePath = await generateInvoice(previewOrder.id, {
            previewData: { order: previewOrder, items: previewItems },
            doNotSaveToOrder: true,
            customFileName: fileName,
        });
        if (!filePath || !fs.existsSync(filePath)) { console.log(`- ${t.key}: FEHLER`); continue; }
        const pdf = await PDFDocument.load(fs.readFileSync(filePath));
        fs.copySync(filePath, path.join(outDir, fileName));
        console.log(`- ${t.key.padEnd(28)} | ${String(pdf.getPageCount()).padStart(2)} Seite(n) | ${t.note} -> ${path.join(outDir, fileName)}`);
    }

    // Kontoinhaber (bank_account_holder) – muss oberhalb der IBAN erscheinen
    console.log('\n=== Kontoinhaber (bank_account_holder) ===');
    {
        const design = {
            primary_color: '#c00000',
            font_size_footer: 6,
            bank_account_holder: 'Hübner & Scheiber GbR',
        };
        db.prepare('UPDATE shops SET logo_url = ?, custom_invoice_design = ? WHERE id = ?')
            .run('/uploads/logo-wide.png', JSON.stringify(design), shopId);
        const fileName = 'invoice_bank_account_holder.pdf';
        const filePath = await generateInvoice(previewOrder.id, {
            previewData: { order: previewOrder, items: previewItems },
            doNotSaveToOrder: true,
            customFileName: fileName,
        });
        if (!filePath || !fs.existsSync(filePath)) {
            console.log('- bank_account_holder: FEHLER (kein PDF erzeugt)');
        } else {
            const pdf = await PDFDocument.load(fs.readFileSync(filePath));
            const dest = path.join(outDir, fileName);
            fs.copySync(filePath, dest);
            console.log(`- bank_account_holder | ${String(pdf.getPageCount()).padStart(2)} Seite(n) | Kontoinhaber über IBAN -> ${dest}`);
        }
    }

    // Kurze Rechnung (1 Position) -> muss auf EINE Seite passen
    console.log('\n=== Kurze Rechnung (1 Position) ===');
    db.prepare('UPDATE shops SET logo_url = ?, custom_invoice_design = ? WHERE id = ?')
        .run('/uploads/logo-wide.png', null, shopId);
    {
        const fileName = 'invoice_short.pdf';
        const filePath = await generateInvoice(previewOrder.id, {
            previewData: { order: previewOrder, items: [previewItems[0]] },
            doNotSaveToOrder: true,
            customFileName: fileName,
        });
        if (filePath && fs.existsSync(filePath)) {
            const pdf = await PDFDocument.load(fs.readFileSync(filePath));
            fs.copySync(filePath, path.join(outDir, fileName));
            console.log(`- Kurze Rechnung | ${pdf.getPageCount()} Seite(n) -> ${path.join(outDir, fileName)}`);
        }
    }

    // Punkt 12: Firmenlogo/Firmendaten aus der zugeordneten Firma
    console.log('\n=== Punkt 12: zugeordnete Firma/Logo ===');
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('logo', '/uploads/logo-wide.png')").run();

    const selfManaged = JSON.stringify({ enabled: true, company_name: 'Oldschool Hockey GmbH', company_address: 'Eishalle 1\n12345 Stadt' });
    const cases12 = [
        { key: 'std-nologo', logo: '', design: null, company: null, note: 'Standard-Shop ohne Logo -> Main-Logo als Fallback' },
        { key: 'self-logo', logo: '/uploads/logo-square.png', design: null, company: selfManaged, note: 'selbstverwaltet mit eigenem Logo' },
        { key: 'self-nologo', logo: '', design: null, company: selfManaged, note: 'selbstverwaltet ohne Logo -> KEIN Main-Logo, Firmenname' },
    ];
    for (const t of cases12) {
        db.prepare('UPDATE shops SET logo_url = ?, custom_invoice_design = ?, invoice_company = ? WHERE id = ?')
            .run(t.logo, t.design, t.company, shopId);
        const fileName = `invoice_${t.key}.pdf`;
        const filePath = await generateInvoice(previewOrder.id, {
            previewData: { order: previewOrder, items: previewItems },
            doNotSaveToOrder: true,
            customFileName: fileName,
        });
        if (!filePath || !fs.existsSync(filePath)) { console.log(`- ${t.key}: FEHLER`); continue; }
        const pdf = await PDFDocument.load(fs.readFileSync(filePath));
        fs.copySync(filePath, path.join(outDir, fileName));
        console.log(`- ${t.key.padEnd(28)} | ${String(pdf.getPageCount()).padStart(2)} Seite(n) | ${t.note} -> ${path.join(outDir, fileName)}`);
    }
    // zurücksetzen, damit nichts weiterläuft
    db.prepare('UPDATE shops SET invoice_company = NULL WHERE id = ?').run(shopId);

    console.log('\nOUTDIR=' + outDir);
};

main().catch((e) => { console.error(e); process.exit(1); });
