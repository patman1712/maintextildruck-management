import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs-extra';
import db, { DATA_DIR } from '../db.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

const router = Router();
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.ensureDirSync(UPLOAD_DIR);

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, UPLOAD_DIR);
  },
  filename: function (req, file, cb) {
    // Decode original name to avoid encoding issues
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    // Sanitize filename to avoid filesystem issues
    const safeName = originalName.replace(/[^a-zA-Z0-9.-]/g, '_');
    const timestamp = Date.now();
    cb(null, `${timestamp}_${safeName}`);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max pro Datei
  },
});

// Prüft, ob eine PDF-Datei vollständig und gültig ist.
// Liefert { valid, error }. Bei ungültigen PDFs wird die Datei sofort gelöscht.
const validatePdfAndCleanup = async (filePath: string): Promise<{ valid: boolean; error?: string }> => {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size < 20) {
      await fs.remove(filePath);
      return { valid: false, error: 'Datei zu klein (möglicherweise unvollständiger Upload)' };
    }

    const fd = await fs.open(filePath, 'r');
    try {
      // Header prüfen
      const headerBuf = Buffer.alloc(5);
      await fs.read(fd, headerBuf, 0, 5, 0);
      if (headerBuf.toString('ascii') !== '%PDF-') {
        await fs.close(fd);
        await fs.remove(filePath);
        return { valid: false, error: 'Keine gültige PDF-Datei (Header fehlt)' };
      }

      // Footer prüfen (%%EOF muss am Ende stehen)
      const tailSize = Math.min(2048, stat.size);
      const tailBuf = Buffer.alloc(tailSize);
      await fs.read(fd, tailBuf, 0, tailSize, stat.size - tailSize);
      await fs.close(fd);

      if (!tailBuf.toString('latin1').includes('%%EOF')) {
        await fs.remove(filePath);
        return { valid: false, error: 'PDF unvollständig (%%EOF Marker fehlt – Upload wahrscheinlich abgebrochen)' };
      }
    } catch (e) {
      try { await fs.close(fd); } catch {}
      await fs.remove(filePath);
      return { valid: false, error: 'PDF konnte nicht gelesen werden' };
    }

    return { valid: true };
  } catch (e: any) {
    return { valid: false, error: e?.message || 'Unbekannter Fehler' };
  }
};

// Löst eine "/uploads/..."-URL sicher auf einen absoluten Pfad unterhalb von UPLOAD_DIR auf.
// Wichtig für verschachtelte Pfade (z. B. /uploads/shopware_cache/<kunde>/<produkt>/<datei>),
// die mit path.basename() fälschlich als "fehlend" erkannt würden.
const resolveUploadPath = (url: string): string | null => {
  if (!url.startsWith('/uploads/')) return null;
  const relative = url.replace(/^\/uploads\//, '');
  const fullPath = path.join(UPLOAD_DIR, relative);
  if (!fullPath.startsWith(UPLOAD_DIR)) return null;
  return fullPath;
};

// Helper to generate thumbnails
const generateThumbnail = async (file: Express.Multer.File) => {
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    let thumbnail = undefined;
    const inputPath = path.join(UPLOAD_DIR, file.filename);
    const thumbName = `${file.filename}_thumb`; // Base name for thumb
    
    try {
        if (file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf')) {
            const thumbOutputPath = path.join(UPLOAD_DIR, thumbName);
            
            try {
                await execFileAsync('pdftocairo', [
                    '-png', '-singlefile', '-transp', '-scale-to', '300',
                    inputPath, thumbOutputPath
                ]);
            } catch (e1) {
                try {
                    // Manche PDFs unterstützen keinen Transparenz-Export → ohne -transp
                    await execFileAsync('pdftocairo', [
                        '-png', '-singlefile', '-scale-to', '300',
                        inputPath, thumbOutputPath
                    ]);
                } catch (e2) {
                    // Letztes Fallback: pdftoppm
                    await execFileAsync('pdftoppm', [
                        '-png', '-singlefile', '-scale-to', '300',
                        inputPath, thumbOutputPath
                    ]);
                }
            }
            
            thumbnail = `/uploads/${thumbName}.png`;
        } else if (file.mimetype.startsWith('image/')) {
            // Use sharp for images
            const thumbOutputPath = path.join(UPLOAD_DIR, `${thumbName}.png`); // Explicit png extension
            
            await sharp(inputPath)
                .resize(300, 300, {
                    fit: 'contain',
                    background: { r: 255, g: 255, b: 255, alpha: 0 }
                })
                .toFile(thumbOutputPath);
                
            thumbnail = `/uploads/${thumbName}.png`;
        }
    } catch (e) {
        console.error('Thumbnail generation failed:', e);
    }

    // Metadaten der Originaldatei ermitteln (für die Qualitätsanzeige im Shopmanager).
    // Wichtig: Das Thumbnail dient nur der Vorschau; die Originaldatei bleibt in
    // voller Auflösung gespeichert (kein Downscale des Originals).
    let width: number | undefined;
    let height: number | undefined;
    let format: string | undefined;
    let size: number | undefined;
    try {
        const stat = await fs.stat(inputPath);
        size = stat.size;
        const meta = await sharp(inputPath).metadata();
        width = meta.width;
        height = meta.height;
        format = meta.format;
    } catch { /* Metadaten sind optional */ }

    return {
        originalName,
        filename: file.filename,
        path: `/uploads/${file.filename}`,
        thumbnail,
        width,
        height,
        format,
        size
    };
};

// POST /api/upload
router.post('/', (req: Request, res: Response, next: NextFunction) => {
  upload.fields([
    { name: 'preview', maxCount: 20 },
    { name: 'print', maxCount: 20 },
    { name: 'vector', maxCount: 20 },
    { name: 'internal', maxCount: 20 },
    { name: 'photoshop', maxCount: 20 }
  ])(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Datei zu groß. Maximal 500MB pro Datei erlaubt.',
          field: err.field
        });
      }
      return res.status(400).json({ success: false, error: err.message || 'Upload fehlgeschlagen' });
    }
    next();
  });
}, async (req: Request, res: Response) => {
  const files = req.files as { [fieldname: string]: Express.Multer.File[] };
  const result: any = { preview: [], print: [], vector: [], internal: [], photoshop: [] };
  const errors: string[] = [];

  // Alle hochgeladenen Dateien sammeln und PDFs validieren
  const allUploaded: Express.Multer.File[] = [];
  if (files) {
    for (const key of ['preview', 'print', 'vector', 'internal', 'photoshop'] as const) {
      if (files[key]) allUploaded.push(...files[key]);
    }
  }

  // PDFs validieren (Header + Footer). Ungültige werden sofort gelöscht.
  for (const file of allUploaded) {
    const isPdf = file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      const check = await validatePdfAndCleanup(file.path);
      if (!check.valid) {
        errors.push(`${file.originalname}: ${check.error}`);
      }
    }
  }

  // Dateien, die bei der Validierung gelöscht wurden, aus der Verarbeitung entfernen
  const filterValid = (arr?: Express.Multer.File[]) =>
    arr?.filter(f => fs.pathExistsSync(f.path)) || [];

  if (files) {
    if (files.preview) {
      result.preview = await Promise.all(filterValid(files.preview).map(generateThumbnail));
    }
    if (files.print) {
      result.print = await Promise.all(filterValid(files.print).map(generateThumbnail));
    }
    if (files.vector) {
      result.vector = filterValid(files.vector).map(f => ({
        originalName: Buffer.from(f.originalname, 'latin1').toString('utf8'),
        filename: f.filename,
        path: `/uploads/${f.filename}`
      }));
    }
    if (files.internal) {
      result.internal = await Promise.all(filterValid(files.internal).map(generateThumbnail));
    }
    if (files.photoshop) {
        result.photoshop = await Promise.all(filterValid(files.photoshop).map(generateThumbnail));
    }
  }

  // Wenn Fehler auftraten, zusammen mit dem Ergebnis zurückgeben
  if (errors.length > 0) {
    res.status(207).json({
      success: false,
      message: `${errors.length} Datei(en) konnten nicht gespeichert werden`,
      errors,
      files: result
    });
    return;
  }

  res.json({ success: true, files: result });
});

