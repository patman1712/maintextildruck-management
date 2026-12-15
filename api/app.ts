/**
 * This is a API server
 */

import dotenv from 'dotenv'
import { fileURLToPath } from 'url'
import path from 'path'
import fs from 'fs'
import http from 'http'
import https from 'https'

// for esm mode
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// load env BEFORE ANY IMPORTS with multiple fallbacks
const envPaths = [
    path.join(__dirname, '../.env'), // From api/ folder
    path.join(__dirname, '.env'),    // In api/ folder
    path.join(process.cwd(), '.env'), // Current working directory
    path.join(process.cwd(), '../.env') // Parent of CWD
];

let envLoaded = false;
for (const p of envPaths) {
    if (fs.existsSync(p)) {
        dotenv.config({ path: p });
        console.log(`[ENV] Loaded from: ${p}`);
        envLoaded = true;
        break;
    }
}

if (!envLoaded) {
    console.warn('[ENV] No .env file found in checked locations:', envPaths);
} else {
    // Double check key
    if (!process.env.VITE_VAPID_PUBLIC_KEY) {
        console.error('[ENV] .env file loaded but VITE_VAPID_PUBLIC_KEY is missing!');
    } else {
        console.log('[ENV] VITE_VAPID_PUBLIC_KEY is present.');
    }
}

import express, {
  type Request,
  type Response,
  type NextFunction,
} from 'express'
import cors from 'cors'
import db from './db.js'
import authRoutes from './routes/auth.js'
import orderRoutes from './routes/orders.js'
import customerRoutes from './routes/customers.js'
import uploadRoutes, { UPLOAD_DIR } from './routes/upload.js'
import dtfRoutes from './routes/dtf.js'
import userRoutes from './routes/users.js'
import supplierRoutes from './routes/suppliers.js'
import shopwareRoutes from './routes/shopware.js'
import productRoutes from './routes/products.js'
import settingsRoutes from './routes/settings.js'
import vectorRoutes from './routes/vector.js'
import faqRoutes from './routes/faqs.js'
import downloadsRoutes, { DOWNLOADS_DIR } from './routes/downloads.js'
import backupRoutes from './routes/backup.js'
import adminRoutes from './routes/admin.js'
import shopRoutes from './routes/shops.js'
import shopManagementRoutes, { SHOP_TEMPLATES_DIR } from './routes/shop_management.js'
import shopCustomerRoutes from './routes/shop_customers.js'
import variableRoutes from './routes/variables.js'
import personalizationRoutes from './routes/personalization.js'
import colorRoutes from './routes/colors.js'
import paypalRoutes from './routes/paypal.js'
import donationRoutes from './routes/donations.js'
import voucherRoutes from './routes/vouchers.js'


const app: express.Application = express()

app.use(cors())
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true, limit: '10mb' }))

/**
 * API Routes
 */
