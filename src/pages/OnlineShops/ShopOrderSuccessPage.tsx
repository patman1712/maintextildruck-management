
import React, { useEffect, useMemo, useState } from 'react';
import { useOutletContext, useParams, Link } from 'react-router-dom';
import {
  CheckCircle, Clock, XCircle, AlertTriangle, Package, Truck, MapPin,
  Printer, ArrowLeft, ShoppingBag, Mail, Building2,
} from 'lucide-react';
import { Shop } from '../../store';
import { useShopStore } from '../../shopStore';
import { ShopTemplate } from './template/templateEngine';

interface ShopContext {
  shop: Shop;
  primaryColor: string;
  shopBaseUrl: string;
  shopKey?: string;
  template?: any;
  customTemplateActive?: boolean;
  templateContext?: Record<string, any>;
}

const formatEuro = (value: unknown): string =>
  `${(Number(value) || 0).toFixed(2).replace('.', ',')} €`;

/**
 * Bestellabschlussseite.
 *
 * Wird nach erfolgreicher Bestellung aufgerufen und ausschließlich über das
 * serverseitig erzeugte, nicht erratbare Zugriffstoken geladen
 * (/order-success/:token bzw. /shop/:shopId/order-success/:token).
 *
 * Die dargestellten Daten stammen aus der gespeicherten Bestellung – nicht aus
 * dem Warenkorb. Ein Neuladen löst daher keine neue Bestellung aus.
 */
const ShopOrderSuccessPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const { shop, primaryColor, shopBaseUrl, template, customTemplateActive, templateContext } =
    useOutletContext<ShopContext>();
  const currentCustomer = useShopStore((s) => s.currentCustomer);

  const [data, setData] = useState<{ order: any; items: any[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!token) {
      setError('Bestellung nicht gefunden.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    fetch(`/api/shop-customers/order-success/${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((json) => {
        if (!active) return;
        if (!json.success || !json.data?.order) {
          setError(json.error || 'Bestellung nicht gefunden.');
          return;
        }
        // Mandantentrennung: Die Bestellung muss zum aktuell angezeigten Shop gehören.
        const orderShop = json.data.order.shop_id;
        if (shop?.id && orderShop && orderShop !== shop.id) {
          setError('Bestellung nicht gefunden.');
          return;
        }
        setData(json.data);
      })
      .catch(() => active && setError('Bestellung konnte nicht geladen werden.'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [token, shop?.id]);

  const order = data?.order;
  const items: any[] = data?.items || [];
  const isLoggedIn = !!currentCustomer;
  const shopUrl = shopBaseUrl || '/';
  const accountUrl = `${shopBaseUrl}/orders`;
  const orderStatusUrl = order?.id ? `${shopBaseUrl}/orders/${order.id}` : '';

  // Kontext für ein optionales Custom-Design (Block "order_success").
  // Alle Bestelldaten werden flach als Variablen bereitgestellt.
  const templatePageContext = useMemo(() => {
    if (!order) return { ...(templateContext || {}) };
    const bank = order.bank || {};
    const flatItems = items.map((it: any) => ({
      id: it.id || '',
      name: it.name || '',
      image: it.image || '',
      sku: it.sku || '',
      variant: it.variant || '',
      color: it.color || '',
      size: it.size || '',
      quantity: it.quantity || 0,
      unit_price: it.unit_price_formatted || formatEuro(it.unit_price),
      total_price: it.total_price_formatted || formatEuro(it.total_price),
      url: order.id ? `${shopBaseUrl}/orders/${order.id}` : '',
    }));
    return {
      ...(templateContext || {}),
      ...order,
      // Bankdaten flach verfügbar machen (Template-Engine kennt keine verschachtelten Objekte).
      bank_name: bank.name || '',
      bank_iban: bank.iban || '',
      bank_bic: bank.bic || '',
      order_items: flatItems,
      order_status_url: orderStatusUrl,
      account_url: accountUrl,
      shop_url: shopUrl,
      is_logged_in: isLoggedIn,
      item_count: flatItems.reduce((s: number, i: any) => s + (Number(i.quantity) || 0), 0),
    };
  }, [order, items, templateContext, shopBaseUrl, orderStatusUrl, accountUrl, shopUrl, isLoggedIn]);

  if (loading) {
    return (
      <div className="container mx-auto px-4 py-20 text-center">
        <div className="w-12 h-12 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin mx-auto mb-6" />
        <p className="text-slate-500 font-medium">Bestellung wird geladen...</p>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="container mx-auto px-4 py-20 text-center">
        <AlertTriangle size={48} className="mx-auto text-amber-400 mb-6" />
        <h1 className="text-3xl font-black uppercase italic tracking-tighter mb-4">Bestellung nicht gefunden</h1>
        <p className="text-slate-500 mb-8">{error || 'Diese Bestellbestätigung ist nicht mehr verfügbar.'}</p>
        <Link
          to={shopUrl}
          className="inline-block px-8 py-3 rounded-xl font-black uppercase tracking-widest text-sm text-white shadow-lg hover:scale-105 transition-all"
          style={{ backgroundColor: primaryColor }}
        >
          Zurück zum Shop
        </Link>
      </div>
    );
  }

  // Zahlungszustand: eingegangen / bezahlt / ausstehend / fehlgeschlagen / abgebrochen
  const paymentMeta = (() => {
    if (order.payment_paid) {
      return {
        label: 'Zahlung erfolgreich',
        detail: 'Deine Zahlung ist bei uns eingegangen.',
        Icon: CheckCircle,
        box: 'bg-green-50 border-green-100 text-green-700',
      };
    }
    if (order.payment_failed) {
      return {
        label: 'Zahlung fehlgeschlagen',
        detail: 'Die Zahlung konnte nicht abgeschlossen werden. Bitte kontaktiere uns oder versuche es erneut.',
        Icon: XCircle,
        box: 'bg-red-50 border-red-100 text-red-700',
      };
    }
    if (order.payment_cancelled) {
      return {
        label: 'Zahlung abgebrochen',
        detail: 'Die Zahlung wurde abgebrochen. Deine Bestellung ist gespeichert, aber noch nicht bezahlt.',
        Icon: XCircle,
        box: 'bg-slate-100 border-slate-200 text-slate-600',
      };
    }
    return {
      label: 'Zahlung ausstehend',
      detail: order.is_vorkasse
        ? 'Bitte überweise den Betrag mit dem angegebenen Verwendungszweck.'
        : 'Deine Zahlung ist noch nicht abgeschlossen.',
      Icon: Clock,
      box: 'bg-amber-50 border-amber-100 text-amber-700',
    };
  })();
  const PaymentIcon = paymentMeta.Icon;

  const standardBody = (
    <div className="container mx-auto px-4 py-12 max-w-5xl">
      {/* Kopf */}
      <div className="text-center mb-10">
        <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
          <CheckCircle className="text-green-600" size={44} />
        </div>
        <h1 className="text-4xl md:text-5xl font-black uppercase italic tracking-tighter mb-4">
          Vielen Dank für deine Bestellung!
        </h1>
        <p className="text-slate-500 font-medium leading-relaxed max-w-xl mx-auto">
          Deine Bestellung <span className="font-bold text-slate-700">#{order.order_number}</span> ist bei uns eingegangen.
          {order.email_sent
            ? ' Eine Bestätigung haben wir dir per E-Mail gesendet.'
            : ''}
        </p>
      </div>

      {/* Zahlungsstatus */}
      <div className={`flex items-start gap-4 p-5 rounded-2xl border mb-10 ${paymentMeta.box}`}>
        <PaymentIcon size={24} className="mt-0.5 flex-shrink-0" />
        <div>
          <div className="font-black uppercase tracking-widest text-sm">{paymentMeta.label}</div>
          <div className="text-sm font-medium opacity-90 mt-1">{paymentMeta.detail}</div>
        </div>
      </div>

      {/* Vorkasse: Bankverbindung + Verwendungszweck */}
      {order.is_vorkasse && order.bank && (
        <div className="bg-white rounded-3xl border-2 border-amber-100 shadow-sm p-8 mb-10">
          <h3 className="font-black uppercase italic tracking-tight text-slate-800 mb-6 flex items-center">
            <Building2 size={18} className="mr-2 text-amber-500" /> Zahlungsinformationen (Vorkasse)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 text-sm">
            {order.bank.name && (
              <div>
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Empfänger</div>
                <div className="font-bold text-slate-800">{order.bank.name}</div>
              </div>
            )}
            {order.bank.iban && (
              <div>
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">IBAN</div>
                <div className="font-bold text-slate-800 font-mono">{order.bank.iban}</div>
              </div>
            )}
            {order.bank.bic && (
              <div>
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">BIC</div>
                <div className="font-bold text-slate-800 font-mono">{order.bank.bic}</div>
              </div>
            )}
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Verwendungszweck</div>
              <div className="font-bold text-slate-800">{order.purpose}</div>
            </div>
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Zu zahlender Betrag</div>
              <div className="font-black text-slate-900 text-lg">{order.total_formatted}</div>
            </div>
          </div>
        </div>
      )}

      {/* Bestellinformationen */}
      <div className="bg-white rounded-3xl border border-slate-100 shadow-sm p-8 mb-10">
        <h3 className="font-black uppercase italic tracking-tight text-slate-800 mb-6">Bestellübersicht</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-5 text-sm">
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Bestellnummer</div>
            <div className="font-bold text-slate-800">#{order.order_number}</div>
          </div>
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Bestelldatum</div>
            <div className="font-bold text-slate-800">{order.order_date}</div>
          </div>
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Bestellstatus</div>
            <div className="font-bold text-slate-800">{order.order_status_label}</div>
          </div>
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Zahlungsstatus</div>
            <div className="font-bold text-slate-800">{order.payment_status_label}</div>
          </div>
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Zahlungsart</div>
            <div className="font-bold text-slate-800">{order.payment_method_label}</div>
          </div>
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Versandart</div>
            <div className="font-bold text-slate-800">{order.shipping_method_label}</div>
          </div>
          {order.delivery_time && (
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Voraussichtliche Lieferzeit</div>
              <div className="font-bold text-slate-800">{order.delivery_time}</div>
            </div>
          )}
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Kunde</div>
            <div className="font-bold text-slate-800">{order.customer_name}</div>
          </div>
          {order.customer_email && (
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">E-Mail</div>
              <div className="font-bold text-slate-800 break-all">{order.customer_email}</div>
            </div>
          )}
        </div>
      </div>

      {/* Adressen */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-10">
        <div className="bg-white rounded-3xl border border-slate-100 shadow-sm p-8">
          <h3 className="font-black uppercase italic tracking-tight text-slate-800 mb-4 flex items-center">
            <MapPin size={18} className="mr-2 text-slate-400" /> Rechnungsadresse
          </h3>
          <div className="text-slate-600 text-sm leading-relaxed font-medium">
            <p className="font-bold text-slate-900 mb-1">{order.customer_name}</p>
            <p>{order.billing_address}</p>
          </div>
        </div>
        <div className="bg-white rounded-3xl border border-slate-100 shadow-sm p-8">
          <h3 className="font-black uppercase italic tracking-tight text-slate-800 mb-4 flex items-center">
            {order.is_pickup ? <MapPin size={18} className="mr-2 text-orange-500" /> : <Truck size={18} className="mr-2 text-slate-400" />}
            Lieferadresse
          </h3>
          <div className="text-slate-600 text-sm leading-relaxed font-medium">
            {order.is_pickup ? (
              <p className="font-bold text-slate-900">{order.shipping_address}</p>
            ) : (
              <>
                <p className="font-bold text-slate-900 mb-1">{order.customer_name}</p>
                <p>{order.shipping_address}</p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Artikel */}
      <div className="bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden mb-10">
        <div className="p-6 border-b border-slate-50 bg-slate-50/50">
          <h3 className="font-black uppercase italic tracking-tight text-slate-800 flex items-center">
            <ShoppingBag size={18} className="mr-2 text-slate-400" /> Bestellte Artikel
          </h3>
        </div>
        <div className="divide-y divide-slate-50">
          {items.map((item) => (
            <div key={item.id} className="p-6 flex items-center justify-between gap-4">
              <div className="flex items-center space-x-4 min-w-0">
                <div className="w-16 h-16 bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-center text-slate-300 overflow-hidden flex-shrink-0">
                  {item.image ? (
                    <img src={item.image} alt={item.name} className="w-full h-full object-contain" loading="lazy" decoding="async" />
                  ) : (
                    <Package size={24} />
                  )}
                </div>
                <div className="min-w-0">
                  <h4 className="font-bold text-slate-800 truncate">{item.name}</h4>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {item.color && <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-bold uppercase">Farbe: {item.color}</span>}
                    {item.size && <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-bold uppercase">Größe: {item.size}</span>}
                    {item.sku && <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-bold uppercase">Art.-Nr.: {item.sku}</span>}
                  </div>
                  {item.notes && <div className="text-[10px] text-blue-600 font-medium mt-2 italic">Personalisierung: {item.notes}</div>}
                </div>
              </div>
              <div className="text-right flex-shrink-0">
                <div className="text-xs font-black text-slate-400 mb-1">{item.quantity} × {item.unit_price_formatted}</div>
                <div className="font-black text-slate-900 whitespace-nowrap">{item.total_price_formatted}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Summen */}
      <div className="flex justify-end mb-10">
        <div className="w-full sm:w-96 bg-white rounded-3xl border border-slate-100 shadow-sm p-8 space-y-3 text-sm">
          <div className="flex justify-between text-slate-500">
            <span>Warenwert</span>
            <span className="font-bold text-slate-700">{order.subtotal_formatted}</span>
          </div>
          {order.has_discount && (
            <div className="flex justify-between text-emerald-600">
              <span>{order.voucher_code ? `Gutschein (${order.voucher_code})` : 'Rabatt'}</span>
              <span className="font-bold">−{order.discount_formatted}</span>
            </div>
          )}
          <div className="flex justify-between text-slate-500">
            <span>{order.is_pickup ? 'Abholgebühr' : 'Versandkosten'}</span>
            <span className="font-bold text-slate-700">{order.shipping_cost > 0 ? order.shipping_cost_formatted : 'kostenlos'}</span>
          </div>
          <div className="flex justify-between text-xs text-slate-400 pt-2 border-t border-slate-100">
            <span>Netto</span>
            <span>{order.net_formatted}</span>
          </div>
          <div className="flex justify-between text-xs text-slate-400">
            <span>inkl. 19% MwSt.</span>
            <span>{order.tax_formatted}</span>
          </div>
          <div className="flex justify-between items-baseline pt-3 border-t border-slate-100">
            <span className="font-black uppercase tracking-widest text-xs">Gesamtbetrag</span>
            <span className="text-2xl font-black text-slate-900">{order.total_formatted}</span>
          </div>
        </div>
      </div>

      {/* E-Mail-Hinweis */}
      {order.email_sent && order.customer_email && (
        <p className="flex items-center justify-center gap-2 text-xs text-slate-400 mb-8">
          <Mail size={14} /> Bestellbestätigung gesendet an {order.customer_email}
        </p>
      )}

      {/* Aktionen */}
      <div className="flex flex-wrap items-center justify-center gap-3 print:hidden">
        {isLoggedIn && orderStatusUrl && (
          <Link
            to={orderStatusUrl}
            className="px-6 py-3 rounded-xl font-black uppercase tracking-widest text-xs text-white shadow-lg hover:scale-105 transition-all"
            style={{ backgroundColor: primaryColor }}
          >
            Bestellstatus ansehen
          </Link>
        )}
        {isLoggedIn && (
          <Link
            to={accountUrl}
            className="px-6 py-3 rounded-xl font-bold uppercase tracking-widest text-xs border-2 border-slate-200 text-slate-700 hover:bg-slate-50 transition-all"
          >
            Meine Bestellungen
          </Link>
        )}
        <Link
          to={shopUrl}
          className="px-6 py-3 rounded-xl font-bold uppercase tracking-widest text-xs border-2 border-slate-200 text-slate-700 hover:bg-slate-50 transition-all flex items-center"
        >
          <ArrowLeft size={14} className="mr-2" /> Zurück zum Shop
        </Link>
        <button
          type="button"
          onClick={() => window.print()}
          className="px-6 py-3 rounded-xl font-bold uppercase tracking-widest text-xs border-2 border-slate-200 text-slate-700 hover:bg-slate-50 transition-all flex items-center"
        >
          <Printer size={14} className="mr-2" /> Bestellübersicht drucken
        </button>
      </div>
    </div>
  );

  if (customTemplateActive && template?.blocks?.['order_success']) {
    return (
      <ShopTemplate
        template={template}
        page="order_success"
        context={templatePageContext}
        widgets={{ content: standardBody }}
        fallback={standardBody}
      />
    );
  }

  return standardBody;
};

export default ShopOrderSuccessPage;