// POST /api/upload/regenerate-thumbnails
// Helper to fix missing thumbnails for existing PDF files
router.post('/regenerate-thumbnails', async (req: Request, res: Response) => {
    // Check for force/debug params in query or body
    const force = req.body.force === true || req.query.force === 'true';
    const debug = req.body.debug === true || req.query.debug === 'true';
    const debugLogs: any[] = [];
    
    console.log(`Starting thumbnail regeneration (force: ${force}, debug: ${debug})...`);
    
    try {
        const orders = db.prepare('SELECT id, files FROM orders').all() as { id: string, files: string }[];
        const ordersCount = orders.length;
        let totalUpdated = 0;
        
        console.log(`Found ${ordersCount} orders to check.`);

        for (const order of orders) {
            let files: any[] = [];
            try {
                files = JSON.parse(order.files || '[]');
            } catch (e) {
                if (debug) debugLogs.push({ orderId: order.id, error: 'JSON Parse Error' });
                continue;
            }

            let orderUpdated = false;
            for (const file of files) {
                // Support both url and path fields
                const fileUrl = file.url || file.path;
                if (!fileUrl) continue;

                // Extract filename properly: handle both /uploads/filename and just filename
                const filename = path.basename(fileUrl);
                
                // FORCE PATH:
                const inputPath = path.join(UPLOAD_DIR, filename);

                // Determine file type
                const isPdf = filename.toLowerCase().endsWith('.pdf') || (file.name && file.name.toLowerCase().endsWith('.pdf'));
                const isImage = filename.match(/\.(jpg|jpeg|png|webp)$/i) || (file.name && file.name.match(/\.(jpg|jpeg|png|webp)$/i));
                
                if (isPdf || isImage) {
                     const fileExists = await fs.pathExists(inputPath);
                     const currentThumb = file.thumbnail || "";
                     
                     // We consider a thumbnail valid if it exists and looks like a thumbnail path
                     // But if 'force' is true, we ignore this.
                     const hasThumb = currentThumb && currentThumb !== "";
                     
                     // Debug logging for this file
                     if (debug) {
                         debugLogs.push({
                             type: 'order_file',
                             orderId: order.id,
                             filename,
                             inputPath,
                             exists: fileExists,
                             isPdf,
                             isImage,
                             currentThumb,
                             hasThumb,
                             willRegenerate: (force || !hasThumb) && fileExists
                         });
                     }
                     
                     if (fileExists && (force || !hasThumb)) {
                            try {
                                console.log(`Generating thumbnail for ${filename}...`);
                                const thumbName = `${filename}_thumb`;
                                let thumbOutputPath = "";
                                
                                if (isPdf) {
                                    thumbOutputPath = path.join(UPLOAD_DIR, thumbName);
                                    try {
                                        await execFileAsync('pdftocairo', [
                                            '-png', '-singlefile', '-transp', '-scale-to', '300',
                                            inputPath, thumbOutputPath
                                        ]);
                                    } catch {
                                        try {
                                            await execFileAsync('pdftocairo', [
                                                '-png', '-singlefile', '-scale-to', '300',
                                                inputPath, thumbOutputPath
                                            ]);
                                        } catch {
                                            await execFileAsync('pdftoppm', [
                                                '-png', '-singlefile', '-scale-to', '300',
                                                inputPath, thumbOutputPath
                                            ]);
                                        }
                                    }
                                } else {
                                    // Generate thumbnail for Image
                                    thumbOutputPath = path.join(UPLOAD_DIR, `${thumbName}.png`);
                                    await sharp(inputPath)
                                        .resize(300, 300, {
                                            fit: 'contain',
                                            background: { r: 255, g: 255, b: 255, alpha: 0 }
                                        })
                                        .toFile(thumbOutputPath);
                                }
                                
                                const thumbUrl = `/uploads/${thumbName}.png`;
                                file.thumbnail = thumbUrl;
                                
                                // Also update legacy thumbnail_url if present
                                if (file.thumbnail_url !== undefined) file.thumbnail_url = thumbUrl;

                                try {
                                    db.prepare('UPDATE files SET thumbnail = COALESCE(?, thumbnail) WHERE path = ?').run(thumbUrl, fileUrl);
                                } catch {
                                }
                                
                                orderUpdated = true;
                                totalUpdated++;
                            } catch (e: any) {
                                console.error(`Failed to regenerate thumbnail for ${filename}:`, e);
                                if (debug) debugLogs.push({ filename, error: 'Generation Failed', details: e.message });
                            }
                    } else if (!fileExists && (force || !hasThumb)) {
                        console.log(`File not found on disk: ${inputPath} (UPLOAD_DIR: ${UPLOAD_DIR})`);
                    }
                }
            }

            if (orderUpdated) {
                db.prepare('UPDATE orders SET files = ? WHERE id = ?').run(JSON.stringify(files), order.id);
            }
        }
        
        // Also regenerate for customer products
        console.log('Checking customer products...');
        const productFiles = db.prepare('SELECT id, file_url, file_name, thumbnail_url FROM customer_product_files').all() as { id: string, file_url: string, file_name: string, thumbnail_url: string }[];
        let productsUpdated = 0;
        
        for (const file of productFiles) {
            const fileUrl = file.file_url;
            if (!fileUrl) continue;
            
            const filename = path.basename(fileUrl);
            const inputPath = path.join(UPLOAD_DIR, filename);
            
            const isPdf = filename.toLowerCase().endsWith('.pdf') || (file.file_name && file.file_name.toLowerCase().endsWith('.pdf'));
            const isImage = filename.match(/\.(jpg|jpeg|png|webp)$/i) || (file.file_name && file.file_name.match(/\.(jpg|jpeg|png|webp)$/i));
            
            if (isPdf || isImage) {
                const fileExists = await fs.pathExists(inputPath);
                const currentThumb = file.thumbnail_url || "";
                const hasThumb = currentThumb && currentThumb !== "";
                
                if (debug) {
                     debugLogs.push({
                         type: 'product_file',
                         fileId: file.id,
                         filename,
                         inputPath,
                         exists: fileExists,
                         currentThumb,
                         hasThumb,
                         willRegenerate: (force || !hasThumb) && fileExists
                     });
                }
                
                if (fileExists && (force || !hasThumb)) {
                    try {
                        console.log(`Generating product thumbnail for ${filename}...`);
                        const thumbName = `${filename}_thumb`;
                        let thumbOutputPath = "";
                        
                        if (isPdf) {
                            thumbOutputPath = path.join(UPLOAD_DIR, thumbName);
                            try {
                                await execFileAsync('pdftocairo', [
                                    '-png',
                                    '-singlefile',
                                    '-transp',
                                    '-scale-to', '300',
                                    inputPath,
                                    thumbOutputPath
                                ]);
                            } catch {
                                await execFileAsync('pdftoppm', [
                                    '-png',
                                    '-singlefile',
                                    '-scale-to', '300',
                                    inputPath,
                                    thumbOutputPath
                                ]);
                            }
                        } else {
                            thumbOutputPath = path.join(UPLOAD_DIR, `${thumbName}.png`);
                            await sharp(inputPath)
                                .resize(300, 300, {
                                    fit: 'contain',
                                    background: { r: 255, g: 255, b: 255, alpha: 0 }
                                })
                                .toFile(thumbOutputPath);
                        }
                        
                        const thumbUrl = `/uploads/${thumbName}.png`;
                        
                        // Update the record
                        db.prepare('UPDATE customer_product_files SET thumbnail_url = ? WHERE id = ?').run(thumbUrl, file.id);
                        productsUpdated++;
                    } catch (e: any) {
                        console.error(`Failed to regenerate product thumbnail for ${filename}:`, e);
                         if (debug) debugLogs.push({ filename, error: 'Product Generation Failed', details: e.message });
                    }
                }
            }
        }

        console.log('Checking files table...');
        const filesTableRows = db.prepare('SELECT id, path, name, thumbnail FROM files').all() as { id: string, path: string, name: string, thumbnail: string }[];
        let filesTableUpdated = 0;

        for (const row of filesTableRows) {
            const fileUrl = row.path;
            if (!fileUrl) continue;

            const filename = path.basename(fileUrl);
            const inputPath = path.join(UPLOAD_DIR, filename);

            const isPdf = filename.toLowerCase().endsWith('.pdf') || (row.name && row.name.toLowerCase().endsWith('.pdf'));
            const isImage = filename.match(/\.(jpg|jpeg|png|webp)$/i) || (row.name && row.name.match(/\.(jpg|jpeg|png|webp)$/i));

            if (!isPdf && !isImage) continue;

            const fileExists = await fs.pathExists(inputPath);
            const currentThumb = row.thumbnail || '';
            const hasThumb = currentThumb && currentThumb !== '';

            if (debug) {
                debugLogs.push({
                    type: 'files_table',
                    fileId: row.id,
                    filename,
                    inputPath,
                    exists: fileExists,
                    currentThumb,
                    hasThumb,
                    willRegenerate: (force || !hasThumb) && fileExists
                });
            }

            if (fileExists && (force || !hasThumb)) {
                try {
                    console.log(`Generating files-table thumbnail for ${filename}...`);
                    const thumbName = `${filename}_thumb`;
                    let thumbOutputPath = '';

                    if (isPdf) {
                        thumbOutputPath = path.join(UPLOAD_DIR, thumbName);
                        try {
                            await execFileAsync('pdftoppm', [
                                '-png',
                                '-singlefile',
                                '-transp',
                                '-scale-to', '300',
                                inputPath,
                                thumbOutputPath
                            ]);
                        } catch {
                            const pngOut = path.join(UPLOAD_DIR, `${thumbName}.png`);
                            await sharp(inputPath, { density: 150 })
                                .resize(300, 300, {
                                    fit: 'contain',
                                    background: { r: 255, g: 255, b: 255, alpha: 0 }
                                })
                                .png()
                                .toFile(pngOut);
                        }
                    } else {
                        thumbOutputPath = path.join(UPLOAD_DIR, `${thumbName}.png`);
                        await sharp(inputPath)
                            .resize(300, 300, {
                                fit: 'contain',
                                background: { r: 255, g: 255, b: 255, alpha: 0 }
                            })
                            .toFile(thumbOutputPath);
                    }

                    const thumbUrl = `/uploads/${thumbName}.png`;
                    db.prepare('UPDATE files SET thumbnail = ? WHERE id = ?').run(thumbUrl, row.id);
                    filesTableUpdated++;
                } catch (e: any) {
                    console.error(`Failed to regenerate files-table thumbnail for ${filename}:`, e);
                    if (debug) debugLogs.push({ filename, error: 'Files Table Generation Failed', details: e.message });
                }
            }
        }
        
        console.log(`Finished. Orders updated: ${totalUpdated}, Products updated: ${productsUpdated}, Files table updated: ${filesTableUpdated}`);
        
        res.json({ 
            success: true, 
            updated: totalUpdated, 
            productsUpdated, 
            filesTableUpdated,
            ordersFound: ordersCount,
            logs: debug ? debugLogs : undefined
        });
    } catch (error: any) {
        console.error('Error regenerating thumbnails:', error);
        res.status(500).json({ success: false, error: error.message || 'Regeneration failed', logs: debug ? debugLogs : undefined });
    }
});

