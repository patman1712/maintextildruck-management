import { Router, type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs-extra';
import { PDFDocument, PDFPage, PDFEmbeddedPage, degrees, PDFOperator } from 'pdf-lib';
import potpack from 'potpack'; 
import { UPLOAD_DIR } from './upload.js';
import db from '../db.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';

const execFileAsync = promisify(execFile);

const router = Router();

// DTF-Generierung ist CPU-/Speicher-intensiv (pdf-lib + poppler) und läuft im Hintergrund
// auf demselben Node-Thread wie der Rest der App. Damit sich mehrere Jobs (z. B. durch
// Doppelklick/Retry) nicht gegenseitig die Ressourcen wegnehmen und den Event-Loop
// blockieren, werden Jobs strikt NACHEINANDER abgearbeitet (Warteschlange statt Parallel).
let dtfQueue: Promise<void> = Promise.resolve();
const enqueueDtfGeneration = (
    jobId: string,
    cfg: { rollWidthMm: number; rollLengthMm: number; paddingMm: number },
    requestedFiles: JobFileMeta[]
) => {
    dtfQueue = dtfQueue
        .then(() => runDtfGeneration(jobId, cfg, requestedFiles))
        .catch((e) => console.error(`DTF Queue Fehler (Job ${jobId}):`, e));
};

// Timeout für externe Konverter (pdftocairo/pdftoppm): ein hängender Prozess darf den
// gesamten Job nicht dauerhaft blockieren.
const THUMB_TIMEOUT_MS = 60_000;
// Gibt den Event-Loop kurz frei, damit laufende Requests (Manager + Shops) während der
// schweren Generierung nicht komplett blockiert werden.
const yieldToEventLoop = () => new Promise<void>(resolve => setImmediate(resolve));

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

interface DTFFileRequest {
    url: string;
    quantity: number;
    orderId?: string;
    name?: string;
    reference?: string;
    type?: string;
}

interface DTFGenerateRequest {
    rollWidthMm: number;
    rollLengthMm: number; // 0 for auto/infinite
    paddingMm: number;
    files: DTFFileRequest[];
}

interface Item {
    w: number;
    h: number;
    sourceIndex: number;
    x?: number;
    y?: number;
    pageIndex?: number;
    rotated?: boolean; // New: Track if item was rotated
}

type JobFileMeta = {
    url: string;
    quantity: number;
    orderId?: string;
    name?: string;
    reference?: string;
    type?: string;
};

const pointsToMm = (pt: number) => pt / 2.83465;

const deleteJobPdfs = async (urls: string[]) => {
    const deleted: string[] = [];
    const skipped: string[] = [];

    for (const u of urls) {
        const filename = path.basename(String(u || ''));
        if (!filename.startsWith('dtf-output-') || !filename.toLowerCase().endsWith('.pdf')) {
            if (filename) skipped.push(filename);
            continue;
        }

        const pdfPath = path.join(UPLOAD_DIR, filename);
        const thumbPath = path.join(UPLOAD_DIR, `${filename}_thumb.png`);
        const thumbLgPath = path.join(UPLOAD_DIR, `${filename}_thumb_lg.png`);

        try {
            if (await fs.pathExists(pdfPath)) await fs.remove(pdfPath);
            if (await fs.pathExists(thumbPath)) await fs.remove(thumbPath);
            if (await fs.pathExists(thumbLgPath)) await fs.remove(thumbLgPath);
            deleted.push(filename);
        } catch {
            skipped.push(filename);
        }
    }

    return { deleted, skipped };
};

// MANUELLE DEBUG ROUTE: DTF Druckdaten nachträglich in Orders schreiben (für alle vorhandenen dtf_jobs)
// Einfach per Browser Console aufrufen nach Login:
//   fetch('/api/dtf/retro-fill-print-dates', {method: 'POST'}).then(r=>r.json()).then(console.log)
router.post('/retro-fill-print-dates', async (req: Request, res: Response) => {
    try {
        const dtfJobsCols = db.prepare("PRAGMA table_info(dtf_jobs)").all() as any[];
        const hasCreatedAt = dtfJobsCols.some(col => col.name === 'created_at');
        const jobs = db.prepare(`SELECT id${hasCreatedAt ? ', created_at' : ''}, order_ids_json FROM dtf_jobs ORDER BY id DESC`).all() as any[];

        const updateStmt = db.prepare(`UPDATE orders SET dtf_printed_at = ? WHERE id = ? AND dtf_printed_at IS NULL`);
        const orderIdToTs: Record<string, string> = {};
        let retroUpdated = 0;
        const details: any[] = [];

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
                let jobCount = 0;
                for (const orderId of orderIds) {
                    if (!orderId) continue;
                    // Nur die aktuellste Zeit nehmen (neueste Job gewinnt, falls mehrere)
                    if (!orderIdToTs[orderId] || new Date(orderIdToTs[orderId]).getTime() < new Date(jobTs).getTime()) {
                        orderIdToTs[orderId] = jobTs;
                    }
                }
            }
            for (const orderId of Object.keys(orderIdToTs)) {
                const ts = orderIdToTs[orderId];
                const info = updateStmt.run(ts, orderId);
                if (info.changes > 0) {
                    retroUpdated++;
                    details.push({ orderId, ts });
                }
            }
        });
        tx();

        const msg = `DTF Retro-Fill erfolgreich: ${retroUpdated} Orders (aus ${jobs.length} Jobs) wurden mit dtf_printed_at befüllt!`;
        console.log(`[RETRO-FILL] ${msg}`);
        res.json({ success: true, message: msg, retroUpdated, jobsCount: jobs.length, debug: details.slice(0, 50) });
    } catch (error: any) {
        console.error(`[RETRO-FILL] Fehler:`, error);
        res.status(500).json({ success: false, error: error.message });
    }
});

