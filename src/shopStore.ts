
import { create } from 'zustand';
import { getStockToken } from './pages/OnlineShops/stockHold';

export interface ShopCustomer {
  id: string;
  shop_id: string;
  email: string;
  customer_number?: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  street?: string;
  zip?: string;
  city?: string;
  phone?: string;
}

export interface CartItem {
  id: string;
  assignmentId?: string;
  productId: string;
  productNumber?: string;
  name: string;
  price: number;
  quantity: number;
  image?: string;
  size?: string;
  color?: string;
  personalization?: string;
  weight?: number;
  supplierId?: string;
  /**
   * Maximal erlaubte Menge in diesem Warenkorb (= verfügbarer Lagerbestand zum
   * Zeitpunkt des Hinzufügens). Wird NUR bei aktivierter Bestandsverwaltung
   * gesetzt; fehlt der Wert, greift keine Obergrenze (unverändertes Verhalten).
   */
  maxQuantity?: number;
}

export interface AppliedVoucher {
  code: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
}

interface ShopState {
  activeShopId: string | null;
  currentCustomer: ShopCustomer | null;
  cart: CartItem[];
  voucher: AppliedVoucher | null;
  isCartOpen: boolean;
  setActiveShop: (shopId: string) => void;
  login: (customer: ShopCustomer) => void;
  logout: () => void;
  addToCart: (item: CartItem) => void;
  removeFromCart: (id: string) => void;
  updateQuantity: (id: string, quantity: number) => void;
  clearCart: () => void;
  setVoucher: (voucher: AppliedVoucher | null) => void;
  setCartOpen: (open: boolean) => void;
  /**
   * Korrigiert den Warenkorb anhand serverseitiger Bestandsdaten: Mengen über
   * dem verfügbaren Bestand werden reduziert, ausverkaufte Positionen entfernt.
   * Liefert die vorgenommenen Korrekturen (für eine Kundenmitteilung).
   */
  reconcileStock: (entries: CartValidationEntry[]) => CartStockCorrection[];
  /** Serverseitige Prüfung + Korrektur des gespeicherten Warenkorbs in einem Schritt. */
  reconcileCartStock: (shopId: string) => Promise<CartStockCorrection[]>;
}

/**
 * Ermittelt die Obergrenze für eine Warenkorbposition. Wird nur dann gesetzt,
 * wenn mindestens ein gültiger (endlicher) Bestandswert vorliegt – andernfalls
 * bleibt die Menge unbegrenzt (unverändertes Standardverhalten).
 */
const resolveItemLimit = (values: Array<number | undefined>): number | undefined => {
  const finite = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!finite.length) return undefined;
  return Math.max(0, Math.floor(Math.min(...finite)));
};