// POST /api/upload/delete
// Expects JSON body: { filePath: string }
// filePath is like "/uploads/filename.ext"
router.post('/delete', async (req: Request, res: Response) => {
    try {
        const { filePath } = req.body;
        
        if (!filePath) {
            res.status(400).json({ success: false, error: 'No file path provided' });
            return;
        }

        // Extract filename from path (e.g., /uploads/foo.png -> foo.png)
        const filename = path.basename(filePath);
        const fullPath = path.join(UPLOAD_DIR, filename);

        // Security check: ensure the file is within UPLOAD_DIR
        if (!fullPath.startsWith(UPLOAD_DIR)) {
            res.status(403).json({ success: false, error: 'Invalid file path' });
            return;
        }

        if (await fs.pathExists(fullPath)) {
            await fs.remove(fullPath);
            
            // Also try to remove thumbnail if it exists
            // Thumbnail convention: filename_thumb.png
            // Check if this was a PDF (or just check for thumb blindly)
            const thumbName = `${filename}_thumb.png`;
            const thumbPath = path.join(UPLOAD_DIR, thumbName);
            if (await fs.pathExists(thumbPath)) {
                await fs.remove(thumbPath);
            }
            
            res.json({ success: true });
        } else {
            // File not found, but we can consider it "deleted"
            res.json({ success: true, message: 'File not found, assumed deleted' });
        }
    } catch (error) {
        console.error('Error deleting file:', error);
        res.status(500).json({ success: false, error: 'Delete failed' });
    }
});

