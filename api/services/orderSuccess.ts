/**
 * Aufbereitung der Bestelldaten für die öffentliche Bestellabschlussseite.
 *
 * Bewusst als reine Funktion gehalten (kein DB-Zugriff), damit sie unabhängig
 * getestet werden kann. Die Bestelldaten stammen ausschließlich aus der
 * serverseitig gespeicherten Bestellung – nicht aus dem Warenkorb des Kunden.
 */

export const VAT_RATE = 0.19;

export interface OrderSuccessBankDetails {
  bank_name?: string | null;
  bank_iban?: string | null;
  bank_bic?: string | null;
}

const round2 = (value: number): number => Math.round((Number(value) || 0) * 100) / 100;

/** Formatiert einen Betrag inkl. Währung (z. B. "1.234,56 €"). */
export const formatEuro = (value: unknown): string =>
  `${(Number(value) || 0).toFixed(2).replace('.', ',')} €`;

/** Wandelt einen SQLite-Zeitstempel (UTC) robust in ein Date-Objekt um. */
const parseDbDate = (value: unknown): Date | null => {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatOrderDate = (value: unknown): string => {
  const date = parseDbDate(value);
  if (!date) return '';
  return date.toLocaleString('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const ORDER_STATUS_LABELS: Record<string, string> = {
  active: 'In Bearbeitung',
  pending_payment: 'Zahlung ausstehend',
  pending: 'Ausstehend',
  completed: 'Abgeschlossen',
  shipped: 'Versendet',
  cancelled: 'Storniert',
  canceled: 'Storniert',
};

const PAYMENT_STATE_LABELS: Record<string, string> = {
  paid: 'Bezahlt',
  pending: 'Zahlung ausstehend',
  failed: 'Zahlung fehlgeschlagen',
  cancelled: 'Zahlung abgebrochen',
};

const isVorkasseMethod = (method: string): boolean => {
  const m = method.toLowerCase();
  return m.includes('vorkass') || m.includes('überweis') || m.includes('uberweis')
    || m.includes('bank') || m === 'advance' || m === 'bank_transfer';
};

const paymentStateOf = (raw: string): 'paid' | 'pending' | 'failed' | 'cancelled' => {
  const s = raw.toLowerCase().trim();
  if (s === 'paid' || s === 'completed' || s === 'succeeded') return 'paid';
  if (s === 'failed' || s === 'declined' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled' || s === 'aborted') return 'cancelled';
  return 'pending';
};

export interface OrderSuccessPayload {
  order: Record<string, any>;
  items: Record<string, any>[];
}

/**
 * Baut die für die Bestellabschlussseite (und das Custom-Design-Template)
 * benötigten Daten. `items` müssen bereits aufgelöste Bild-URLs enthalten.
 */
export function buildOrderSuccessPayload(
  order: any,
  items: any[],
  options: { bank?: OrderSuccessBankDetails | null; emailSent?: boolean; pickupLabel?: string | null } = {}
): OrderSuccessPayload {
  const list = Array.isArray(items) ? items : [];

  const mappedItems = list.map((it) => {
    const quantity = Number(it?.quantity) || 0;
    const unitPrice = Number(it?.price) || 0;
    const totalPrice = round2(unitPrice * quantity);
    const variant = [it?.color, it?.size].filter(Boolean).join(' · ');
    return {
      id: it?.id || '',
      name: it?.item_name || '',
      image: it?.image || null,
      sku: it?.item_number || '',
      variant,
      color: it?.color || '',
      size: it?.size || '',
      notes: it?.notes || '',
      quantity,
      unit_price: unitPrice,
      unit_price_formatted: formatEuro(unitPrice),
      total_price: totalPrice,
      total_price_formatted: formatEuro(totalPrice),
    };
  });

  const subtotal = round2(mappedItems.reduce((sum, it) => sum + it.total_price, 0));
  const discount = round2(Number(order?.discount_amount) || 0);
  const shippingCost = round2(Number(order?.shipping_costs) || 0);
  const total = round2(Number(order?.total_amount) || 0);

  const netSubtotal = Math.max(0, round2(subtotal - discount));
  const grossForTax = round2(netSubtotal + shippingCost);
  const net = round2(grossForTax / (1 + VAT_RATE));
  const tax = round2(grossForTax - net);

  const paymentRaw = String(order?.payment_status || '').trim();
  const paymentState = paymentStateOf(paymentRaw);
  const isPickup = String(order?.shipping_method || '').trim().toLowerCase() === 'pickup';
  const pickupLabel = String(options.pickupLabel || '').trim();
  const methodRaw = String(order?.payment_method || '').trim();
  const isVorkasse = isVorkasseMethod(methodRaw);
  const statusRaw = String(order?.status || '').trim();

  const invoiceNumber = String(order?.invoice_number || '').trim();
  const orderNumber = String(order?.order_number || '').trim();
  const showBankDetails = isVorkasse && paymentState !== 'paid';

  return {
    order: {
      id: order?.id || '',
      shop_id: order?.shop_id || '',
      order_number: orderNumber,
      invoice_number: invoiceNumber,
      order_date: formatOrderDate(order?.created_at),
      order_date_iso: order?.created_at || '',

      order_status: statusRaw,
      order_status_label: ORDER_STATUS_LABELS[statusRaw.toLowerCase()] || statusRaw || '',

      payment_status: paymentRaw,
      payment_state: paymentState,
      payment_status_label: PAYMENT_STATE_LABELS[paymentState],
      payment_paid: paymentState === 'paid',
      payment_pending: paymentState === 'pending',
      payment_failed: paymentState === 'failed',
      payment_cancelled: paymentState === 'cancelled',

      payment_method: methodRaw,
      payment_method_label: isVorkasse ? 'Vorkasse (Überweisung)' : (methodRaw || ''),
      is_vorkasse: isVorkasse,

      bank: showBankDetails && options.bank
        ? {
            name: options.bank.bank_name || '',
            iban: options.bank.bank_iban || '',
            bic: options.bank.bank_bic || '',
          }
        : null,
      // Verwendungszweck: bevorzugt die Rechnungsnummer (wie auf der Rechnung), sonst die Bestellnummer.
      purpose: invoiceNumber || orderNumber,

      shipping_method: order?.shipping_method || '',
      shipping_method_label: isPickup ? (pickupLabel || 'Abholung') : 'Versand (DHL)',
      is_pickup: isPickup,
      pickup_code: order?.pickup_code || '',
      pickup_compartment: order?.pickup_compartment || '',
      delivery_time: isPickup ? 'Abholbereit in ca. 10–14 Werktagen' : 'Lieferzeit ca. 10–14 Werktage',

      customer_name: order?.customer_name || '',
      customer_email: order?.customer_email || '',
      customer_phone: order?.customer_phone || '',
      billing_address: order?.customer_address || '',
      // Ein separates Lieferadressfeld existiert im Datenmodell nicht: bei Versand
      // entspricht die Liefer- der Rechnungsadresse, bei Abholung gilt die gewählte Abhol-/Übergabeoption.
      shipping_address: isPickup ? (pickupLabel || 'Abholung') : (order?.customer_address || ''),
      shipping_address_different: false,

      subtotal,
      subtotal_formatted: formatEuro(subtotal),
      discount,
      discount_formatted: formatEuro(discount),
      has_discount: discount > 0,
      voucher_code: order?.voucher_code || '',
      shipping_cost: shippingCost,
      shipping_cost_formatted: formatEuro(shippingCost),
      net,
      net_formatted: formatEuro(net),
      tax,
      tax_formatted: formatEuro(tax),
      total,
      total_formatted: formatEuro(total),

      email_sent: options.emailSent === true,
    },
    items: mappedItems,
  };
}