app.use('/api/auth', authRoutes)
app.use('/api/orders', orderRoutes)
app.use('/api/customers', customerRoutes)
app.use('/api/upload', uploadRoutes)
app.use('/api/dtf', dtfRoutes)
app.use('/api/users', userRoutes)
app.use('/api/suppliers', supplierRoutes)
app.use('/api/shopware', shopwareRoutes)
app.use('/api/products', productRoutes)
app.use('/api/settings', settingsRoutes)
app.use('/api/vector', vectorRoutes)
app.use('/api/faqs', faqRoutes)
app.use('/api/downloads', downloadsRoutes)
app.use('/api/backup', backupRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/shops', shopRoutes)
app.use('/api/shop-management', shopManagementRoutes)
app.use('/api/shop-customers', shopCustomerRoutes)
app.use('/api/variables', variableRoutes)
app.use('/api/personalization', personalizationRoutes)
app.use('/api/colors', colorRoutes)
app.use('/api/paypal', paypalRoutes)
app.use('/api/donations', donationRoutes)
app.use('/api/vouchers', voucherRoutes)

// --- DEBUG ROUTE (Temporary) ---
app.get('/api/debug/shopware-orders', (req, res) => {
    try {
        const orders = db.prepare(`
            SELECT id, title, status, shopware_order_id, description, order_number 
            FROM orders 
            WHERE title LIKE 'Shopware Order #%' OR description LIKE '%Importiert aus Shopware%'
            ORDER BY created_at DESC
            LIMIT 50
        `).all();
        res.json({ count: orders.length, orders });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/debug/shopware-orders', (req, res) => {
    try {
        const deleteItems = db.prepare(`
            DELETE FROM order_items 
            WHERE order_id IN (
                SELECT id FROM orders 
                WHERE title LIKE 'Shopware Order #%' OR description LIKE '%Importiert aus Shopware%' OR shopware_order_id IS NOT NULL
            )
        `).run();

        const deleteFiles = db.prepare(`
            DELETE FROM files 
            WHERE order_id IN (
                SELECT id FROM orders 
                WHERE title LIKE 'Shopware Order #%' OR description LIKE '%Importiert aus Shopware%' OR shopware_order_id IS NOT NULL
            )
        `).run();

        const deleteOrders = db.prepare(`
            DELETE FROM orders 
            WHERE title LIKE 'Shopware Order #%' OR description LIKE '%Importiert aus Shopware%' OR shopware_order_id IS NOT NULL
        `).run();

        res.json({ 
            success: true, 
            deleted: {
                orders: deleteOrders.changes,
                items: deleteItems.changes,
                files: deleteFiles.changes
            }
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// DEBUG: Fetch single order from Shopware API directly to check availability
app.get('/api/debug/shopware-check/:orderNumber', async (req, res) => {
    try {
        const orderNumber = req.params.orderNumber;
        const customer = db.prepare("SELECT * FROM customers WHERE shopware_url IS NOT NULL LIMIT 1").get() as any;
        
        if (!customer) return res.status(404).json({ error: 'No Shopware customer found' });

        const baseUrl = customer.shopware_url;
        const version = customer.shopware_version || '6';

        if (version === '5') {
            const url = baseUrl.replace(/\/$/, '');
            const authString = Buffer.from(`${customer.shopware_access_key}:${customer.shopware_secret_key}`).toString('base64');
            
            // Try to find by number
            const response = await fetch(`${url}/api/orders?filter[0][property]=number&filter[0][value]=${orderNumber}`, {
                headers: { 'Authorization': `Basic ${authString}`, 'Accept': 'application/json' }
            });
            const json = await response.json();
            return res.json({ version: '5', found: json.data?.length > 0, data: json.data });
        } else {
             // SW6
             // We need to fetch token first
             // Note: importing internal functions is hacky, better to move logic to shared helper or copy-paste for debug
             // For now, let's try to replicate the token fetch manually to avoid export issues if they are not exported
             
             const tokenRes = await fetch(`${baseUrl}/api/oauth/token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    grant_type: 'client_credentials',
                    client_id: customer.shopware_access_key,
                    client_secret: customer.shopware_secret_key
                })
            });
            const tokenData = await tokenRes.json();
            const token = tokenData.access_token;

            const body = {
                filter: [{ type: 'equals', field: 'orderNumber', value: orderNumber }],
                associations: { stateMachineState: {}, transactions: { associations: { stateMachineState: {} } } }
            };

            const searchRes = await fetch(`${baseUrl}/api/search/order`, {
                method: 'POST',
                headers: { 
                    'Authorization': `Bearer ${token}`, 
                    'Content-Type': 'application/json',
                    'Accept': 'application/json' 
                },
                body: JSON.stringify(body)
            });
            const searchData = await searchRes.json();
            return res.json({ version: '6', found: searchData.total > 0, data: searchData });
        }
    } catch (e: any) {
        res.status(500).json({ error: e.message, stack: e.stack });
    }
});
// DEBUG: List ALL orders from Shopware (to check if #35 is in the list)
app.get('/api/debug/shopware-list', async (req, res) => {
    try {
        const customers = db.prepare("SELECT * FROM customers WHERE shopware_url IS NOT NULL").all() as any[];
        const results = [];

        for (const customer of customers) {
            const baseUrl = customer.shopware_url;
            const version = customer.shopware_version || '6';
            const authString = Buffer.from(`${customer.shopware_access_key}:${customer.shopware_secret_key}`).toString('base64');
            const url = baseUrl.replace(/\/$/, '');

            if (version === '5') {
                const params = new URLSearchParams();
                params.append('limit', '100'); // Same as Sync
                // No Sort
                
                const response = await fetch(`${url}/api/orders?${params.toString()}`, {
                    headers: { 'Authorization': `Basic ${authString}`, 'Accept': 'application/json' }
                });
                const json = await response.json();
                
                if (json.data) {
                    results.push({
                        customer: customer.name,
                        count: json.data.length,
                        orders: json.data.map((o: any) => ({ 
                            id: o.id, 
                            number: o.number, 
                            time: o.orderTime 
                        }))
                    });
                }
            }
        }
        res.json(results);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});
// -------------------------------

// Serve uploads
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }))
app.use('/downloads', express.static(DOWNLOADS_DIR))
app.use('/labels', express.static(path.join(path.dirname(UPLOAD_DIR), 'shipping_labels')))

// Serve Custom-Design-Template-Assets (nur statische Dateien, kein HTML/JS ausführbar)
const ALLOWED_TEMPLATE_ASSET_EXT = new Set([
  '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.json', '.txt', '.md',
  '.pdf'
])
app.use('/shop-assets', (req: Request, res: Response, next: NextFunction) => {
  const ext = path.extname(req.path).toLowerCase()
  if (!ALLOWED_TEMPLATE_ASSET_EXT.has(ext)) {
    res.status(404).end()
    return
  }
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // SVG kann Skripte enthalten → beim Direktaufruf neutralisieren
  if (ext === '.svg') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:")
  }
  // PDFs inline ausliefern (Anzeige im Browser / iframe / object statt Download).
  // Der Inhalt wird unverändert (binär) durchgereicht, Formularfelder bleiben erhalten.
  if (ext === '.pdf') {
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', 'inline')
  }
  next()
}, express.static(SHOP_TEMPLATES_DIR, { maxAge: '7d' }), (req: Request, res: Response, next: NextFunction) => {
  // Fehlendes PDF: echten 404 liefern statt HTML-Fallback (index.html/Startseite).
  // Andere Asset-Typen behalten ihr bisheriges Verhalten (Weiterleitung zum SPA-Fallback).
  if (path.extname(req.path).toLowerCase() === '.pdf') {
    res.status(404).end()
    return
  }
  next()
})

app.get(['/media/*', '/media'], (req: Request, res: Response, next: NextFunction) => {
  try {
    const forwardedHost = req.headers['x-forwarded-host']
    const hostHeader = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || req.headers.host || ''
    const host = String(hostHeader).split(',')[0].trim().toLowerCase().replace(/:\d+$/, '')
    if (!host) return next()

    const shop = db.prepare('SELECT * FROM shops WHERE custom_domain = ?').get(host) as any
      || (() => {
        if (!host.endsWith('.team-shop.org')) return null
        const sub = host.split('.')[0]
        if (!sub || sub === 'www' || sub === 'app') return null
        return db.prepare('SELECT * FROM shops WHERE domain_slug = ?').get(sub) as any
      })()

    if (!shop) return next()

    const customer = db.prepare('SELECT shopware_url, shopware_media_host FROM customers WHERE id = ?').get(shop.customer_id) as any
    const shopwareUrlRaw = customer?.shopware_url ? String(customer.shopware_url) : ''
    if (!shopwareUrlRaw) return next()

    let shopwareBase = shopwareUrlRaw.trim().replace(/\/$/, '')
    shopwareBase = shopwareBase.replace(/\/api$/, '').replace(/\/admin$/, '')

    if (!/^https?:\/\//i.test(shopwareBase)) return next()

    let swHost = ''
    try {
      swHost = new URL(shopwareBase).host.toLowerCase()
    } catch {
      return next()
    }

    // Fall 1: Shopware-Domain ist NICHT die Custom-Domain → einfacher Redirect
    if (swHost && swHost !== host) {
      return res.redirect(302, `${shopwareBase}${req.originalUrl}`)
    }

    // Fall 2: Shopware-Domain == Custom-Domain (z. B. sverzhausen.team-shop.org zeigt auf Railway,
    // aber Shopware läuft noch auf dem alten Server). Wenn shopware_media_host gesetzt ist,
    // proxy die Anfrage an den echten Shopware-Server.
    const mediaHost = customer?.shopware_media_host ? String(customer.shopware_media_host).trim() : ''
    if (!mediaHost) return next()

    // Proxy: Anfrage an den echten Shopware-Server weiterleiten mit korrektem Host-Header.
    // WICHTIG: Der Shopware-Server kann über HTTPS per 301 auf http://<domain>/... umleiten.
    // Da die Shop-Domain (DNS) auf Railway zeigt, würde ein an den Client weitergereichter
    // Redirect in einer Endlosschleife enden (alle Bilder weg). Deshalb folgen wir solchen
    // Upstream-Redirects intern – aber immer gegen den echten Shopware-Host (mediaHost),
    // wobei nur Protokoll/Port gewechselt werden.
    const targetHost = mediaHost.includes(':') ? mediaHost.split(':')[0] : mediaHost
    const defaultPort = mediaHost.includes(':') ? parseInt(mediaHost.split(':')[1], 10) : 443

    const doProxy = (secure: boolean, port: number, reqPath: string, hopsLeft: number): void => {
      const lib = secure ? https : http
      const proxyReq = lib.request({
        hostname: targetHost,
        port,
        path: reqPath,
        method: req.method,
        headers: {
          ...req.headers,
          host: swHost || host,
          'x-forwarded-proto': secure ? 'https' : 'http',
        },
        rejectUnauthorized: false, // SSL-Zertifikat kann abgelaufen sein (Notfall)
      }, (proxyRes) => {
        const status = proxyRes.statusCode || 502
        const location = proxyRes.headers.location
        if (hopsLeft > 0 && status >= 300 && status < 400 && location) {
          proxyRes.resume() // Redirect-Body verwerfen
          try {
            const next = new URL(location, `${secure ? 'https' : 'http'}://${swHost || host}`)
            const nextSecure = next.protocol === 'https:'
            const nextPort = next.port ? parseInt(next.port, 10) : (nextSecure ? 443 : 80)
            doProxy(nextSecure, nextPort, `${next.pathname}${next.search}`, hopsLeft - 1)
            return
          } catch {
            // Ungültiges Redirect-Ziel: Originalantwort unverändert durchreichen.
          }
        }
        res.writeHead(status, proxyRes.headers)
        proxyRes.pipe(res)
      })

      proxyReq.on('error', () => {
        if (!res.headersSent) {
          res.status(502).send('Bad Gateway')
        }
      })

      // GET/HEAD haben keinen Body; sonst Request-Body weiterleiten.
      if (req.method === 'GET' || req.method === 'HEAD') {
        proxyReq.end()
      } else {
        req.pipe(proxyReq)
      }
    }

    doProxy(true, defaultPort, req.originalUrl, 3)
  } catch {
    next()
  }
})

const START_TIME = Date.now();

/**
 * health
 */
app.use(
  '/api/health',
  (req: Request, res: Response, next: NextFunction): void => {
    res.status(200).json({
      success: true,
      message: 'ok',
      startTime: START_TIME
    })
  },
)

// Handle 404 for API routes
app.use('/api/*', (req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: 'API not found',
  })
})

// Custom favicon/logo override
app.get(['/favicon.ico', '/favicon.png', '/apple-touch-icon.png', '/logo.png'], (req: Request, res: Response, next: NextFunction) => {
    try {
        const key = req.path === '/logo.png' ? 'logo' : 'favicon';
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as {value: string} | undefined;
        
        if (row && row.value) {
            const relativePath = row.value.replace(/^\/uploads\//, '');
            const filePath = path.join(UPLOAD_DIR, relativePath);
            
            if (fs.existsSync(filePath)) {
                const ext = path.extname(filePath).toLowerCase();
                if (ext === '.svg') res.type('image/svg+xml');
                else if (ext === '.png') res.type('image/png');
                else if (ext === '.ico') res.type('image/x-icon');
                
                return res.sendFile(filePath);
            }
        }
    } catch (e) {
        console.error("Error serving custom icon:", e);
    }
    next();
});

// Serve static files from the dist directory
app.use(express.static(path.join(__dirname, '../dist')))

// Handle client-side routing by serving index.html for all non-API routes
app.get('*', (req: Request, res: Response) => {
  const indexPath = path.join(__dirname, '../dist/index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    console.error(`Frontend index.html not found at ${indexPath}. Ensure 'npm run build' executed successfully.`);
    res.status(500).send('Frontend build not found. Please check server logs.');
  }
})

/**
 * error handler middleware
 */
app.use((error: Error, req: Request, res: Response, next: NextFunction) => {
  res.status(500).json({
    success: false,
    error: 'Server internal error',
  })
})

export default app