// POST /api/upload/delete-pdf
// Expects JSON body: { filename: string }
router.post('/delete-pdf', async (req: Request, res: Response) => {
    try {
        const { filename } = req.body;
        
        if (!filename) {
            res.status(400).json({ success: false, error: 'No filename provided' });
            return;
        }

        const fullPath = path.join(UPLOAD_DIR, filename);

        // Security check
        if (!fullPath.startsWith(UPLOAD_DIR)) {
            res.status(403).json({ success: false, error: 'Invalid file path' });
            return;
        }

        if (await fs.pathExists(fullPath)) {
            await fs.remove(fullPath);
        }
        
        const thumbName = `${filename}_thumb.png`;
        const thumbPath = path.join(UPLOAD_DIR, thumbName);
        if (await fs.pathExists(thumbPath)) {
            await fs.remove(thumbPath);
        }
        
        res.json({ success: true });
    } catch (error) {
        console.error('Error deleting PDF:', error);
        res.status(500).json({ success: false, error: 'Delete failed' });
    }
});

// GET /api/upload/list-pdfs
router.get('/list-pdfs', async (req: Request, res: Response) => {
    try {
        const files = await fs.readdir(UPLOAD_DIR);
        const pdfs = await Promise.all(files
            .filter(f => f.startsWith('DTF_Job_') && f.endsWith('.pdf'))
            .map(async f => {
                const stat = await fs.stat(path.join(UPLOAD_DIR, f));
                const thumbName = `${f}_thumb.png`;
                const thumbPath = path.join(UPLOAD_DIR, thumbName);
                
                let hasThumb = await fs.pathExists(thumbPath);
                
                // If missing, try to generate it now
                if (!hasThumb) {
                    try {
                        const inputPath = path.join(UPLOAD_DIR, f);
                        // Output root for pdftoppm (it appends .png)
                        const thumbRoot = path.join(UPLOAD_DIR, `${f}_thumb`);
                        
                        await execFileAsync('pdftoppm', [
                            '-png',
                            '-singlefile',
                            '-scale-to', '300',
                            inputPath,
                            thumbRoot
                        ]);
                        hasThumb = await fs.pathExists(thumbPath);
                    } catch (e) {
                        console.error('Failed to generate missing thumbnail during list:', f, e);
                    }
                }

                return {
                    name: f,
                    url: `/uploads/${f}`,
                    date: stat.mtime.toISOString(),
                    thumbnail: hasThumb ? `/uploads/${thumbName}` : null
                };
            }));
            
        // Sort by date desc
        pdfs.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        
        res.json({ success: true, files: pdfs });
    } catch (error) {
        console.error('Error listing PDFs:', error);
        res.status(500).json({ success: false, error: 'List failed' });
    }
});

