/**
 * Zentrale Lagerbestandsverwaltung
 * --------------------------------
 * Es gibt genau EINE Bestandslogik für alle Shopbereiche (Startseite, Kategorien,
 * Produktdetailseite, Suche, Mega-Menüs, Warenkorb, Checkout, Produktverwaltung,
 * API-Endpunkte und Custom-Design-Template-Kontexte).
 *
 * Bedeutung der Felder in `shop_product_assignments`:
 *   - `stock_enabled`  = Lagerverwaltung aktiv?
 *   - `stock_quantity` = GESAMTBESTAND (vom Shopbetreiber gepflegte Gesamtmenge)
 *
 * Der verfügbare Bestand wird NICHT mehr fortlaufend dekrementiert, sondern bei
 * jeder Anfrage frisch aus den Bestellungen abgeleitet:
 *
 *   verfügbar = Gesamtbestand − bestandswirksame Verkäufe − aktive Reservierungen
 *
 * Dadurch sind Bestellungen idempotent (kein doppelter Abzug), frühere Bestellungen
 * markieren ein Produkt nicht dauerhaft als „verkauft", und eine nachträgliche
 * Erhöhung des Gesamtbestands macht das Produkt automatisch wieder verfügbar.
 */
import db from '../db.js';
import crypto from 'crypto';

export interface StockUsage {
  /** Bestandswirksame, bereits bezahlte Verkäufe. */
  sold: number;
  /** Aktive Reservierungen (gehaltene, aber noch nicht bezahlte Bestellungen). */
  reserved: number;
}

export interface StockInfo {
  stock_enabled: boolean;
  /** Gesamtbestand */
  stock_total: number;
  /** Bereits verkauft */
  stock_sold: number;
  /** Aktuell reserviert */
  stock_reserved: number;
  /** Aktuell verfügbar (automatisch berechnet) */
  stock_available: number;
  /** Echter Boolean: Produkt bestellbar? */
  available: boolean;
  /** Echter Boolean: ausverkauft? */
  sold_out: boolean;
}

/** Bestellstatus, die den Bestand wieder freigeben (z. B. Storno). */
const RELEASED_ORDER_STATUSES = "('cancelled','canceled')";
/** Zahlungsstatus, die den Bestand wieder freigeben (fehlgeschlagen/abgebrochen/abgelaufen). */
const RELEASED_PAYMENT_STATUSES = "('failed','cancelled','canceled','aborted','expired')";

export function isStockManaged(assignment: { stock_enabled?: unknown } | null | undefined): boolean {
  return assignment?.stock_enabled === 1 || assignment?.stock_enabled === true;
}