const safeJsonParse = <T,>(value: string | null, fallback: T): T => {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

export interface CartValidationEntry {
  assignmentId?: string;
  productId?: string | null;
  name?: string;
  requested?: number;
  stock_enabled?: boolean;
  stock_total?: number;
  stock_sold?: number;
  stock_reserved?: number;
  stock_available?: number;
  available?: boolean;
  sold_out?: boolean;
  ok?: boolean;
}

/** Ergebnis der Warenkorb-Korrektur gegen den aktuellen Lagerbestand. */
export interface CartStockCorrection {
  id: string;
  name: string;
  previousQuantity: number;
  quantity: number;
  available: number;
  removed: boolean;
}

/**
 * Serverseitige Warenkorb-Prüfung gegen den Zentralbestand.
 * Wird vor jedem Hinzufügen/Erhöhen aufgerufen, damit niemals mehr Artikel als
 * tatsächlich verfügbar in den Warenkorb gelangen (auch bei mehreren Tabs oder
 * direkten API-Aufrufen). Die verbindliche, atomare Prüfung erfolgt zusätzlich
 * beim Bestellabschluss.
 */
export async function validateCartWithServer(
  shopId: string,
  items: Array<Pick<CartItem, 'assignmentId' | 'productId' | 'quantity' | 'name'>>
): Promise<{ ok: boolean; blocked: CartValidationEntry[]; entries: CartValidationEntry[] }> {
  try {
    const res = await fetch(`/api/shop-customers/${shopId}/cart/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
      body: JSON.stringify({
        items: items.map((i) => ({
          assignmentId: i.assignmentId,
          productId: i.productId,
          quantity: i.quantity,
          name: i.name,
        })),
        // Sitzungs-Token, damit die EIGENE Checkout-Reservierung nicht gegen
        // den Kunden selbst zählt.
        stockToken: getStockToken(shopId),
      }),
    });
    const data = await res.json().catch(() => null);
    const results: CartValidationEntry[] = Array.isArray(data?.data) ? data.data : [];
    // Bei Serverfehlern nicht blockieren – die verbindliche Prüfung beim Bestellabschluss greift.
    if (!data || data.success === false) return { ok: true, blocked: [], entries: [] };
    return { ok: data.ok !== false, blocked: results.filter((r) => r.ok === false), entries: results };
  } catch {
    return { ok: true, blocked: [], entries: [] };
  }
}

const cartKeyForShop = (shopId: string | null) => (shopId ? `shopCart:${shopId}` : 'shopCart');
const customerKeyForShop = (shopId: string | null) => (shopId ? `shopCustomer:${shopId}` : 'shopCustomer');
const voucherKeyForShop = (shopId: string | null) => (shopId ? `shopVoucher:${shopId}` : 'shopVoucher');

export const useShopStore = create<ShopState>((set, get) => ({
  activeShopId: null,
  currentCustomer: safeJsonParse(localStorage.getItem('shopCustomer'), null),
  cart: safeJsonParse(localStorage.getItem('shopCart'), []),
  voucher: null,
  isCartOpen: false,

  setActiveShop: (shopId) => {
    const scopedCartKey = cartKeyForShop(shopId);
    const scopedCustomerKey = customerKeyForShop(shopId);

    let cart = safeJsonParse<CartItem[]>(localStorage.getItem(scopedCartKey), []);
    let customer = safeJsonParse<ShopCustomer | null>(localStorage.getItem(scopedCustomerKey), null);
    const voucher = safeJsonParse<AppliedVoucher | null>(localStorage.getItem(voucherKeyForShop(shopId)), null);

    const legacyCart = safeJsonParse<CartItem[]>(localStorage.getItem('shopCart'), []);
    if (cart.length === 0 && legacyCart.length > 0 && !localStorage.getItem(scopedCartKey)) {
      cart = legacyCart;
      localStorage.setItem(scopedCartKey, JSON.stringify(legacyCart));
      localStorage.removeItem('shopCart');
    }

    const legacyCustomer = safeJsonParse<ShopCustomer | null>(localStorage.getItem('shopCustomer'), null);
    if (!customer && legacyCustomer && legacyCustomer.shop_id === shopId && !localStorage.getItem(scopedCustomerKey)) {
      customer = legacyCustomer;
      localStorage.setItem(scopedCustomerKey, JSON.stringify(legacyCustomer));
      localStorage.removeItem('shopCustomer');
    }

    set({ activeShopId: shopId, cart, currentCustomer: customer, voucher, isCartOpen: false });
  },
  
  login: (customer) => {
    set({ currentCustomer: customer });
    const shopId = customer.shop_id;
    localStorage.setItem(customerKeyForShop(shopId), JSON.stringify(customer));
  },
  
  logout: () => {
    set({ currentCustomer: null });
    set((state) => {
      localStorage.removeItem(customerKeyForShop(state.activeShopId));
      localStorage.removeItem('shopCustomer');
      return { currentCustomer: null };
    });
  },

  setCartOpen: (open) => set({ isCartOpen: open }),

  addToCart: (newItem) => {
    set((state) => {
      const existingItemIndex = state.cart.findIndex(item => item.id === newItem.id);
      const updatedCart = [...state.cart];

      // Artikel ohne verfügbaren Bestand werden gar nicht erst hinzugefügt
      // (greift nur bei aktivierter Bestandsgrenze, d. h. gesetztem maxQuantity).
      const incomingLimit = resolveItemLimit([newItem.maxQuantity]);
      if (incomingLimit === 0) {
        return { cart: state.cart };
      }

      if (existingItemIndex > -1) {
        const existing = updatedCart[existingItemIndex];
        const limit = resolveItemLimit([existing.maxQuantity, newItem.maxQuantity]);
        if (limit === 0) {
          // Zwischenzeitlich ausverkauft -> Position entfernen.
          updatedCart.splice(existingItemIndex, 1);
        } else {
          const combined = existing.quantity + newItem.quantity;
          updatedCart[existingItemIndex] = {
            ...existing,
            maxQuantity: limit !== undefined ? limit : existing.maxQuantity,
            quantity: limit !== undefined ? Math.min(combined, limit) : combined,
          };
        }
      } else {
        // Bei identischer Position die strengere Grenze des bereits vorhandenen
        // Eintrags übernehmen.
        const limit = resolveItemLimit([newItem.maxQuantity]);
        updatedCart.push({
          ...newItem,
          maxQuantity: limit,
          quantity: limit !== undefined ? Math.min(newItem.quantity, limit) : newItem.quantity,
        });
      }

      localStorage.setItem(cartKeyForShop(state.activeShopId), JSON.stringify(updatedCart));
      return { cart: updatedCart, isCartOpen: true }; // Automatically open cart when adding
    });
  },

  removeFromCart: (id) => {
    set((state) => {
      const updatedCart = state.cart.filter(item => item.id !== id);
      localStorage.setItem(cartKeyForShop(state.activeShopId), JSON.stringify(updatedCart));
      return { cart: updatedCart };
    });
  },

  updateQuantity: (id, quantity) => {
    set((state) => {
      const updatedCart = state.cart.map(item => {
        if (item.id !== id) return item;
        const limit = resolveItemLimit([item.maxQuantity]);
        let next = Math.floor(Number(quantity));
        if (!Number.isFinite(next)) next = 1;
        next = Math.max(1, next);
        // Obergrenze nur bei gesetztem maxQuantity (Bestandsverwaltung aktiv).
        if (limit !== undefined) next = Math.min(next, Math.max(1, limit));
        return { ...item, quantity: next };
      });
      localStorage.setItem(cartKeyForShop(state.activeShopId), JSON.stringify(updatedCart));
      return { cart: updatedCart };
    });
  },

  clearCart: () => {
    set((state) => {
      localStorage.removeItem(cartKeyForShop(state.activeShopId));
      localStorage.removeItem('shopCart');
      localStorage.removeItem(voucherKeyForShop(state.activeShopId));
      return { cart: [], voucher: null };
    });
  },

  setVoucher: (voucher) => {
    set((state) => {
      const key = voucherKeyForShop(state.activeShopId);
      if (voucher) {
        localStorage.setItem(key, JSON.stringify(voucher));
      } else {
        localStorage.removeItem(key);
      }
      return { voucher };
    });
  },

  reconcileStock: (entries) => {
    const corrections: CartStockCorrection[] = [];
    const state = get();
    if (!state.cart.length || !Array.isArray(entries) || entries.length === 0) return corrections;

    // Nur Positionen mit aktiver Bestandsverwaltung werden begrenzt. Produkte
    // ohne Bestandsverwaltung bleiben unverändert (kein maxQuantity -> keine Grenze).
    const availableByAssignment = new Map<string, { available: number; name: string }>();
    for (const entry of entries) {
      if (entry?.assignmentId && entry.stock_enabled === true && typeof entry.stock_available === 'number') {
        availableByAssignment.set(entry.assignmentId, {
          available: Math.max(0, entry.stock_available),
          name: entry.name || '',
        });
      }
    }
    if (availableByAssignment.size === 0) return corrections;

    // Verfügbaren Bestand über mehrere Warenkorbzeilen desselben Assignments verteilen.
    const remaining = new Map<string, number>();
    for (const [assignmentId, info] of availableByAssignment) {
      remaining.set(assignmentId, info.available);
    }

    let changed = false;
    const nextCart: CartItem[] = [];
    for (const item of state.cart) {
      const info = item.assignmentId ? availableByAssignment.get(item.assignmentId) : undefined;
      if (!info) {
        nextCart.push(item);
        continue;
      }
      const left = remaining.get(item.assignmentId as string) ?? 0;
      if (left <= 0) {
        // Ausverkauft -> Position entfernen.
        corrections.push({
          id: item.id,
          name: item.name,
          previousQuantity: item.quantity,
          quantity: 0,
          available: 0,
          removed: true,
        });
        changed = true;
        continue;
      }
      const newQty = Math.min(item.quantity, left);
      remaining.set(item.assignmentId as string, left - newQty);
      const quantityChanged = newQty !== item.quantity;
      const limitChanged = item.maxQuantity !== info.available;
      if (quantityChanged) {
        corrections.push({
          id: item.id,
          name: item.name,
          previousQuantity: item.quantity,
          quantity: newQty,
          available: info.available,
          removed: false,
        });
      }
      // Grenze immer auffrischen, damit auch der Plus-Button korrekt begrenzt.
      nextCart.push({ ...item, quantity: newQty, maxQuantity: info.available });
      if (quantityChanged || limitChanged) changed = true;
    }

    if (changed) {
      set({ cart: nextCart });
      localStorage.setItem(cartKeyForShop(state.activeShopId), JSON.stringify(nextCart));
    }
    return corrections;
  },

  reconcileCartStock: async (shopId) => {
    if (!shopId) return [];
    const state = get();
    if (!state.cart.length) return [];
    const result = await validateCartWithServer(shopId, state.cart);
    return get().reconcileStock(result.entries);
  },
}));