// GET /api/upload/thumb?url=/uploads/filename.pdf
// Generates a thumbnail on-demand (cached on disk) and redirects to /uploads/<filename>_thumb.png
router.get('/thumb', async (req: Request, res: Response) => {
    try {
        const fileUrl = String(req.query.url || '');
        const debug = req.query.debug === '1' || req.query.debug === 'true';
        if (!fileUrl || !fileUrl.startsWith('/uploads/')) {
            res.status(400).json({ success: false, error: 'Invalid url' });
            return;
        }

        const filename = path.basename(fileUrl);
        const inputPath = path.join(UPLOAD_DIR, filename);
        if (!inputPath.startsWith(UPLOAD_DIR)) {
            res.status(403).json({ success: false, error: 'Invalid file path' });
            return;
        }

        const thumbFilename = `${filename}_thumb.png`;
        const thumbPath = path.join(UPLOAD_DIR, thumbFilename);
        if (thumbPath.startsWith(UPLOAD_DIR) && await fs.pathExists(thumbPath)) {
            res.redirect(302, `/uploads/${thumbFilename}`);
            return;
        }

        const exists = await fs.pathExists(inputPath);
        if (!exists) {
            res.status(404).json({ success: false, error: 'File not found' });
            return;
        }

        const isPdf = filename.toLowerCase().endsWith('.pdf');
        const isImage = filename.match(/\.(jpg|jpeg|png|webp)$/i);
        if (!isPdf && !isImage) {
            res.status(400).json({ success: false, error: 'Unsupported file type' });
            return;
        }

        const thumbRoot = path.join(UPLOAD_DIR, `${filename}_thumb`);
        let pdftoppmError: string | null = null;
        let sharpError: string | null = null;

        // Generiert ein PDF-Thumbnail mit mehreren Fallback-Strategien:
        // 1. pdftocairo mit transparentem Hintergrund (-transp)
        // 2. pdftocairo ohne -transp (manche PDFs unterstützen keinen Transparenz-Export)
        // 3. pdftoppm als letztes Fallback
        const generatePdfThumb = async (): Promise<void> => {
            try {
                await execFileAsync('pdftocairo', [
                    '-png', '-singlefile', '-transp', '-scale-to', '300',
                    inputPath, thumbRoot
                ]);
            } catch (e: any) {
                pdftoppmError = `pdftocairo -transp: ${e?.message || String(e)}`;
                try {
                    await execFileAsync('pdftocairo', [
                        '-png', '-singlefile', '-scale-to', '300',
                        inputPath, thumbRoot
                    ]);
                } catch (e2: any) {
                    pdftoppmError += ` | pdftocairo: ${e2?.message || String(e2)}`;
                    await execFileAsync('pdftoppm', [
                        '-png', '-singlefile', '-scale-to', '300',
                        inputPath, thumbRoot
                    ]);
                }
            }
        };

        try {
            if (isPdf) {
                await generatePdfThumb();
            } else {
                await sharp(inputPath)
                    .resize(300, 300, {
                        fit: 'contain',
                        background: { r: 255, g: 255, b: 255, alpha: 0 }
                    })
                    .toFile(thumbPath);
            }
        } catch (e: any) {
            sharpError = e?.message || String(e);
            console.error('Failed to generate thumbnail on-demand:', filename, e);
        }

        if (thumbPath.startsWith(UPLOAD_DIR) && await fs.pathExists(thumbPath)) {
            res.redirect(302, `/uploads/${thumbFilename}`);
            return;
        }

        res.status(500).json({ 
            success: false, 
            error: 'Thumbnail generation failed',
            details: debug ? { pdftoppmError, sharpError } : undefined
        });
    } catch (error: any) {
        console.error('Error generating thumbnail:', error);
        res.status(500).json({ success: false, error: error.message || 'Thumbnail failed' });
    }
});

// GET /api/upload/check-integrity?url=/uploads/filename.pdf
// Prüft, ob eine Datei auf der Festplatte existiert und (bei PDFs) gültig ist.
router.get('/check-integrity', async (req: Request, res: Response) => {
    try {
        const fileUrl = String(req.query.url || '');
        if (!fileUrl || !fileUrl.startsWith('/uploads/')) {
            res.status(400).json({ success: false, error: 'Invalid url' });
            return;
        }

        const filename = path.basename(fileUrl);
        const filePath = resolveUploadPath(fileUrl);
        if (!filePath) {
            res.status(403).json({ success: false, error: 'Invalid file path' });
            return;
        }

        const exists = await fs.pathExists(filePath);
        if (!exists) {
            res.json({
                success: false,
                error: 'File not found on disk',
                filename,
                exists: false
            });
            return;
        }

        const stat = await fs.stat(filePath);
        const isPdf = filename.toLowerCase().endsWith('.pdf');

        let pdfHeaderValid = null;
        let pdfFooterValid = null;
        if (isPdf) {
            const fd = await fs.open(filePath, 'r');
            try {
                const headerBuf = Buffer.alloc(5);
                await fs.read(fd, headerBuf, 0, 5, 0);
                pdfHeaderValid = headerBuf.toString('ascii') === '%PDF-';

                // Letzte 1024 Bytes auf %%EOF prüfen
                const tailSize = Math.min(1024, stat.size);
                const tailBuf = Buffer.alloc(tailSize);
                await fs.read(fd, tailBuf, 0, tailSize, stat.size - tailSize);
                pdfFooterValid = tailBuf.toString('latin1').includes('%%EOF');
            } finally {
                await fs.close(fd);
            }
        }

        res.json({
            success: true,
            filename,
            exists: true,
            size: stat.size,
            isPdf,
            pdfHeaderValid,
            pdfFooterValid,
            isIntact: isPdf ? (pdfHeaderValid && pdfFooterValid) : true,
            modified: stat.mtime.toISOString()
        });
    } catch (error: any) {
        console.error('Integrity check failed:', error);
        res.status(500).json({ success: false, error: error.message || 'Check failed' });
    }
});

