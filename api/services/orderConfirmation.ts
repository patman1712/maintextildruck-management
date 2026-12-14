import { jsPDF } from 'jspdf';
import path from 'path';
import fs from 'fs-extra';
import db, { DATA_DIR } from '../db.js';
import sharp from 'sharp';

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const num = (v: any) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const eur = (v: number) => `${num(v).toFixed(2).replace('.', ',')} €`;

// Erzeugt eine Auftragsbestätigung als PDF-Buffer (Kunden-Download).
// Kein Speichern, kein DB-Write – reine Ausgabe.
export const generateOrderConfirmationBuffer = async (orderId: string): Promise<Buffer | null> => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
    if (!order) throw new Error('Order not found');

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[];

    let printCosts: any[] = [];
    try {
      printCosts = order.print_costs ? JSON.parse(order.print_costs) : [];
    } catch {
      printCosts = [];
    }
    if (!Array.isArray(printCosts)) printCosts = [];

    const globalContent = (db.prepare("SELECT * FROM global_shop_content WHERE id = 'main'").get() as any) || {};
    const agbSetting = db.prepare("SELECT value FROM settings WHERE key = 'agb_text'").get() as any;
    const agbText = agbSetting?.value || '';
    const logoSetting = db.prepare("SELECT value FROM settings WHERE key = 'logo'").get() as any;
    const logoUrl = logoSetting?.value || '';

    const doc = new jsPDF({ compress: true });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const baseFont = 'helvetica';
    const MM_PER_PT = 25.4 / 72;
    const lineHeightFor = (pt: number, factor = 1.2) => pt * factor * MM_PER_PT;

    doc.setFont(baseFont);

    const wrapText = (text: string, maxWidth: number): string[] => {
      const raw = String(text ?? '');
      if (!raw.trim() || maxWidth <= 0) return [];
      const out: string[] = [];
      for (const paragraph of raw.split(/\r?\n/)) {
        const para = paragraph.trim();
        if (!para) { out.push(''); continue; }
        const segments = doc.splitTextToSize(para, maxWidth) as string[];
        for (const seg of segments) out.push(seg);
      }
      return out;
    };

    const resolveLocalPath = (urlOrPath: string) => {
      const p = String(urlOrPath || '');
      if (!p || p.startsWith('http')) return '';
      if (p.startsWith('/uploads/')) return path.join(UPLOAD_DIR, p.replace(/^\/uploads\//, ''));
      if (p.startsWith('/')) return path.join(process.cwd(), p);
      return path.join(process.cwd(), p);
    };

    const tryAddLogo = async (urlStr: string, x: number, y: number, width: number, maxHeight?: number) => {
      let absolutePath = resolveLocalPath(urlStr);
      // Bestehende Logos: Wurde früher das verkleinerte Thumbnail
      // ("..._thumb.png", max. 300 px) gespeichert, automatisch die Originaldatei
      // in voller Auflösung verwenden – sofern sie noch vorliegt.
      if (absolutePath) {
        const original = absolutePath.replace(/_thumb(\.(?:png|jpe?g|webp|gif))$/i, '$1');
        if (original !== absolutePath && fs.existsSync(original)) absolutePath = original;
      }
      if (!absolutePath || !fs.existsSync(absolutePath)) return 0;
      const input = fs.readFileSync(absolutePath);
      const isSvg = /\.svg$/i.test(absolutePath) || input.subarray(0, 1024).toString('utf8').includes('<svg');
      // SVG hochauflösend rastern; Rasterbilder in Originalauflösung lesen.
      const density = isSvg ? 900 : 300;
      const meta = await sharp(input, { density }).metadata();
      const sourceWidth = Number(meta.width) || 1;
      const sourceHeight = Number(meta.height) || 1;
      let drawWidth = width;
      let height = Math.max(8, width * (sourceHeight / sourceWidth));
      if (maxHeight && maxHeight > 0 && height > maxHeight) {
        drawWidth = width * (maxHeight / height);
        height = maxHeight;
      }
      // Zielauflösung ~300 dpi, aber nie über die Originalauflösung hinaus vergrößern.
      const targetWidthPx = Math.max(1, Math.round((drawWidth / 25.4) * 300));
      // PNG-Ausgabe erhält die Transparenz und vermeidet JPEG-Verluste (Unschärfe).
      const logoBuffer = await sharp(input, { density })
        .resize({ width: targetWidthPx, fit: 'inside', withoutEnlargement: true, kernel: 'lanczos3' })
        .png({ compressionLevel: 9 })
        .toBuffer();
      doc.addImage(logoBuffer, 'PNG', x, y, drawWidth, height, undefined, 'FAST');
      return height;
    };

    // ---- Kopf ----
    const senderBlockX = 20;
    const companyX = 140;
    const headerY = 16;
    const leftColumnWidth = companyX - senderBlockX - 8;
    const headerLogoWidth = Math.min(leftColumnWidth, 70);

    let logoHeight = 0;
    if (logoUrl) {
      logoHeight = await tryAddLogo(logoUrl, senderBlockX, headerY, headerLogoWidth, 22);
    }
    if (logoHeight === 0) {
      doc.setFontSize(20);
      doc.setTextColor(200, 0, 0);
      doc.text('MAIN', senderBlockX, headerY + 10);
      doc.setTextColor(0, 0, 0);
      doc.text('TEXTILDRUCK', senderBlockX + 30, headerY + 10);
      logoHeight = 16;
    }

    // Firmenblock rechts
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    const companyMaxWidth = pageWidth - 20 - companyX;
    let companyY = 25;
    doc.setFont(baseFont, 'bold');
    for (const line of wrapText(globalContent.company_name || 'Main Textildruck GmbH', companyMaxWidth)) {
      doc.text(line, companyX, companyY);
      companyY += 4;
    }
    doc.setFont(baseFont, 'normal');
    const companyAddr = String(globalContent.company_address || '');
    for (const line of wrapText(companyAddr, companyMaxWidth)) {
      doc.text(line, companyX, companyY);
      companyY += 4;
    }
    for (const line of wrapText(`Telefon ${globalContent.contact_phone || ''}`, companyMaxWidth)) {
      doc.text(line, companyX, companyY);
      companyY += 4;
    }
    for (const line of wrapText(globalContent.contact_email || '', companyMaxWidth)) {
      doc.text(line, companyX, companyY);
      companyY += 4;
    }
    companyY += 4;
    doc.text(`Auftragsdatum ${new Date(order.created_at).toLocaleDateString('de-DE')}`, companyX, companyY);
    companyY += 4;
    if (order.deadline) {
      doc.text(`Deadline ${new Date(order.deadline).toLocaleDateString('de-DE')}`, companyX, companyY);
    }

    // Absenderzeile links (klein) unter Logo
    doc.setFontSize(7);
    const flatAddress = companyAddr.replace(/\n/g, ', ').replace(/\r/g, '');
    const senderLineH = lineHeightFor(7, 1.2);
    const senderLines = wrapText(`${globalContent.company_name || 'Main Textildruck GmbH'} - ${flatAddress}`, headerLogoWidth);
    let senderY = headerY + logoHeight + 4;
    for (const line of senderLines) {
      doc.text(line, senderBlockX, senderY);
      senderY += senderLineH;
    }
    const senderLineY = senderY + 1;
    doc.setLineWidth(0.1);
    doc.line(senderBlockX, senderLineY, senderBlockX + headerLogoWidth, senderLineY);

    // Kundenanschrift links
    doc.setFontSize(10);
    const addressMaxWidth = leftColumnWidth;
    const addressParts = String(order.customer_address || '')
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    let addrY = senderLineY + 6;
    if (order.company) {
      for (const line of wrapText(order.company, addressMaxWidth)) {
        doc.text(line, 20, addrY);
        addrY += 5;
      }
    }
    for (const line of wrapText(order.customer_name || '', addressMaxWidth)) {
      doc.text(line, 20, addrY);
      addrY += 5;
    }
    addressParts.forEach((part, idx) => {
      if (idx > 0) addrY += 5;
      for (const line of wrapText(part, addressMaxWidth)) {
        doc.text(line, 20, addrY);
        addrY += 5;
      }
    });

    // Titel
    doc.setFont(baseFont, 'bold');
    doc.setFontSize(16);
    const titleY = Math.max(80, addrY + 10);
    doc.text('Auftragsbestätigung', 20, titleY);
    doc.setFont(baseFont, 'normal');
    doc.setFontSize(10);
    doc.text(`Auftrags-Nr.: ${order.order_number || order.id}`, 20, titleY + 7);
    let y = titleY + 18;

    // ---- Tabellen-Helfer ----
    const colPos = 20;
    const colName = 32;
    const nameWidth = 118 - colName; // bis 118
    const colQty = 125;
    const colUnit = 152;
    const colDisc = 173;
    const colTotal = 195;

    const drawWareHeader = (yPos: number) => {
      doc.setFontSize(9);
      doc.setFont(baseFont, 'bold');
      doc.text('Pos.', colPos, yPos);
      doc.text('Artikel', colName, yPos);
      doc.text('Menge', colQty, yPos, { align: 'right' });
      doc.text('Einzelpreis', colUnit, yPos, { align: 'right' });
      doc.text('Rabatt', colDisc, yPos, { align: 'right' });
      doc.text('Endpreis', colTotal, yPos, { align: 'right' });
      doc.setDrawColor(200, 0, 0);
      doc.line(20, yPos + 2, 195, yPos + 2);
      doc.setDrawColor(0, 0, 0);
      doc.setFont(baseFont, 'normal');
      return yPos + 8;
    };

    const drawPrintHeader = (yPos: number) => {
      doc.setFontSize(9);
      doc.setFont(baseFont, 'bold');
      doc.text('Druckpreise', 20, yPos);
      doc.text('Anzahl', colQty, yPos, { align: 'right' });
      doc.text('Einzelpreis', colUnit, yPos, { align: 'right' });
      doc.text('Rabatt', colDisc, yPos, { align: 'right' });
      doc.text('Endpreis', colTotal, yPos, { align: 'right' });
      doc.setDrawColor(200, 0, 0);
      doc.line(20, yPos + 2, 195, yPos + 2);
      doc.setDrawColor(0, 0, 0);
      doc.setFont(baseFont, 'normal');
      return yPos + 8;
    };

    const bottomLimit = pageHeight - 20;
    const continuationHeader = () => {
      doc.setFontSize(9);
      doc.setFont(baseFont, 'bold');
      doc.text('Auftragsbestätigung', 20, 15);
      doc.text(`Auftrags-Nr. ${order.order_number || ''}`, 195, 15, { align: 'right' });
      doc.setFont(baseFont, 'normal');
    };
    const ensureSpace = (required: number) => {
      if (y + required <= bottomLimit) return;
      doc.addPage();
      continuationHeader();
      y = 25;
    };

    // ---- Ware ----
    y = drawWareHeader(y);
    let wareSum = 0;
    items.forEach((item, index) => {
      const qty = num(item.quantity);
      const unit = num(item.price);
      const disc = num(item.discount_percent);
      const total = qty * unit * (1 - disc / 100);
      wareSum += total;

      const nameLines = wrapText(item.item_name || `Artikel ${index + 1}`, nameWidth);
      const sizeLine = [item.size, item.color].filter(Boolean).join(' / ');
      const extra = sizeLine ? wrapText(sizeLine, nameWidth) : [];
      const required = nameLines.length * 4 + extra.length * 3.5 + 6;
      ensureSpace(required);

      doc.setFontSize(9);
      doc.text((index + 1).toString(), colPos, y);
      doc.text(nameLines, colName, y);
      doc.text(String(qty), colQty, y, { align: 'right' });
      doc.text(eur(unit), colUnit, y, { align: 'right' });
      doc.text(disc ? `${disc} %` : '-', colDisc, y, { align: 'right' });
      doc.text(eur(total), colTotal, y, { align: 'right' });

      let extraY = y + nameLines.length * 4;
      if (extra.length > 0) {
        doc.setFontSize(8);
        doc.setTextColor(100, 100, 100);
        for (const line of extra) {
          doc.text(line, colName, extraY);
          extraY += 3.5;
        }
        doc.setTextColor(0, 0, 0);
      }
      y = extraY + 6;
    });

    // ---- Druckpreise ----
    let printSum = 0;
    if (printCosts.length > 0) {
      ensureSpace(16);
      y += 4;
      y = drawPrintHeader(y);
      printCosts.forEach((p: any) => {
        const qty = num(p.quantity);
        const unit = num(p.unitPrice);
        const disc = num(p.discountPercent);
        const total = qty * unit * (1 - disc / 100);
        printSum += total;
        ensureSpace(10);
        doc.setFontSize(9);
        doc.text(String(p.description || ''), 20, y);
        doc.text(String(qty), colQty, y, { align: 'right' });
        doc.text(eur(unit), colUnit, y, { align: 'right' });
        doc.text(disc ? `${disc} %` : '-', colDisc, y, { align: 'right' });
        doc.text(eur(total), colTotal, y, { align: 'right' });
        y += 7;
      });
    }

    // ---- Summen ----
    ensureSpace(28);
    doc.setDrawColor(0, 0, 0);
    doc.line(20, y, 195, y);
    y += 8;
    doc.setFontSize(10);
    doc.text('Summe Ware:', colTotal - 40, y, { align: 'right' });
    doc.text(eur(wareSum), colTotal, y, { align: 'right' });
    y += 5;
    doc.text('Summe Druckpreise:', colTotal - 40, y, { align: 'right' });
    doc.text(eur(printSum), colTotal, y, { align: 'right' });
    y += 7;
    doc.setFont(baseFont, 'bold');
    doc.setFontSize(11);
    doc.text('Endpreis (Gesamt):', colTotal - 40, y, { align: 'right' });
    doc.text(eur(wareSum + printSum), colTotal, y, { align: 'right' });
    doc.setFont(baseFont, 'normal');
    y += 12;

    // ---- AGB ----
    if (agbText) {
      ensureSpace(20);
      doc.setFontSize(10);
      doc.setFont(baseFont, 'bold');
      doc.text('Allgemeine Geschäftsbedingungen (AGB)', 20, y);
      doc.setFont(baseFont, 'normal');
      doc.setFontSize(8);
      y += 6;
      const agbLines = wrapText(agbText, pageWidth - 40);
      const agbLineH = lineHeightFor(8, 1.3);
      for (const line of agbLines) {
        if (y + agbLineH > bottomLimit) {
          doc.addPage();
          continuationHeader();
          y = 25;
          doc.setFontSize(8);
        }
        doc.text(line, 20, y);
        y += agbLineH;
      }
    }

    // ---- Seitenzahlen ----
    const totalPages = doc.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFontSize(7);
      doc.setTextColor(150, 150, 150);
      doc.text(`Seite ${p} / ${totalPages}`, pageWidth - 20, pageHeight - 8, { align: 'right' });
      doc.setTextColor(0, 0, 0);
    }

    const pdfOutput = doc.output('arraybuffer');
    return Buffer.from(pdfOutput);
  } catch (e) {
    console.error('Error generating order confirmation:', e);
    return null;
  }
};
