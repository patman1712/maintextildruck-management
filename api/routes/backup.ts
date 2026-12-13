import { Router } from 'express';
import path from 'path';
import fs from 'fs-extra';
import { exec } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import db, { DATA_DIR } from '../db.js';

const execAsync = promisify(exec);
const router = Router();

/**
 * Gezieltes Backup NUR der SQLite-Datenbank (konsistente Kopie inkl. WAL).
 * Schnell und zuverlässig, da nicht das gesamte Datenverzeichnis (Uploads etc.)
 * archiviert wird. Empfohlen vor riskanten Migrationen.
 */
router.get('/database', async (req, res) => {
    let outputPath = '';
    try {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `database-${timestamp}.sqlite`;
        outputPath = path.join(os.tmpdir(), filename);

        // Offizielle SQLite-Backup-API von better-sqlite3 (WAL-sicher).
        await (db as any).backup(outputPath);

        res.download(outputPath, filename, (err) => {
            if (err) {
                console.error('DB backup download error:', err);
            }
            fs.unlink(outputPath).catch(e => console.error('Cleanup error:', e));
        });
    } catch (error: any) {
        console.error('DB backup failed:', error);
        if (outputPath) fs.unlink(outputPath).catch(() => {});
        res.status(500).json({ success: false, error: 'DB backup failed: ' + error.message });
    }
});

router.get('/download', async (req, res) => {
    try {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `backup-${timestamp}.tar.gz`;
        const tmpDir = os.tmpdir();
        const outputPath = path.join(tmpDir, filename);

        // DATA_DIR is the folder we want to backup (contains uploads, db, downloads)
        // We want to archive the folder itself relative to its parent
        const parentDir = path.dirname(DATA_DIR);
        const dirName = path.basename(DATA_DIR);

        // Command: tar -czf output.tar.gz -C parent data
        const cmd = `tar -czf "${outputPath}" -C "${parentDir}" "${dirName}"`;
        
        console.log('Creating backup with command:', cmd);
        await execAsync(cmd);

        res.download(outputPath, filename, (err) => {
            if (err) {
                console.error('Download error:', err);
            }
            // Cleanup temp file
            fs.unlink(outputPath).catch(e => console.error('Cleanup error:', e));
        });

    } catch (error: any) {
        console.error('Backup failed:', error);
        res.status(500).json({ success: false, error: 'Backup creation failed: ' + error.message });
    }
});

export default router;