// GET /api/upload/scan-corrupted
// Scannt alle in der DB gespeicherten Dateien und meldet korrupte/fehlende PDFs.
router.get('/scan-corrupted', async (req: Request, res: Response) => {
    try {
        // Alle eindeutigen Datei-URLs aus den relevanten Tabellen sammeln
        const urls = new Set<string>();

        // 1. files Tabelle
        try {
            const rows = db.prepare('SELECT DISTINCT path FROM files WHERE path IS NOT NULL').all() as { path: string }[];
            rows.forEach(r => r.path && urls.add(r.path));
        } catch {}

        // 2. orders.files (JSON)
        try {
            const orders = db.prepare('SELECT files FROM orders WHERE files IS NOT NULL').all() as { files: string }[];
            for (const o of orders) {
                try {
                    const arr = JSON.parse(o.files);
                    if (Array.isArray(arr)) arr.forEach((f: any) => f.url && urls.add(f.url));
                } catch {}
            }
        } catch {}

        // 3. customer_product_files
        try {
            const rows = db.prepare('SELECT DISTINCT file_url FROM customer_product_files WHERE file_url IS NOT NULL').all() as { file_url: string }[];
            rows.forEach(r => r.file_url && urls.add(r.file_url));
        } catch {}

        const corrupted: Array<{ url: string; reason: string; size?: number }> = [];
        const ok: string[] = [];

        for (const url of urls) {
            if (!url.startsWith('/uploads/')) continue;
            const filename = path.basename(url);
            const filePath = resolveUploadPath(url);
            if (!filePath) continue;

            const exists = await fs.pathExists(filePath);
            if (!exists) {
                corrupted.push({ url, reason: 'Datei nicht auf Festplatte gefunden' });
                continue;
            }

            const isPdf = filename.toLowerCase().endsWith('.pdf');
            if (!isPdf) {
                ok.push(url);
                continue;
            }

            const stat = await fs.stat(filePath);
            if (stat.size < 20) {
                corrupted.push({ url, reason: 'Datei zu klein (unvollständig)', size: stat.size });
                continue;
            }

            try {
                const fd = await fs.open(filePath, 'r');
                try {
                    const headerBuf = Buffer.alloc(5);
                    await fs.read(fd, headerBuf, 0, 5, 0);
                    if (headerBuf.toString('ascii') !== '%PDF-') {
                        corrupted.push({ url, reason: 'Ungültiger PDF-Header', size: stat.size });
                        continue;
                    }
                    const tailSize = Math.min(2048, stat.size);
                    const tailBuf = Buffer.alloc(tailSize);
                    await fs.read(fd, tailBuf, 0, tailSize, stat.size - tailSize);
                    if (!tailBuf.toString('latin1').includes('%%EOF')) {
                        corrupted.push({ url, reason: 'PDF unvollständig (%%EOF fehlt)', size: stat.size });
                        continue;
                    }
                } finally {
                    await fs.close(fd);
                }
                ok.push(url);
            } catch {
                corrupted.push({ url, reason: 'PDF konnte nicht gelesen werden', size: stat.size });
            }
        }

        res.json({
            success: true,
            total: urls.size,
            ok: ok.length,
            corrupted: corrupted.length,
            corruptedFiles: corrupted
        });
    } catch (error: any) {
        console.error('Scan failed:', error);
        res.status(500).json({ success: false, error: error.message || 'Scan failed' });
    }
});

