import type { CartItem } from '../../shopStore';

/**
 * Checkout-Reservierung (Stock Hold)
 * ----------------------------------
 * Sobald ein Kunde die Kasse betritt, werden seine Artikel kurzzeitig (15 Min)
 * reserviert. Dadurch kann der letzte verfügbare Artikel – z. B. ein Trikot mit
 * Bestand 1 – nicht gleichzeitig von mehreren Kunden gekauft werden. Die
 * Reservierung läuft automatisch ab und gibt den Bestand dann wieder frei.
 *
 * Der Sitzungs-Token ist pro Shop und Browser-Tab stabil (sessionStorage), damit
 * der eigene Hold beim Zurückkehren zur Kasse wiedererkannt wird und den Kunden
 * nicht selbst blockiert.
 */
const tokenKey = (shopId: string) => `shopStockToken-${shopId}`;

function createToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback unten
  }
  return `stk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Stabiler Sitzungs-Token für Checkout-Reservierungen (wird bei Bedarf erzeugt). */
export function getStockToken(shopId: string): string {
  if (!shopId) return '';
  try {
    let token = sessionStorage.getItem(tokenKey(shopId));
    if (!token) {
      token = createToken();
      sessionStorage.setItem(tokenKey(shopId), token);
    }
    return token;
  } catch {
    return '';
  }
}

/** Header für Shop-Anfragen, damit die eigene Reservierung nicht als ausverkauft gilt. */
export function stockHoldHeaders(shopId: string): Record<string, string> {
  const token = getStockToken(shopId);
  return token ? { 'x-stock-token': token } : {};
}

export interface ReserveUnavailable {
  assignmentId: string;
  name: string;
  requested: number;
  available: number;
}

export interface ReserveResult {
  ok: boolean;
  expiresAt: string | null;
  unavailable: ReserveUnavailable[];
  error?: string;
}

/** Reserviert die Warenkorb-Artikel einer Checkout-Sitzung (atomar, 15 Min). */
export async function reserveStock(shopId: string, items: CartItem[]): Promise<ReserveResult> {
  const token = getStockToken(shopId);
  if (!shopId || !token) return { ok: true, expiresAt: null, unavailable: [] };
  try {
    const res = await fetch(`/api/shop-customers/${shopId}/stock/reserve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
      body: JSON.stringify({
        token,
        items: items.map((i) => ({
          assignmentId: i.assignmentId,
          productId: i.productId,
          quantity: i.quantity,
          name: i.name,
        })),
      }),
    });
    const data = await res.json().catch(() => null);
    // Netzwerk-/Serverfehler dürfen den Checkout nicht blockieren – die verbindliche
    // Bestandsprüfung erfolgt ohnehin beim Bestellabschluss.
    if (!data || data.success === false) {
      return { ok: true, expiresAt: null, unavailable: [] };
    }
    return {
      ok: data.ok !== false,
      expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
      unavailable: Array.isArray(data.unavailable) ? data.unavailable : [],
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch {
    // Netzwerkfehler: nicht blockieren – die verbindliche Prüfung erfolgt beim Bestellabschluss.
    return { ok: true, expiresAt: null, unavailable: [] };
  }
}

/** Gibt die Reservierung einer Checkout-Sitzung frei (z. B. Warenkorb geleert / verlassen). */
export async function releaseStock(shopId: string): Promise<void> {
  let token: string | null = null;
  try {
    token = shopId ? sessionStorage.getItem(tokenKey(shopId)) : null;
  } catch {
    token = null;
  }
  if (!shopId || !token) return;
  try {
    await fetch(`/api/shop-customers/${shopId}/stock/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  } catch {
    // Beim Verlassen unkritisch – die Reservierung läuft automatisch ab.
  }
}