router.get('/jobs', (req: Request, res: Response) => {
    try {
        const rows = db.prepare(`
            SELECT id, created_at, pdf_urls, order_ids_json, stats_json, status, error
            FROM dtf_jobs
            ORDER BY datetime(created_at) DESC
            LIMIT 500
        `).all() as any[];
        const data = rows.map(r => ({
            id: r.id,
            created_at: r.created_at,
            pdf_urls: r.pdf_urls ? JSON.parse(r.pdf_urls) : [],
            order_ids: r.order_ids_json ? JSON.parse(r.order_ids_json) : [],
            stats: r.stats_json ? JSON.parse(r.stats_json) : {},
            status: r.status || 'completed',
            error: r.error || null
        }));

        res.json({ success: true, data });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

router.get('/jobs/:id', (req: Request, res: Response) => {
    try {
        const row = db.prepare(`
            SELECT id, created_at, pdf_urls, roll_width_mm, roll_length_mm, padding_mm, files_json, pages_json, order_ids_json, stats_json, status, error
            FROM dtf_jobs
            WHERE id = ?
        `).get(req.params.id) as any;

        if (!row) return res.status(404).json({ success: false, error: 'Job not found' });

        res.json({
            success: true,
            data: {
                id: row.id,
                created_at: row.created_at,
                pdf_urls: row.pdf_urls ? JSON.parse(row.pdf_urls) : [],
                roll_width_mm: row.roll_width_mm,
                roll_length_mm: row.roll_length_mm,
                padding_mm: row.padding_mm,
                files: row.files_json ? JSON.parse(row.files_json) : [],
                pages: row.pages_json ? JSON.parse(row.pages_json) : [],
                order_ids: row.order_ids_json ? JSON.parse(row.order_ids_json) : [],
                stats: row.stats_json ? JSON.parse(row.stats_json) : {},
                status: row.status || 'completed',
                error: row.error || null
            }
        });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

router.post('/jobs/:id/purge-pdfs', async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const row = db.prepare(`SELECT id, pdf_urls FROM dtf_jobs WHERE id = ?`).get(id) as any;
        if (!row) return res.status(404).json({ success: false, error: 'Job not found' });

        const urls: string[] = row.pdf_urls ? JSON.parse(row.pdf_urls) : [];
        const { deleted, skipped } = await deleteJobPdfs(urls);

        db.prepare(`UPDATE dtf_jobs SET pdf_urls = ? WHERE id = ?`).run(JSON.stringify([]), id);

        res.json({ success: true, deleted, skipped });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

router.delete('/jobs/:id', async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const row = db.prepare(`SELECT id, pdf_urls FROM dtf_jobs WHERE id = ?`).get(id) as any;
        if (!row) return res.status(404).json({ success: false, error: 'Job not found' });

        const urls: string[] = row.pdf_urls ? JSON.parse(row.pdf_urls) : [];
        const { deleted, skipped } = await deleteJobPdfs(urls);

        db.prepare(`DELETE FROM dtf_jobs WHERE id = ?`).run(id);
        res.json({ success: true, deleted, skipped });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

router.post('/purge-orphan-pdfs', async (req: Request, res: Response) => {
    try {
        const rows = db.prepare(`SELECT pdf_urls FROM dtf_jobs`).all() as any[];
        const referenced = new Set<string>();
        for (const r of rows) {
            const urls: string[] = r.pdf_urls ? JSON.parse(r.pdf_urls) : [];
            for (const u of urls) {
                const filename = path.basename(String(u || ''));
                if (filename) referenced.add(filename);
                if (filename) referenced.add(`${filename}_thumb.png`);
                if (filename) referenced.add(`${filename}_thumb_lg.png`);
            }
        }

        const entries = await fs.readdir(UPLOAD_DIR);
        const deleted: string[] = [];

        for (const name of entries) {
            const isLegacy = name.startsWith('DTF_Job_');
            const isNew = name.startsWith('dtf-output-');
            if (!isNew && !isLegacy) continue;
            const lower = name.toLowerCase();
            const isDtfPdf = lower.endsWith('.pdf');
            const isDtfThumb = lower.endsWith('.pdf_thumb.png');
            if (!isDtfPdf && !isDtfThumb) continue;
            if (referenced.has(name)) continue;
            try {
                await fs.remove(path.join(UPLOAD_DIR, name));
                deleted.push(name);
            } catch {}
        }

        res.json({ success: true, deletedCount: deleted.length, deleted });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Simple Guillotine Bin Packing
// We maintain a list of free rectangles.
interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

class GuillotinePacker {
    width: number;
    height: number;
    gap: number;
    freeRects: Rect[];

    constructor(width: number, height: number, gap: number = 0) {
        this.width = width;
        this.height = height;
        this.gap = Math.max(0, gap || 0);
        this.freeRects = [{ x: 0, y: 0, w: width, h: height }];
    }

    fit(w: number, h: number): { x: number, y: number, rotated: boolean } | null {
        // We want to maximize packing efficiency into a Fixed Height, Infinite Width strip.
        // Primary Goal: Minimize Total Width (Length).
        // Strategy: "Leftmost First"
        // We should always place the item in the leftmost available space that fits.
        // Among spaces with the same X, we can use "Best Short Side Fit" or "Bottom-most".
        
        let bestRectIndex = -1;
        let bestScore = Number.MAX_VALUE;
        let bestX = Number.MAX_VALUE;
        let bestY = Number.MAX_VALUE;
        
        // Search all free rects
        for (let i = 0; i < this.freeRects.length; i++) {
            const rect = this.freeRects[i];
            
            // Check if fits
            if (w <= rect.w && h <= rect.h) {
                // We want strict Leftmost priority.
                // If this rect is significantly to the left of our current best, pick it.
                // "Significantly" = integer coordinates usually.
                
                if (rect.x < bestX) {
                    // Found a new leftmost candidate
                    bestX = rect.x;
                    bestY = rect.y;
                    bestRectIndex = i;
                    // Calculate score for tie-breaking later?
                    // For now, just take it.
                    // But if there are multiple rects at this X (stacked vertically), we want the best one.
                    
                    // Reset best score for this new X
                    const leftoverHoriz = Math.abs(rect.w - w);
                    const leftoverVert = Math.abs(rect.h - h);
                    bestScore = Math.min(leftoverHoriz, leftoverVert);
                    
                } else if (rect.x === bestX) {
                    // Same column. Prefer the top-most free rect (smallest y),
                    // then use BSSF as a tie-breaker.
                    if (rect.y < bestY) {
                        bestY = rect.y;
                        bestRectIndex = i;
                        const leftoverHoriz = Math.abs(rect.w - w);
                        const leftoverVert = Math.abs(rect.h - h);
                        bestScore = Math.min(leftoverHoriz, leftoverVert);
                    } else if (rect.y === bestY) {
                        const leftoverHoriz = Math.abs(rect.w - w);
                        const leftoverVert = Math.abs(rect.h - h);
                        const score = Math.min(leftoverHoriz, leftoverVert);
                        
                        if (score < bestScore) {
                            bestScore = score;
                            bestRectIndex = i;
                        }
                    }
                }
            }
        }
        
        if (bestRectIndex !== -1) {
            const rect = this.freeRects[bestRectIndex];
            const fitX = rect.x;
            const fitY = rect.y;
            
            this.splitFreeRect(rect, bestRectIndex, w, h);
            return { x: fitX, y: fitY, rotated: false };
        }
        
        return null;
    }

    splitFreeRect(freeRect: Rect, index: number, w: number, h: number) {
        const usedRect = freeRect;
        this.freeRects.splice(index, 1); 
        
        // Revert to Vertical Split (Standard for Strip Packing)
        // This preserves the full height for the right-hand split, allowing new columns to be formed efficiently.
        // The previous "Horizontal Split" for wide items caused fragmentation of the right space, leading to more pages.
        
        // Vertical Split:
        // Bottom (Restricted Width): x, y+h, w, usedRect.h-h
        // Right (Full Height): x+w, y, usedRect.w-w, usedRect.h
        
        const g = this.gap;

        // Add Bottom first (so it's picked first by Left-sort if x is same)
        if (usedRect.h > h + g) {
            this.freeRects.push({
                x: usedRect.x,
                y: usedRect.y + h + g,
                w: w, 
                h: usedRect.h - h - g
            });
        }
        
        if (usedRect.w > w + g) {
            this.freeRects.push({
                x: usedRect.x + w + g,
                y: usedRect.y,
                w: usedRect.w - w - g, 
                h: usedRect.h
            });
        }
    }
}

router.post('/generate', async (req: Request, res: Response) => {
    try {
        const { rollWidthMm, rollLengthMm, paddingMm, files } = req.body as DTFGenerateRequest;

        if (!files || files.length === 0) {
            res.status(400).json({ success: false, error: 'Keine Dateien ausgewählt.' });
            return;
        }

        const normalizedRequests = new Map<string, JobFileMeta>();
        const invalid: any[] = [];
        const rejectedNonPrint: any[] = [];
        for (const f of files) {
            const url = typeof f?.url === 'string' ? f.url.trim() : '';
            const qty = Number.parseInt(String((f as any)?.quantity ?? '0'), 10);
            const requestType = typeof (f as any)?.type === 'string' ? String((f as any).type).trim() : '';
            if (!url) continue;

            const dbFile = db.prepare('SELECT type, order_id FROM files WHERE path = ?').get(url) as any;
            const sourceOrderIds = [...new Set([dbFile?.order_id, (f as any)?.orderId]
                .filter((orderId): orderId is string => typeof orderId === 'string' && orderId.length > 0))];
            for (const sourceOrderId of sourceOrderIds) {
                const sourceOrder = db.prepare('SELECT approval_token, approval_status, payment_method, payment_status FROM orders WHERE id = ?').get(sourceOrderId) as any;
                if (sourceOrder?.approval_token && sourceOrder.approval_status !== 'approved') {
                    return res.status(409).json({
                        success: false,
                        error: 'DTF-Druckdaten können erst nach der Kundenfreigabe bestellt werden.'
                    });
                }
                if (isVorkasseUnpaidRow(sourceOrder)) {
                    return res.status(409).json({
                        success: false,
                        error: 'DTF-Druckdaten können erst nach Zahlungseingang bestellt werden.'
                    });
                }
            }

            if (!Number.isFinite(qty) || qty < 1) {
                invalid.push({ url, quantity: (f as any)?.quantity });
                continue;
            }

            const dbType = typeof dbFile?.type === 'string' ? String(dbFile.type).trim() : '';
            const effectiveType = requestType || dbType;
            if (effectiveType !== 'print') {
                rejectedNonPrint.push({
                    url,
                    type: effectiveType || null,
                    reason: effectiveType ? 'non_print' : 'missing_type'
                });
                continue;
            }
            const existing = normalizedRequests.get(url);
            if (existing) {
                existing.quantity += qty;
            } else {
                normalizedRequests.set(url, {
                    url,
                    quantity: qty,
                    orderId: typeof (f as any)?.orderId === 'string' ? (f as any).orderId : undefined,
                    name: typeof (f as any)?.name === 'string' ? (f as any).name : undefined,
                    reference: typeof (f as any)?.reference === 'string' ? (f as any).reference : undefined,
                    type: requestType || dbType || undefined
                });
            }
        }

        if (invalid.length > 0) {
            res.status(400).json({ success: false, error: 'Ungültige Menge in Auswahl.', invalid });
            return;
        }
        if (rejectedNonPrint.length > 0) {
            res.status(400).json({
                success: false,
                error: 'Für DTF-Bögen sind nur Druckdaten (Typ: print) erlaubt. Dateien ohne Typ oder mit Rohdaten/Vektor-Typ werden nicht übernommen.',
                rejected: rejectedNonPrint
            });
            return;
        }

        const requestedFiles = Array.from(normalizedRequests.values());
        if (requestedFiles.length === 0) {
            res.status(400).json({ success: false, error: 'Keine gültigen Dateien ausgewählt.' });
            return;
        }

        // Job sofort anlegen und den Request umgehend beantworten. Die schwere
        // Generierung läuft im Hintergrund weiter, damit lang andauernde Jobs
        // keinen Timeout/Abbruch im Proxy oder Browser auslösen. Der Fortschritt
        // wird vom Client über /api/dtf/jobs/:id abgefragt (Polling).
        const jobId = crypto.randomUUID();
        db.prepare(`
            INSERT INTO dtf_jobs (id, pdf_urls, roll_width_mm, roll_length_mm, padding_mm, files_json, pages_json, order_ids_json, stats_json, status, error)
            VALUES (?, '[]', ?, ?, ?, ?, '[]', '[]', '{}', 'processing', NULL)
        `).run(jobId, rollWidthMm, rollLengthMm, paddingMm, JSON.stringify(requestedFiles));

        res.status(202).json({ success: true, jobId, status: 'processing' });

        enqueueDtfGeneration(jobId, { rollWidthMm, rollLengthMm, paddingMm }, requestedFiles);
    } catch (error: any) {
        console.error('DTF Generation Error:', error);
        res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
});

// Führt die eigentliche (lang andauernde) DTF-Generierung aus und aktualisiert
// anschließend den Job-Datensatz (status = 'completed' | 'failed').
async function runDtfGeneration(
    jobId: string,
    cfg: { rollWidthMm: number; rollLengthMm: number; paddingMm: number },
    requestedFiles: JobFileMeta[]
): Promise<void> {
    const { rollWidthMm, rollLengthMm, paddingMm } = cfg;
    const requestedByUrl = new Map(requestedFiles.map(f => [f.url, f]));
    try {
        // 1. Load all source PDFs and measure dimensions
        const sourceDocs: { 
            pdf: PDFDocument, 
            width: number, 
            height: number,
            originalUrl: string
        }[] = [];

        const paddingPoints = (paddingMm || 0) * 2.83465;
        
        // Final Interpretation based on "56cm hoch ... 8,5cm breit" where "56cm rollenbreite eingabe":
        // Input 1 (rollWidthMm) = PDF HEIGHT (Fixed).
        // Input 2 (rollLengthMm) = PDF WIDTH (Variable/Max).
        
        const pdfHeightFixedPoints = rollWidthMm * 2.83465; // Fixed Height
        const pdfMaxWidthPoints = rollLengthMm > 0 ? rollLengthMm * 2.83465 : Number.MAX_VALUE; // Max Width

        // Packer Config:
        // We pack into a strip of Fixed Height and Infinite/Max Width.
        // We want to minimize Width usage.
        
        const PACKER_HEIGHT = pdfHeightFixedPoints;
        const PACKER_WIDTH = pdfMaxWidthPoints === Number.MAX_VALUE ? 100000 : pdfMaxWidthPoints;

        const itemsToPack: Item[] = [];
        const missingFiles: any[] = [];
        const unsupportedFiles: any[] = [];

        for (const file of requestedFiles) {
            // ... (file loading same)
            const filename = path.basename(file.url);
            const filePath = path.join(UPLOAD_DIR, filename);

            if (!fs.existsSync(filePath)) {
                missingFiles.push({ url: file.url, filename });
                continue;
            }

            try {
                // Event-Loop freigeben, bevor die synchron-lastige PDF-Verarbeitung startet.
                await yieldToEventLoop();
                const fileBuffer = await fs.readFile(filePath);
                let width = 0;
                let height = 0;
                let pdfDoc: PDFDocument | null = null;

                if (filename.toLowerCase().endsWith('.pdf')) {
                    pdfDoc = await PDFDocument.load(fileBuffer);
                    const firstPage = pdfDoc.getPages()[0];
                    const { width: w, height: h } = firstPage.getSize();
                    width = w; 
                    height = h;
                } else if (filename.toLowerCase().endsWith('.png')) {
                    pdfDoc = await PDFDocument.create();
                    const image = await pdfDoc.embedPng(fileBuffer);
                    width = image.width;
                    height = image.height;
                    const page = pdfDoc.addPage([width, height]);
                    page.drawImage(image, { x: 0, y: 0, width, height });
                } else {
                    unsupportedFiles.push({ url: file.url, filename });
                    continue;
                }

                if (pdfDoc) {
                    const sourceIndex = sourceDocs.length;
                    sourceDocs.push({
                        pdf: pdfDoc,
                        width,
                        height,
                        originalUrl: file.url
                    });

                    for (let i = 0; i < file.quantity; i++) {
                        itemsToPack.push({
                            w: width,
                            h: height,
                            sourceIndex
                        });
                    }
                }
            } catch (err) {
                console.error(`Error processing file ${filename}:`, err);
                unsupportedFiles.push({ url: file.url, filename });
            }
        }

        if (missingFiles.length > 0 || unsupportedFiles.length > 0) {
            throw new Error('Mindestens eine Datei konnte nicht verarbeitet werden. Bitte prüfen und erneut generieren.');
        }

        if (itemsToPack.length === 0) {
            throw new Error('Keine gültigen Dateien verarbeitet.');
        }

        // 2. Perform Bin Packing (Guillotine)
        // Config: 
        // Container Height = Fixed (User RollWidth)
        // Container Width = Variable (User RollLength)
        
        // We want to fill Y (Height) first (Columns), then X (Width).
        // Sorting items?
        // To fill Height efficiently, sorting by Height Descending is good.
        // Or Width Descending?
        // Let's use Height Descending to fit tall items first into the fixed height strip.
        itemsToPack.sort((a, b) => b.h - a.h);

        // OPTIMIZATION: Try to pack as tightly as possible to minimize total width.
        // The current packer (Guillotine Best Short Side Fit) does a good job, 
        // but sorting by height descending might leave gaps if we have many small items.
        // We can try to sort by Area Descending or Max Side Descending?
        // Actually, Height Descending is best for Fixed Height strip packing (FFDH level).
        // BSSF handles the rest.
        
        // To further optimize length (width usage):
        // We can try multiple sort orders and pick the best one?
        // Sort orders: Height Descending, Width Descending, Area Descending.
        
        const sortStrategies = [
            (a: Item, b: Item) => b.h - a.h, // Height Desc
            (a: Item, b: Item) => b.w - a.w, // Width Desc
            (a: Item, b: Item) => (b.w * b.h) - (a.w * a.h), // Area Desc
            (a: Item, b: Item) => Math.max(b.w, b.h) - Math.max(a.w, a.h) // Max Side Desc
        ];
        
        let bestPages: Item[][] | null = null;
        let minTotalWidth = Number.MAX_VALUE;
        
        // Clone items for simulation
        const originalItems = [...itemsToPack];
        
        for (const strategy of sortStrategies) {
            const currentItems = [...originalItems].sort(strategy);
            
            const currentPackers: { packer: GuillotinePacker, items: Item[] }[] = [
                { packer: new GuillotinePacker(PACKER_WIDTH, PACKER_HEIGHT, paddingPoints), items: [] }
            ];
            
            let allFit = true;
            
            // Simulation loop
            // We need to clone items again because fit modifies x, y, etc.
            const simItems = currentItems.map(i => ({...i}));
            
            for (const item of simItems) {
                if (item.h > PACKER_HEIGHT || item.w > PACKER_WIDTH) {
                    continue; // Should have been caught before
                }
                
                let pos = null;
                let placedPackerIndex = -1;
                
                // Try to fit in existing pages first (First Fit)
                for (let i = 0; i < currentPackers.length; i++) {
                    pos = currentPackers[i].packer.fit(item.w, item.h);
                    if (pos) {
                        placedPackerIndex = i;
                        break;
                    }
                }
                
                // If it doesn't fit in any existing page, create a new one
                if (!pos) {
                    const newPacker = new GuillotinePacker(PACKER_WIDTH, PACKER_HEIGHT, paddingPoints);
                    pos = newPacker.fit(item.w, item.h);
                    if (pos) {
                        currentPackers.push({ packer: newPacker, items: [] });
                        placedPackerIndex = currentPackers.length - 1;
                    }
                }
                
                if (pos && placedPackerIndex !== -1) {
                    item.x = pos.x;
                    item.y = pos.y;
                    item.rotated = pos.rotated;
                    item.pageIndex = placedPackerIndex;
                    currentPackers[placedPackerIndex].items.push(item);
                } else {
                    allFit = false;
                    break; 
                }
            }
            
            if (allFit) {
                const currentPages = currentPackers.map(p => p.items).filter(items => items.length > 0);
                
                // Calculate total width used across all pages
                let totalWidth = 0;
                for (const p of currentPages) {
                    const maxX = p.reduce((max, i) => Math.max(max, (i.x || 0) + i.w), 0);
                    totalWidth += maxX;
                }
                
                // PRIORITIZE FEWER PAGES FIRST
                // If current result has FEWER pages than best result, take it.
                // If same pages, check total width.
                
                const currentPagesCount = currentPages.length;
                const bestPagesCount = bestPages ? bestPages.length : Number.MAX_VALUE;
                
                if (currentPagesCount < bestPagesCount) {
                    minTotalWidth = totalWidth;
                    bestPages = currentPages;
                } else if (currentPagesCount === bestPagesCount) {
                    if (totalWidth < minTotalWidth) {
                        minTotalWidth = totalWidth;
                        bestPages = currentPages;
                    }
                }
            }
        }
        
        // Use best result
        let pages = bestPages || [];
        
        // Fallback if simulation failed (shouldn't happen)
        if (!bestPages) {
             // ... original logic ...
             itemsToPack.sort((a, b) => b.h - a.h);
             // ... (rest of original packing logic) ...
             // But let's just assume one strategy worked.
             // If not, we just run the default height desc.
             
             const fallbackPackers: { packer: GuillotinePacker, items: Item[] }[] = [
                 { packer: new GuillotinePacker(PACKER_WIDTH, PACKER_HEIGHT, paddingPoints), items: [] }
             ];
             
             for (const item of itemsToPack) {
                 // ... check bounds ...
                 if (item.h > PACKER_HEIGHT || item.w > PACKER_WIDTH) continue;

                 let pos = null;
                 let placedPackerIndex = -1;
                 
                 for (let i = 0; i < fallbackPackers.length; i++) {
                     pos = fallbackPackers[i].packer.fit(item.w, item.h);
                     if (pos) {
                         placedPackerIndex = i;
                         break;
                     }
                 }
                 
                 if (!pos) {
                     const newPacker = new GuillotinePacker(PACKER_WIDTH, PACKER_HEIGHT, paddingPoints);
                     pos = newPacker.fit(item.w, item.h);
                     if (pos) {
                         fallbackPackers.push({ packer: newPacker, items: [] });
                         placedPackerIndex = fallbackPackers.length - 1;
                     }
                 }
                 
                 if (pos && placedPackerIndex !== -1) {
                     item.x = pos.x;
                     item.y = pos.y;
                     item.rotated = pos.rotated;
                     item.pageIndex = placedPackerIndex;
                     fallbackPackers[placedPackerIndex].items.push(item);
                 }
             }
             
             pages = fallbackPackers.map(p => p.items).filter(items => items.length > 0);
        }

        for (const pageItems of pages) {
            if (!pageItems || pageItems.length === 0) continue;
            let minX = Number.MAX_VALUE;
            let minY = Number.MAX_VALUE;
            for (const it of pageItems) {
                if (it.x === undefined || it.y === undefined) continue;
                if (it.x < minX) minX = it.x;
                if (it.y < minY) minY = it.y;
            }
            if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue;
            if (minX <= 0.0001 && minY <= 0.0001) continue;
            for (const it of pageItems) {
                if (it.x === undefined || it.y === undefined) continue;
                const nx = it.x - minX;
                const ny = it.y - minY;
                it.x = nx < 0 ? 0 : nx;
                it.y = ny < 0 ? 0 : ny;
            }
        }

        const hasOverlap = (pageItems: Item[]) => {
            for (let i = 0; i < pageItems.length; i++) {
                const a = pageItems[i];
                if (a.x === undefined || a.y === undefined) continue;
                for (let j = i + 1; j < pageItems.length; j++) {
                    const b = pageItems[j];
                    if (b.x === undefined || b.y === undefined) continue;
                    const ax1 = a.x, ay1 = a.y, ax2 = a.x + a.w, ay2 = a.y + a.h;
                    const bx1 = b.x, by1 = b.y, bx2 = b.x + b.w, by2 = b.y + b.h;
                    const overlapX = ax1 < bx2 && ax2 > bx1;
                    const overlapY = ay1 < by2 && ay2 > by1;
                    if (overlapX && overlapY) return true;
                }
            }
            return false;
        };

        if (pages.some(p => hasOverlap(p))) {
            throw new Error('Interner Packing-Fehler: Platzierungen überlappen sich. Bitte erneut versuchen (oder padding reduzieren).');
        }

        // 3. Create Output PDFs (One per page)
        const generatedUrls: string[] = [];
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const jobPages: any[] = [];
        const countsPlaced: Record<string, number> = {};

        const generateThumbnail = async (pdfPath: string, outputFilename: string, scaleTo: number, suffix: string) => {
            const thumbRoot = path.join(UPLOAD_DIR, `${outputFilename}${suffix}`);
            try {
                await execFileAsync('pdftocairo', [
                    '-png',
                    '-singlefile',
                    '-scale-to', String(scaleTo),
                    '-transp',
                    pdfPath,
                    thumbRoot
                ], { timeout: THUMB_TIMEOUT_MS, killSignal: 'SIGKILL' });
                return;
            } catch {}

            try {
                await execFileAsync('pdftoppm', [
                    '-png',
                    '-singlefile',
                    '-scale-to', String(scaleTo),
                    pdfPath,
                    thumbRoot
                ], { timeout: THUMB_TIMEOUT_MS, killSignal: 'SIGKILL' });
            } catch (e) {
                console.error('Failed to generate thumbnail for output PDF:', e);
            }
        };
        
        for (let pIdx = 0; pIdx < pages.length; pIdx++) {
            const pageItems = pages[pIdx];
            if (!pageItems || pageItems.length === 0) continue;
            
            const outputPdf = await PDFDocument.create();
            
            outputPdf.setTitle(`DTF Print Job - Part ${pIdx + 1}`);
            outputPdf.setSubject('Nesting Output');
            outputPdf.setProducer('MainTextildruck Manager');
            outputPdf.setCreator('MainTextildruck Manager');
            
            // Determine Page Dimensions
            // Height = Fixed (User RollWidth)
            // Width = Used Width (Max X + W)
            
            const maxX = pageItems.reduce((max, item) => Math.max(max, (item.x || 0) + item.w), 0);
            const pageWidth = Math.max(1, maxX);
            const pageHeight = pdfHeightFixedPoints;

            const page = outputPdf.addPage([pageWidth, pageHeight]);
            const placements: any[] = [];
            let usedArtworkArea = 0;
            
            const embeddedBySource = new Map<number, PDFEmbeddedPage>();
            for (const item of pageItems) {
                if (item.sourceIndex === undefined || item.x === undefined || item.y === undefined) continue;
                
                const source = sourceDocs[item.sourceIndex];

                // Quelle nur EINMAL pro Ausgabe-PDF einbetten und die eingebettete Seite für
                // alle weiteren Platzierungen wiederverwenden (spart massiv CPU und Dateigröße).
                let embeddedPage = embeddedBySource.get(item.sourceIndex);
                if (!embeddedPage) {
                    const [firstEmbedded] = await outputPdf.embedPages(source.pdf.getPages().slice(0, 1));
                    embeddedPage = firstEmbedded;
                    embeddedBySource.set(item.sourceIndex, firstEmbedded);
                }
                
                // Position:
                // PDF Origin is Bottom-Left.
                // Packer Origin is Top-Left (0,0).
                
                // x = item.x
                // y = pageHeight - item.y - item.h
                
                const drawX = item.x;
                const drawY = pageHeight - item.y - source.height;
                
                if (item.rotated) {
                    // Should not happen anymore as rotation is disabled in packer
                    page.drawPage(embeddedPage, {
                        x: drawX,
                        y: drawY,
                        width: source.width,
                        height: source.height
                    });
                } else {
                    page.drawPage(embeddedPage, {
                        x: drawX,
                        y: drawY,
                        width: source.width,
                        height: source.height
                    });
                }

                usedArtworkArea += source.width * source.height;
                countsPlaced[source.originalUrl] = (countsPlaced[source.originalUrl] || 0) + 1;
                const reqMeta = requestedByUrl.get(source.originalUrl);
                placements.push({
                    url: source.originalUrl,
                    name: reqMeta?.name,
                    orderId: reqMeta?.orderId,
                    reference: reqMeta?.reference,
                    x_mm: pointsToMm(drawX),
                    y_mm: pointsToMm(drawY),
                    w_mm: pointsToMm(source.width),
                    h_mm: pointsToMm(source.height)
                });
            }
            
            const pdfBytes = await outputPdf.save();
            // If multiple pages, append suffix. If only one, keep standard name (or also append suffix for consistency?)
            // Let's append suffix if > 1 page or always?
            // User requested "mehrere pdfs ausgeben".
            
            let outputFilename = `DTF_Job_${timestamp}.pdf`;
            if (pages.length > 1) {
                outputFilename = `DTF_Job_${timestamp}_Part${pIdx + 1}.pdf`;
            }
            
            const outputPath = path.join(UPLOAD_DIR, outputFilename);
            await fs.writeFile(outputPath, pdfBytes);
            
            generatedUrls.push(`/uploads/${outputFilename}`);
            
            await Promise.all([
                generateThumbnail(outputPath, outputFilename, 300, '_thumb'),
                generateThumbnail(outputPath, outputFilename, 1100, '_thumb_lg')
            ]);

            // Event-Loop freigeben, damit Manager/Shops zwischen den Seiten bedient werden.
            await yieldToEventLoop();

            const sheetArea = pageWidth * pageHeight;
            jobPages.push({
                index: pIdx,
                pdf_url: `/uploads/${outputFilename}`,
                width_mm: pointsToMm(pageWidth),
                height_mm: pointsToMm(pageHeight),
                utilization: sheetArea > 0 ? (usedArtworkArea / sheetArea) : 0,
                placements
            });
        }

        const mismatch: any[] = [];
        for (const req of requestedFiles) {
            const placed = countsPlaced[req.url] || 0;
            if (placed !== req.quantity) mismatch.push({ url: req.url, requested: req.quantity, placed });
        }
        if (mismatch.length > 0) {
            throw new Error('Interner Prüf-Fehler: Mengen stimmen nicht mit Layout überein.');
        }

        const orderIds = Array.from(new Set(requestedFiles.map(f => f.orderId).filter(Boolean)));
        const totalPieces = requestedFiles.reduce((sum, f) => sum + f.quantity, 0);
        const stats = {
            pages: jobPages.length,
            uniqueFiles: requestedFiles.length,
            totalPieces,
            utilization: jobPages.length > 0 ? jobPages.reduce((sum, p) => sum + (p.utilization || 0), 0) / jobPages.length : 0
        };

        // Setze dtf_printed_at auf alle betroffenen Orders (Druck-Datum)
        if (orderIds.length > 0) {
            const now = new Date().toISOString();
            const updateStmt = db.prepare(`UPDATE orders SET dtf_printed_at = ? WHERE id = ?`);
            const tx = db.transaction((ids: string[]) => {
                for (const id of ids) updateStmt.run(now, id);
            });
            tx(orderIds);
        }

        db.prepare(`
            UPDATE dtf_jobs
            SET pdf_urls = ?, pages_json = ?, order_ids_json = ?, stats_json = ?, status = 'completed', error = NULL
            WHERE id = ?
        `).run(
            JSON.stringify(generatedUrls),
            JSON.stringify(jobPages),
            JSON.stringify(orderIds),
            JSON.stringify(stats),
            jobId
        );
    } catch (error: any) {
        console.error(`DTF Generation Error (Job ${jobId}):`, error);
        try {
            db.prepare(`UPDATE dtf_jobs SET status = 'failed', error = ? WHERE id = ?`).run(String(error?.message || error), jobId);
        } catch {}
    }
}

export default router;