// POST /api/upload/cleanup-corrupted
// Entfernt alle korrupten/fehlenden Dateien aus der Datenbank,
// damit sie im System nicht mehr sichtbar sind.
// 0-Byte-Dateien werden zusätzlich von der Festplatte gelöscht.
router.post('/cleanup-corrupted', async (req: Request, res: Response) => {
    try {
        const urls = new Set<string>();

        // Alle Datei-URLs aus den relevanten Tabellen sammeln
        try {
            const rows = db.prepare('SELECT DISTINCT path FROM files WHERE path IS NOT NULL').all() as { path: string }[];
            rows.forEach(r => r.path && urls.add(r.path));
        } catch {}
        try {
            const orders = db.prepare('SELECT files FROM orders WHERE files IS NOT NULL').all() as { files: string }[];
            for (const o of orders) {
                try {
                    const arr = JSON.parse(o.files);
                    if (Array.isArray(arr)) arr.forEach((f: any) => f.url && urls.add(f.url));
                } catch {}
            }
        } catch {}
        try {
            const rows = db.prepare('SELECT DISTINCT file_url FROM customer_product_files WHERE file_url IS NOT NULL').all() as { file_url: string }[];
            rows.forEach(r => r.file_url && urls.add(r.file_url));
        } catch {}

        const toRemove: Array<{ url: string; reason: string }> = [];

        for (const url of urls) {
            if (!url.startsWith('/uploads/')) continue;
            const filename = path.basename(url);
            const filePath = resolveUploadPath(url);
            if (!filePath) continue;

            const exists = await fs.pathExists(filePath);
            if (!exists) {
                toRemove.push({ url, reason: 'Datei nicht auf Festplatte gefunden' });
                continue;
            }

            const isPdf = filename.toLowerCase().endsWith('.pdf');
            if (!isPdf) continue;

            const stat = await fs.stat(filePath);
            if (stat.size < 20) {
                toRemove.push({ url, reason: `Datei zu klein (${stat.size} Bytes)` });
                continue;
            }

            try {
                const fd = await fs.open(filePath, 'r');
                try {
                    const headerBuf = Buffer.alloc(5);
                    await fs.read(fd, headerBuf, 0, 5, 0);
                    if (headerBuf.toString('ascii') !== '%PDF-') {
                        toRemove.push({ url, reason: 'Ungültiger PDF-Header' });
                        continue;
                    }
                    const tailSize = Math.min(2048, stat.size);
                    const tailBuf = Buffer.alloc(tailSize);
                    await fs.read(fd, tailBuf, 0, tailSize, stat.size - tailSize);
                    if (!tailBuf.toString('latin1').includes('%%EOF')) {
                        toRemove.push({ url, reason: 'PDF unvollständig (%%EOF fehlt)' });
                        continue;
                    }
                } finally {
                    await fs.close(fd);
                }
            } catch {
                toRemove.push({ url, reason: 'PDF konnte nicht gelesen werden' });
            }
        }

        // DB-Referenzen entfernen
        let filesTableDeleted = 0;
        let ordersUpdated = 0;
        let productFilesDeleted = 0;
        let assignmentsDeleted = 0;
        let diskFilesDeleted = 0;

        for (const { url } of toRemove) {
            // 1. files Tabelle
            try {
                const result = db.prepare('DELETE FROM files WHERE path = ?').run(url);
                filesTableDeleted += result.changes;
            } catch {}

            // 2. orders.files (JSON)
            try {
                const orders = db.prepare('SELECT id, files FROM orders WHERE files LIKE ?').all(`%${url}%`) as { id: string; files: string }[];
                for (const order of orders) {
                    let files: any[] = [];
                    try { files = JSON.parse(order.files || '[]'); } catch { files = []; }
                    const updated = files.filter((f: any) => f?.url !== url);
                    if (updated.length !== files.length) {
                        db.prepare('UPDATE orders SET files = ? WHERE id = ?').run(JSON.stringify(updated), order.id);
                        ordersUpdated++;
                    }
                }
            } catch {}

            // 3. customer_product_files
            try {
                const result = db.prepare('DELETE FROM customer_product_files WHERE file_url = ? OR thumbnail_url = ?').run(url, url);
                productFilesDeleted += result.changes;
            } catch {}

            // 4. customer_file_assignments
            try {
                const result = db.prepare('DELETE FROM customer_file_assignments WHERE file_url = ?').run(url);
                assignmentsDeleted += result.changes;
            } catch {}

            // 5. Datei von der Festplatte löschen (falls sie noch existiert, z.B. 0-Byte-Dateien)
            if (url.startsWith('/uploads/')) {
                const relative = url.replace(/^\/uploads\//, '');
                const fullPath = path.join(UPLOAD_DIR, relative);
                if (fullPath.startsWith(UPLOAD_DIR) && await fs.pathExists(fullPath)) {
                    await fs.remove(fullPath);
                    diskFilesDeleted++;
                    // Thumbnail ebenfalls löschen
                    const thumbPath = path.join(UPLOAD_DIR, `${relative}_thumb.png`);
                    if (thumbPath.startsWith(UPLOAD_DIR) && await fs.pathExists(thumbPath)) {
                        await fs.remove(thumbPath);
                    }
                }
            }
        }

        res.json({
            success: true,
            removed: toRemove.length,
            details: {
                filesTableDeleted,
                ordersUpdated,
                productFilesDeleted,
                assignmentsDeleted,
                diskFilesDeleted
            },
            removedFiles: toRemove
        });
    } catch (error: any) {
        console.error('Cleanup failed:', error);
        res.status(500).json({ success: false, error: error.message || 'Cleanup failed' });
    }
});

// POST /api/upload/restore-cached-images?customerId=<optional>
// Rekonstruiert customer_product_files-Einträge (type 'view') aus den lokal
// gecachten Shopware-Bildern unter /uploads/shopware_cache/<kunde>/<produkt>/<datei>.
// Hintergrund: Ein fehlerhafter Cleanup hat verschachtelte Pfade als "fehlend"
// erkannt und die DB-Einträge (samt shop_product_images per CASCADE) entfernt.
// Die Dateien selbst bleiben dabei teilweise erhalten und werden hier wieder verknüpft.
router.post('/restore-cached-images', async (req: Request, res: Response) => {
    try {
        const onlyCustomer = String(req.query.customerId || '').trim();
        const cacheRoot = path.join(UPLOAD_DIR, 'shopware_cache');
        if (!(await fs.pathExists(cacheRoot))) {
            res.json({ success: true, scanned: 0, restored: 0, message: 'Kein shopware_cache-Ordner gefunden. Bitte Bilder neu von Shopware laden (Sync + Cache).' });
            return;
        }

        const imageExt = /\.(jpe?g|png|webp|gif|avif)$/i;
        let scanned = 0;
        let restored = 0;
        let skippedExisting = 0;
        let skippedNoProduct = 0;
        const restoredItems: Array<{ product_id: string; customer_id: string; file_url: string }> = [];

        const customerDirs = onlyCustomer
            ? [onlyCustomer]
            : (await fs.readdir(cacheRoot)).filter(d => !d.startsWith('.'));

        for (const customerId of customerDirs) {
            const customerPath = path.join(cacheRoot, customerId);
            const customerStat = await fs.stat(customerPath).catch(() => null);
            if (!customerStat || !customerStat.isDirectory()) continue;

            const productDirs = (await fs.readdir(customerPath)).filter(d => !d.startsWith('.'));
            for (const productId of productDirs) {
                const productPath = path.join(customerPath, productId);
                const productStat = await fs.stat(productPath).catch(() => null);
                if (!productStat || !productStat.isDirectory()) continue;

                const productExists = !!db.prepare('SELECT id FROM customer_products WHERE id = ?').get(productId);
                const files = (await fs.readdir(productPath)).filter(f => !f.startsWith('.'));

                for (const filename of files) {
                    if (/_thumb\.png$/i.test(filename)) continue;
                    if (!imageExt.test(filename)) continue;
                    scanned++;

                    if (!productExists) { skippedNoProduct++; continue; }

                    const relDir = `shopware_cache/${customerId}/${productId}`;
                    const localUrl = `/uploads/${relDir}/${filename}`;

                    const existing = db.prepare('SELECT id FROM customer_product_files WHERE file_url = ?').get(localUrl);
                    if (existing) { skippedExisting++; continue; }

                    const base = filename.replace(/\.[^.]+$/, '');
                    const thumbFile = `${base}_thumb.png`;
                    const hasThumb = await fs.pathExists(path.join(productPath, thumbFile));
                    const thumbUrl = hasThumb
                        ? `/uploads/${relDir}/${thumbFile}`
                        : `/api/upload/thumb?url=${encodeURIComponent(localUrl)}`;

                    const id = Math.random().toString(36).slice(2, 11);
                    db.prepare('INSERT INTO customer_product_files (id, product_id, file_url, file_name, thumbnail_url, type) VALUES (?, ?, ?, ?, ?, ?)')
                        .run(id, productId, localUrl, 'Shopware Bild', thumbUrl, 'view');
                    restored++;
                    restoredItems.push({ product_id: productId, customer_id: customerId, file_url: localUrl });
                }
            }
        }

        res.json({
            success: true,
            scanned,
            restored,
            skippedExisting,
            skippedNoProduct,
            restoredItems,
            message: restored === 0
                ? 'Keine wiederherstellbaren Bilder auf der Festplatte gefunden. Bitte Produkte neu von Shopware laden und Bilder lokal cachen.'
                : `${restored} Bilder wiederhergestellt.`
        });
    } catch (error: any) {
        console.error('Restore cached images failed:', error);
        res.status(500).json({ success: false, error: error.message || 'Restore failed' });
    }
});

// GET /api/upload/archive-files?limit=25&offset=0&type=all|print|preview&search=
router.get('/archive-files', async (req: Request, res: Response) => {
    try {
        const limitRaw = Number.parseInt(String(req.query.limit || '25'), 10);
        const offsetRaw = Number.parseInt(String(req.query.offset || '0'), 10);
        const customerId = String(req.query.customerId || '').trim();
        const maxLimit = customerId ? 2000 : 200; // Bei Kundenfilter alles laden (Ordner-Gruppierung im Frontend)
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), maxLimit) : 25;
        const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
        const type = String(req.query.type || 'all');
        const search = String(req.query.search || '').trim().toLowerCase();
        const isTypeFilter = type === 'print' || type === 'preview';

        const searchLike = `%${search}%`;
        const queries: string[] = [];
        const params: any[] = [];

        let orderSql = `
            SELECT
                f.name as name,
                f.type as type,
                f.path as url,
                f.thumbnail as thumbnail,
                f.name as customName,
                o.id as orderId,
                o.title as orderTitle,
                o.customer_name as customerName,
                o.customer_id as customerId,
                COALESCE(f.created_at, o.created_at) as createdAt
            FROM files f
            JOIN orders o ON o.id = f.order_id
            WHERE o.status = 'archived'
              AND f.path IS NOT NULL
              AND f.path <> ''
        `;

        if (isTypeFilter) {
            orderSql += ` AND f.type = ? `;
            params.push(type);
        }
        if (customerId) {
            orderSql += ` AND o.customer_id = ? `;
            params.push(customerId);
        }
        if (search) {
            orderSql += ` AND (
                lower(COALESCE(f.name,'')) LIKE ?
                OR lower(COALESCE(f.original_name,'')) LIKE ?
                OR lower(COALESCE(o.customer_name,'')) LIKE ?
                OR lower(COALESCE(o.title,'')) LIKE ?
            ) `;
            params.push(searchLike, searchLike, searchLike, searchLike);
        }
        queries.push(orderSql);

        if (type !== 'print') {
            let productSql = `
                SELECT
                    cpf.file_name as name,
                    'preview' as type,
                    cpf.file_url as url,
                    cpf.thumbnail_url as thumbnail,
                    cpf.file_name as customName,
                    ('prod-' || cp.id) as orderId,
                    ('Produkt: ' || cp.name) as orderTitle,
                    COALESCE(c.name, 'Unbekannt') as customerName,
                    cp.customer_id as customerId,
                    COALESCE(cpf.created_at, cp.created_at) as createdAt
                FROM customer_product_files cpf
                JOIN customer_products cp ON cp.id = cpf.product_id
                LEFT JOIN customers c ON c.id = cp.customer_id
                WHERE cpf.type = 'preview'
                  AND cpf.file_url IS NOT NULL
                  AND cpf.file_url <> ''
            `;

            if (customerId) {
                productSql += ` AND cp.customer_id = ? `;
                params.push(customerId);
            }
            if (search) {
                productSql += ` AND (
                    lower(COALESCE(cpf.file_name,'')) LIKE ?
                    OR lower(COALESCE(cp.name,'')) LIKE ?
                    OR lower(COALESCE(cp.product_number,'')) LIKE ?
                    OR lower(COALESCE(c.name,'')) LIKE ?
                ) `;
                params.push(searchLike, searchLike, searchLike, searchLike);
            }
            queries.push(productSql);
        }

        const sql = `
            SELECT *
            FROM (
                ${queries.join(' UNION ALL ')}
            )
            ORDER BY createdAt DESC
            LIMIT ?
            OFFSET ?
        `;

        const rows = db.prepare(sql).all(...params, limit + 1, offset) as any[];
        const hasMore = rows.length > limit;
        const data = hasMore ? rows.slice(0, limit) : rows;

        const dataWithThumbs = await Promise.all(data.map(async (row: any) => {
            if (row.thumbnail) return row;
            if (!row.url || typeof row.url !== 'string') return row;
            if (!row.url.startsWith('/uploads/')) return row;
            row.thumbnail = `/api/upload/thumb?url=${encodeURIComponent(row.url)}`;
            return row;
        }));

        res.json({ success: true, data: dataWithThumbs, hasMore });
    } catch (error: any) {
        console.error('Error listing archive files:', error);
        res.status(500).json({ success: false, error: error.message || 'List failed' });
    }
});