export function clampQty(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Einheitliche Bestandsberechnung. Wird ausnahmslos von allen Komponenten genutzt.
 */
export function computeStockFor(total: unknown, sold: unknown, reserved: unknown, enabled: boolean): StockInfo {
  const safeTotal = clampQty(total);
  const safeSold = clampQty(sold);
  const safeReserved = clampQty(reserved);
  const availableQty = Math.max(0, safeTotal - safeSold - safeReserved);
  const available = !enabled || availableQty > 0;
  return {
    stock_enabled: enabled,
    stock_total: safeTotal,
    stock_sold: safeSold,
    stock_reserved: safeReserved,
    stock_available: availableQty,
    available,
    sold_out: !available,
  };
}

/**
 * Bestandswirksame Nutzung (Verkäufe + Reservierungen) je Assignment für einen Shop.
 * Alle Abfragen gebündelt (keine Abfrage pro Produkt).
 *
 * Zusätzlich zu unbezahlten Bestellungen werden kurzzeitige Checkout-Reservierungen
 * (Tabelle `shop_stock_reservations`) als Reservierung gezählt, damit der letzte
 * verfügbare Artikel nicht gleichzeitig von mehreren Kunden gekauft werden kann.
 * Mit `excludeToken` wird die eigene Reservierung des anfragenden Kunden ignoriert.
 */
export function computeStockUsage(shopId: string, assignmentIds: string[], excludeToken?: string | null): Map<string, StockUsage> {
  const map = new Map<string, StockUsage>();
  const ids = Array.from(new Set(assignmentIds.filter((id) => typeof id === 'string' && id.trim())));
  if (ids.length === 0) return map;

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT
      oi.shop_product_assignment_id AS assignment_id,
      SUM(
        CASE WHEN LOWER(COALESCE(o.payment_status, '')) = 'paid'
          THEN MAX(0, oi.quantity - COALESCE(oi.cancelled_quantity, 0)) ELSE 0 END
      ) AS sold,
      SUM(
        CASE WHEN LOWER(COALESCE(o.payment_status, '')) <> 'paid'
          THEN MAX(0, oi.quantity - COALESCE(oi.cancelled_quantity, 0)) ELSE 0 END
      ) AS reserved
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.shop_id = ?
      AND oi.shop_product_assignment_id IN (${placeholders})
      AND LOWER(COALESCE(o.status, '')) NOT IN ${RELEASED_ORDER_STATUSES}
      AND LOWER(COALESCE(o.payment_status, '')) NOT IN ${RELEASED_PAYMENT_STATUSES}
    GROUP BY oi.shop_product_assignment_id
  `).all(shopId, ...ids) as any[];

  for (const row of rows) {
    map.set(String(row.assignment_id), {
      sold: clampQty(row.sold),
      reserved: clampQty(row.reserved),
    });
  }

  // Aktive (nicht abgelaufene) Checkout-Reservierungen hinzurechnen.
  const now = new Date().toISOString();
  const holdRows = db.prepare(`
    SELECT assignment_id, SUM(quantity) AS reserved
    FROM shop_stock_reservations
    WHERE shop_id = ?
      AND assignment_id IN (${placeholders})
      AND expires_at > ?
      ${excludeToken ? 'AND session_token <> ?' : ''}
    GROUP BY assignment_id
  `).all(
    shopId,
    ...ids,
    now,
    ...(excludeToken ? [excludeToken] : [])
  ) as any[];

  for (const row of holdRows) {
    const key = String(row.assignment_id);
    const prev = map.get(key) || { sold: 0, reserved: 0 };
    prev.reserved += clampQty(row.reserved);
    map.set(key, prev);
  }

  return map;
}

/**
 * Ergänzt eine Liste von Assignment-Zeilen (mit `assignment_id`, `stock_enabled`,
 * `stock_quantity`) um die zentralen Bestandsfelder und das echte Boolean `available`.
 */
export function decorateWithStock<T extends Record<string, any>>(shopId: string, rows: T[], excludeToken?: string | null): T[] {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const idOf = (row: any): string => String(row?.assignment_id ?? row?.id ?? '');
  const usage = computeStockUsage(shopId, rows.map(idOf).filter(Boolean), excludeToken);
  for (const row of rows) {
    const used = usage.get(idOf(row)) || { sold: 0, reserved: 0 };
    const enabled = isStockManaged(row as any);
    const info = computeStockFor(enabled ? (row as any).stock_quantity : 0, used.sold, used.reserved, enabled);
    Object.assign(row, info);
  }
  return rows;
}

/** Bestand eines einzelnen Assignments (z. B. vor dem Bestellabschluss). */
export function getAssignmentStock(shopId: string, assignmentId: string, excludeToken?: string | null): StockInfo {
  const row = db.prepare(
    'SELECT id AS assignment_id, stock_enabled, stock_quantity FROM shop_product_assignments WHERE shop_id = ? AND id = ?'
  ).get(shopId, assignmentId) as any;
  if (!row) {
    return computeStockFor(0, 0, 0, false);
  }
  const usage = computeStockUsage(shopId, [assignmentId], excludeToken).get(String(assignmentId)) || { sold: 0, reserved: 0 };
  const enabled = isStockManaged(row);
  return computeStockFor(enabled ? row.stock_quantity : 0, usage.sold, usage.reserved, enabled);
}

/**
 * Prüft, ob `qty` Stück eines Assignments bestellbar/reservierbar sind.
 * Bei nicht lagergeführten Produkten ist die Bestellung immer erlaubt.
 */
export function checkAssignmentAvailability(
  shopId: string,
  assignmentId: string,
  qty: number,
  excludeToken?: string | null
): { ok: boolean; info: StockInfo } {
  const info = getAssignmentStock(shopId, assignmentId, excludeToken);
  if (!info.stock_enabled) return { ok: true, info };
  return { ok: info.stock_available >= clampQty(qty), info };
}

/** Gültigkeitsdauer einer Checkout-Reservierung. */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

/** Löscht abgelaufene Reservierungen (Bestand wird dadurch wieder frei). */
export function purgeExpiredReservations(): void {
  db.prepare('DELETE FROM shop_stock_reservations WHERE expires_at <= ?').run(new Date().toISOString());
}

/** Gibt die Reservierung einer Checkout-Sitzung frei. */
export function releaseStockForToken(shopId: string, token: string): void {
  if (!token) return;
  db.prepare('DELETE FROM shop_stock_reservations WHERE shop_id = ? AND session_token = ?').run(shopId, token);
}

/** Aktuelles Ablaufdatum der Reservierung einer Sitzung (oder null). */
export function getReservationExpiry(shopId: string, token: string): string | null {
  if (!token) return null;
  const row = db.prepare(
    'SELECT MAX(expires_at) AS expires_at FROM shop_stock_reservations WHERE shop_id = ? AND session_token = ? AND expires_at > ?'
  ).get(shopId, token, new Date().toISOString()) as any;
  return row?.expires_at || null;
}

export interface ReserveItemInput {
  assignmentId?: string | null;
  productId?: string | null;
  quantity?: unknown;
  name?: string | null;
}

/**
 * Reserviert die übergebenen Mengen für eine Checkout-Sitzung (Token) – atomar.
 * Schlägt die Reservierung fehl (Artikel nicht mehr ausreichend verfügbar), wird
 * KEINE Teil-Reservierung angelegt und die bestehende Sitzungs-Reservierung
 * freigegeben. Nicht lagergeführte oder unbekannte Positionen werden ignoriert.
 */
export function reserveStockForToken(
  shopId: string,
  token: string,
  items: ReserveItemInput[]
): { ok: boolean; expiresAt: string; unavailable: Array<{ assignmentId: string; name: string; requested: number; available: number }> } {
  const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS).toISOString();

  // Angefragte Mengen je Assignment aggregieren (gleicher Artikel in mehreren Zeilen).
  const requested = new Map<string, { qty: number; name: string }>();
  for (const item of Array.isArray(items) ? items : []) {
    const assignment = item?.assignmentId
      ? db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND id = ?').get(shopId, item.assignmentId) as any
      : (item?.productId
          ? db.prepare('SELECT id FROM shop_product_assignments WHERE shop_id = ? AND product_id = ?').get(shopId, item.productId) as any
          : undefined);
    if (!assignment) continue;
    const prev = requested.get(assignment.id) || { qty: 0, name: String(item?.name || '') };
    prev.qty += clampQty(item?.quantity);
    requested.set(assignment.id, prev);
  }

  const unavailable: Array<{ assignmentId: string; name: string; requested: number; available: number }> = [];

  const run = db.transaction(() => {
    purgeExpiredReservations();

    // Erst prüfen – eigene alte Reservierung wird dabei nicht gegen den Kunden gezählt.
    for (const [assignmentId, info] of requested) {
      const stock = getAssignmentStock(shopId, assignmentId, token);
      if (stock.stock_enabled && info.qty > stock.stock_available) {
        unavailable.push({ assignmentId, name: info.name, requested: info.qty, available: stock.stock_available });
      }
    }

    // Immer die alte Reservierung dieser Sitzung ersetzen bzw. bei Fehlschlag freigeben.
    db.prepare('DELETE FROM shop_stock_reservations WHERE shop_id = ? AND session_token = ?').run(shopId, token);

    if (unavailable.length > 0) return;

    const insert = db.prepare(`
      INSERT INTO shop_stock_reservations (id, shop_id, assignment_id, quantity, session_token, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const [assignmentId, info] of requested) {
      if (info.qty > 0) {
        insert.run(crypto.randomUUID(), shopId, assignmentId, info.qty, token, expiresAt);
      }
    }
  });

  run();
  return { ok: unavailable.length === 0, expiresAt, unavailable };
}
