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
 */
export function computeStockUsage(shopId: string, assignmentIds: string[]): Map<string, StockUsage> {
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
  return map;
}

/**
 * Ergänzt eine Liste von Assignment-Zeilen (mit `assignment_id`, `stock_enabled`,
 * `stock_quantity`) um die zentralen Bestandsfelder und das echte Boolean `available`.
 */
export function decorateWithStock<T extends Record<string, any>>(shopId: string, rows: T[]): T[] {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const idOf = (row: any): string => String(row?.assignment_id ?? row?.id ?? '');
  const usage = computeStockUsage(shopId, rows.map(idOf).filter(Boolean));
  for (const row of rows) {
    const used = usage.get(idOf(row)) || { sold: 0, reserved: 0 };
    const enabled = isStockManaged(row as any);
    const info = computeStockFor(enabled ? (row as any).stock_quantity : 0, used.sold, used.reserved, enabled);
    Object.assign(row, info);
  }
  return rows;
}

/** Bestand eines einzelnen Assignments (z. B. vor dem Bestellabschluss). */
export function getAssignmentStock(shopId: string, assignmentId: string): StockInfo {
  const row = db.prepare(
    'SELECT id AS assignment_id, stock_enabled, stock_quantity FROM shop_product_assignments WHERE shop_id = ? AND id = ?'
  ).get(shopId, assignmentId) as any;
  if (!row) {
    return computeStockFor(0, 0, 0, false);
  }
  const usage = computeStockUsage(shopId, [assignmentId]).get(String(assignmentId)) || { sold: 0, reserved: 0 };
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
  qty: number
): { ok: boolean; info: StockInfo } {
  const info = getAssignmentStock(shopId, assignmentId);
  if (!info.stock_enabled) return { ok: true, info };
  return { ok: info.stock_available >= clampQty(qty), info };
}