// POST /api/upload/archive-delete
// Expects JSON body: { url: string }
router.post('/archive-delete', async (req: Request, res: Response) => {
    try {
        const { url } = req.body as { url?: string };
        if (!url) {
            res.status(400).json({ success: false, error: 'No url provided' });
            return;
        }

        const orders = db.prepare('SELECT id, files FROM orders WHERE files LIKE ?').all(`%${url}%`) as any[];
        const updateStmt = db.prepare('UPDATE orders SET files = ? WHERE id = ?');

        for (const order of orders) {
            let files: any[] = [];
            try {
                files = JSON.parse(order.files || '[]');
            } catch {
                files = [];
            }
            const updated = files.filter((f: any) => f?.url !== url);
            updateStmt.run(JSON.stringify(updated), order.id);
        }

        db.prepare('DELETE FROM files WHERE path = ?').run(url);
        db.prepare('DELETE FROM customer_product_files WHERE file_url = ? OR thumbnail_url = ?').run(url, url);
        db.prepare('DELETE FROM customer_file_assignments WHERE file_url = ?').run(url);

        if (url.startsWith('/uploads/')) {
            const relative = url.replace(/^\/uploads\//, '');
            const fullPath = path.join(UPLOAD_DIR, relative);
            if (fullPath.startsWith(UPLOAD_DIR) && await fs.pathExists(fullPath)) {
                await fs.remove(fullPath);
            }

            const thumbPath = path.join(UPLOAD_DIR, `${relative}_thumb.png`);
            if (thumbPath.startsWith(UPLOAD_DIR) && await fs.pathExists(thumbPath)) {
                await fs.remove(thumbPath);
            }
        }

        res.json({ success: true });
    } catch (error: any) {
        console.error('Error deleting archive file:', error);
        res.status(500).json({ success: false, error: error.message || 'Delete failed' });
    }
});

export default router;
export { UPLOAD_DIR };
