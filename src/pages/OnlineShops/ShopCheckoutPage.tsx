
import React, { useState, useEffect } from 'react';
import { useOutletContext, Link, useNavigate } from 'react-router-dom';
import { CreditCard, Truck, MapPin, CheckCircle, ArrowLeft, ArrowRight, ShieldCheck, ShoppingBag, ShoppingCart, Ticket, X, Loader2, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import { PayPalScriptProvider, PayPalButtons } from "@paypal/react-paypal-js";
import { Shop } from '../../store';
import { useShopStore } from '../../shopStore';
import { ShopTemplate } from './template/templateEngine';
import { getCategoryAccess } from './categoryAccess';
import { reserveStock, releaseStock, getStockToken } from './stockHold';

interface ShopContext {
  shop: Shop;
  primaryColor: string;
  shopBaseUrl: string;
  shopKey: string;
  template?: any;
  customTemplateActive?: boolean;
  templateContext?: Record<string, any>;
}

const ShopCheckoutPage: React.FC = () => {
  const navigate = useNavigate();
  const { shop, primaryColor, shopBaseUrl, template, customTemplateActive, templateContext } = useOutletContext<ShopContext>();
  const { cart, currentCustomer, clearCart, voucher, setVoucher } = useShopStore();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [agbAccepted, setAgbAccepted] = useState(false);
  const guestCheckoutEnabled = (shop as any).guest_checkout_enabled === undefined || (shop as any).guest_checkout_enabled === null ? true : !!(shop as any).guest_checkout_enabled;
  const [shippingConfig, setShippingConfig] = useState<any>(null);
  const [shippingCost, setShippingCost] = useState(5.95);
  const [paypalConfig, setPaypalConfig] = useState<{ clientId: string, mode: string } | null>(null);
  const [selectedShippingMethod, setSelectedShippingMethod] = useState<string>('dhl');

  const [voucherInput, setVoucherInput] = useState('');
  const [voucherChecking, setVoucherChecking] = useState(false);
  const [voucherError, setVoucherError] = useState('');
  const vouchersEnabled = !!(shop as any)?.vouchers_enabled;

  const cartTotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  const shipping = shippingCost;

  // Rabatt nur auf den Warenwert (cartTotal), niemals auf die Versandkosten.
  const voucherDiscount = voucher
    ? Math.round(
        Math.min(
          voucher.discountType === 'fixed'
            ? voucher.discountValue
            : (cartTotal * voucher.discountValue) / 100,
          cartTotal
        ) * 100
      ) / 100
    : 0;
  // Grundlage für "versandkostenfrei ab X €" ist der Warenwert NACH Gutscheinabzug.
  const netSubtotal = Math.max(0, cartTotal - voucherDiscount);
  const total = netSubtotal + shipping;

  const freeShippingThreshold = Number(shippingConfig?.free_shipping_threshold) > 0 ? Number(shippingConfig.free_shipping_threshold) : null;
  const freeShippingReached = freeShippingThreshold !== null && netSubtotal >= freeShippingThreshold;
  const freeShippingRemaining = freeShippingThreshold !== null && !freeShippingReached ? freeShippingThreshold - netSubtotal : null;

  // Individuelle Abhol-/Übergabeoptionen des Shops (nur aktivierte).
  const pickupOptions: any[] = Array.isArray(shippingConfig?.pickup_options)
    ? shippingConfig.pickup_options.filter((o: any) => o && o.enabled)
    : [];
  const isPickupSelected = selectedShippingMethod !== 'dhl';
  const selectedPickupOption = isPickupSelected ? pickupOptions.find((o: any) => o.id === selectedShippingMethod) : undefined;

  // 🧺 Checkout-Reservierung: hält knappen Bestand (z. B. letztes Trikot, Bestand 1)
  // kurzzeitig für diese Sitzung, damit kein anderer Kunde dieselbe Ware gleichzeitig
  // kaufen kann. Die Reservierung läuft automatisch ab (15 Min) und gibt den Bestand frei.
  const [stockExpiresAt, setStockExpiresAt] = useState<string | null>(null);
  const [stockRemainingMs, setStockRemainingMs] = useState<number | null>(null);
  const [stockBlocked, setStockBlocked] = useState<string | null>(null);

  // Warenkorb-Signatur: Reservierung nur bei echter Warenkorb-Änderung erneuern.
  const cartSignature = cart.map((i) => `${i.id}:${i.quantity}`).join('|');

  const applyReservation = (expiresAt: string | null, ok: boolean, error?: string, unavailable?: any[]) => {
    setStockExpiresAt(expiresAt);
    if (ok) {
      setStockBlocked(null);
      return;
    }
    const first = unavailable?.[0];
    setStockBlocked(
      first
        ? `„${first.name || 'Artikel'}" ist leider nicht mehr ausreichend verfügbar (nur noch ${first.available ?? 0}×). Bitte Menge anpassen oder Artikel entfernen.`
        : (error || 'Ein Artikel ist nicht mehr verfügbar.')
    );
  };

  // Beim Betreten der Kasse und bei jeder Warenkorb-Änderung reservieren.
  useEffect(() => {
    if (!shop?.id || cart.length === 0) return;
    let cancelled = false;
    reserveStock(shop.id, cart).then((result) => {
      if (cancelled) return;
      applyReservation(result.expiresAt, result.ok, result.error, result.unavailable);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shop?.id, cartSignature]);

  // Countdown bis zum Ablauf der Reservierung.
  useEffect(() => {
    if (!stockExpiresAt) { setStockRemainingMs(null); return; }
    const update = () => setStockRemainingMs(Math.max(0, new Date(stockExpiresAt).getTime() - Date.now()));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [stockExpiresAt]);

  // Abgelaufene Reservierung automatisch erneuern – oder den Kunden informieren,
  // wenn der Artikel zwischenzeitlich vergriffen ist.
  useEffect(() => {
    if (stockRemainingMs !== 0 || !shop?.id || cart.length === 0) return;
    let cancelled = false;
    reserveStock(shop.id, cart).then((result) => {
      if (cancelled) return;
      applyReservation(result.expiresAt, result.ok, result.error, result.unavailable);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockRemainingMs, shop?.id]);

  // Beim Verlassen der Kasse die Reservierung freigeben (Bestand sofort verfügbar).
  useEffect(() => {
    const id = shop?.id;
    return () => { if (id) releaseStock(id); };
  }, [shop?.id]);

  // WICHTIG: Dieser Effekt liegt bewusst VOR allen vorzeitigen Returns, damit die
  // Anzahl der Hooks über alle Renders hinweg konstant bleibt (sonst React Error #300).
  useEffect(() => {
    if (!guestCheckoutEnabled && !currentCustomer && step !== 1) {
      setStep(1);
    }
  }, [guestCheckoutEnabled, currentCustomer, step]);

  const stockRemainingLabel = (() => {
    if (stockRemainingMs === null) return '';
    const totalSeconds = Math.ceil(stockRemainingMs / 1000);
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  })();

  useEffect(() => {
    // Fetch PayPal Config (shop-eigener Account, sonst globaler Standard)
    if (!shop?.id) return;
    fetch(`/api/paypal/config?shopId=${shop.id}`)
        .then(res => res.json())
        .then(data => {
            if (data.success) {
                setPaypalConfig({ clientId: data.clientId, mode: data.mode });
            }
        })
        .catch(console.error);
  }, [shop?.id]);

  useEffect(() => {
    if (shop?.id) {
        fetch(`/api/shops/${shop.id}/shipping-config`)
            .then(res => res.json())
            .then(data => {
                if (data.success && data.data) {
                    setShippingConfig(data.data);
                }
            })
            .catch(console.error);
    }
  }, [shop?.id]);

  useEffect(() => {
    if (isPickupSelected) {
        // Gebühr der gewählten individuellen Abhol-/Übergabeoption (0 = kostenlos).
        const fee = selectedPickupOption ? Number(selectedPickupOption.fee) || 0 : 0;
        setShippingCost(fee);
        return;
    }
    // 🚚 Versandkostenfrei ab X € (bezogen auf den Warenwert nach Gutscheinabzug)
    const freeThreshold = shippingConfig?.free_shipping_threshold;
    if (freeThreshold !== null && freeThreshold !== undefined && Number(freeThreshold) > 0 && netSubtotal >= Number(freeThreshold)) {
        setShippingCost(0);
        return;
    }
    if (shippingConfig && shippingConfig.shipping_tiers && Array.isArray(shippingConfig.shipping_tiers) && shippingConfig.shipping_tiers.length > 0) {
        // Gesamtgewicht = Summe (Stückgewicht × Menge) aller Artikel + Verpackungsgewicht.
        let totalWeight = 0;
        cart.forEach(item => {
             const unitWeight = Number(item.weight);
             const quantity = Number(item.quantity);
             if (!isNaN(unitWeight) && !isNaN(quantity)) totalWeight += unitWeight * quantity;
        });
        const packaging = parseFloat(String(shippingConfig.packaging_weight).replace(',', '.'));
        if (!isNaN(packaging)) totalWeight += packaging;

        console.log(`Checkout Weight Calculation: Items + Pkg = ${totalWeight}kg`);

        // Staffeln kopieren (nicht das Context-Objekt in-place sortieren) und numerisch normalisieren.
        const tiers = shippingConfig.shipping_tiers
            .map((t: any) => ({
                min_weight: Number(t.min_weight) || 0,
                max_weight: Number(t.max_weight) || 0,
                price: Number(t.price) || 0,
            }))
            .sort((a: any, b: any) => a.min_weight - b.min_weight);

        // Passende Staffel bestimmen. Wichtig: Es wird IMMER ein Preis gesetzt.
        // Liegt das Gewicht in einer Lücke oder über der letzten Staffel, greift die oberste Staffel;
        // liegt es unter der ersten Staffel, greift die erste. So bleiben die Versandkosten
        // beim Erhöhen der Menge nie auf einem alten Wert "hängen".
        let tier = tiers.find((t: any) => totalWeight >= t.min_weight && totalWeight < t.max_weight);
        if (!tier) {
            tier = (totalWeight < tiers[0].min_weight) ? tiers[0] : tiers[tiers.length - 1];
        }
        setShippingCost(tier.price);
    }
  }, [cart, shippingConfig, selectedShippingMethod, netSubtotal]);

  const handleApplyVoucher = async () => {
    const code = voucherInput.trim();
    if (!code) return;
    setVoucherChecking(true);
    setVoucherError('');
    try {
      const res = await fetch(`/api/shops/${shop.id}/voucher/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          subtotal: cartTotal,
          email: address.email || currentCustomer?.email || null,
          customerId: currentCustomer?.id || null,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.valid) {
        setVoucher({
          code: data.code,
          discountType: data.discount_type,
          discountValue: Number(data.discount_value) || 0,
        });
        setVoucherInput('');
      } else {
        setVoucher(null);
        setVoucherError(data?.error || 'Der Gutscheincode ist ungültig.');
      }
    } catch {
      setVoucher(null);
      setVoucherError('Der Gutscheincode konnte nicht geprüft werden.');
    } finally {
      setVoucherChecking(false);
    }
  };

  const handleRemoveVoucher = () => {
    setVoucher(null);
    setVoucherError('');
    setVoucherInput('');
  };

  // 🎟️ Gutschein erneut prüfen – z. B. wenn er zwischenzeitlich deaktiviert oder abgelaufen ist.
  const revalidateVoucher = async (): Promise<boolean> => {
    if (!voucher) return true;
    try {
      const res = await fetch(`/api/shops/${shop.id}/voucher/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: voucher.code,
          subtotal: cartTotal,
          email: address?.email || currentCustomer?.email || null,
          customerId: currentCustomer?.id || null,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.valid) {
        setVoucher({
          code: data.code,
          discountType: data.discount_type,
          discountValue: Number(data.discount_value) || 0,
        });
        return true;
      }
      setVoucher(null);
      setVoucherError(`${voucher.code}: ${data?.error || 'Der Gutscheincode ist nicht mehr gültig.'}`);
      return false;
    } catch {
      // Bei Netzwerkfehlern nicht blockieren – der Server prüft beim Bestellen erneut.
      return true;
    }
  };

  // Beim Aufruf der Kasse einmalig prüfen, ob der hinterlegte Code noch gültig ist.
  useEffect(() => {
    if (voucher) revalidateVoucher();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [orderComplete, setOrderComplete] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState({
    firstName: currentCustomer?.first_name || '',
    lastName: currentCustomer?.last_name || '',
    company: currentCustomer?.company || '',
    street: currentCustomer?.street || '',
    zip: currentCustomer?.zip || '',
    city: currentCustomer?.city || '',
    email: currentCustomer?.email || '',
    phone: currentCustomer?.phone || ''
  });
  const [paymentMethod, setPaymentMethod] = useState('PayPal');
  // WICHTIG: E-Mail ist IMMER Pflichtfeld - auch bei Gastbestellungen (Kontakt für Bestellbestätigung/Statusinfos).
  const isEmailValid = /^\S+@\S+\.\S+$/.test(address.email);
  // WICHTIG: Adress-Pflichtfelder IMMER - auch bei Pickup! Das sind die Rechnungsadressendaten!
  const canProceedFromAddress =
    !!address.firstName &&
    !!address.lastName &&
    !!address.street &&
    !!address.zip &&
    !!address.city &&
    isEmailValid;

  const handlePlaceOrder = async (transactionId?: string): Promise<boolean> => {
    if (!guestCheckoutEnabled && !currentCustomer) {
      const msg = 'Gastbestellungen sind in diesem Shop deaktiviert. Bitte einloggen oder registrieren.';
      setError(msg);
      alert(msg);
      return false;
    }
    // AGB-/Datenschutz-Zustimmung ist Pflicht (zusätzlich zur serverseitigen Prüfung).
    if (!agbAccepted) {
      const msg = 'Bitte bestätigen Sie die AGB und die Datenschutzerklärung, um die Bestellung abzuschließen.';
      setError(msg);
      alert(msg);
      return false;
    }
    // Ein zwischenzeitlich nicht mehr verfügbarer Artikel blockiert die Bestellung.
    if (stockBlocked) {
      setError(stockBlocked);
      alert(stockBlocked);
      return false;
    }
    console.log('Place order clicked');
    setLoading(true);
    setError(null);
    try {
      console.log('Sending order request...', { shopId: shop.id, customerId: currentCustomer?.id, itemsCount: cart.length });
      const res = await fetch(`/api/shop-customers/${shop.id}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: currentCustomer?.id,
          items: cart,
          address,
          paymentMethod,
          paymentStatus: transactionId ? 'paid' : 'open',
          transactionId,
          totalAmount: total,
          shippingCosts: shipping,
          shipping_method: isPickupSelected ? 'pickup' : 'dhl',
          pickupOptionId: isPickupSelected ? (selectedPickupOption?.id || null) : null,
          voucherCode: voucher?.code || null,
          categoryAccess: getCategoryAccess(shop.id),
          // Sitzungs-Token der eigenen Checkout-Reservierung: sie geht mit der
          // Bestellung auf und blockiert den Kunden nicht selbst.
          stockToken: getStockToken(shop.id),
          agbAccepted: true
        })
      });
      const data = await res.json();
      console.log('Order response:', data);
      if (data.success) {
        const successToken = data?.data?.successToken;
        // Nach erfolgreicher Bestellung IMMER auf die Bestellabschlussseite leiten.
        // orderComplete verhindert einen kurzen "Warenkorb ist leer"-Blitz vor dem Routing.
        setOrderComplete(true);
        clearCart();
        if (successToken) {
          navigate(`${shopBaseUrl}/order-success/${successToken}`, { replace: true });
        }
        return true;
      } else {
        const errorMsg = data.error || 'Fehler beim Aufgeben der Bestellung.';
        setError(errorMsg);
        alert(errorMsg);
        return false;
      }
    } catch (err: any) {
      console.error('Order error:', err);
      const errorMsg = 'Ein technischer Fehler ist aufgetreten: ' + err.message;
      setError(errorMsg);
      alert(errorMsg);
      return false;
    } finally {
      setLoading(false);
    }
  };

  if (cart.length === 0 && !orderComplete) {
    return (
      <div className="container mx-auto px-4 py-20 text-center">
        <ShoppingCart size={48} className="mx-auto text-slate-200 mb-6" />
        <h1 className="text-3xl font-black uppercase italic tracking-tighter mb-4">Dein Warenkorb ist leer</h1>
        <Link to={`${shopBaseUrl}`} className="text-blue-600 font-bold hover:underline">Zurück zum Shop</Link>
      </div>
    );
  }

  if (orderComplete) {
    return (
      <div className="container mx-auto px-4 py-20 flex justify-center">
        <div className="max-w-md w-full bg-white rounded-3xl shadow-2xl p-12 text-center border border-green-50 overflow-hidden relative">
          <div className="absolute top-0 left-0 w-full h-2 bg-green-500"></div>
          <div className="w-24 h-24 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-8 animate-bounce">
            <CheckCircle className="text-green-600" size={48} />
          </div>
          <h1 className="text-4xl font-black uppercase italic tracking-tighter mb-4">Bestellung erfolgreich!</h1>
          <p className="text-slate-500 mb-10 leading-relaxed font-medium">
            Vielen Dank für deine Bestellung. Deine Bestellung wird nun individuell für dich angefertigt.
          </p>
          <Link 
            to={`${shopBaseUrl}`}
            className="inline-block px-10 py-4 rounded-xl font-black uppercase tracking-widest text-sm text-white shadow-lg hover:scale-105 transition-all"
            style={{ backgroundColor: primaryColor }}
          >
            Zurück zum Shop
          </Link>
        </div>
      </div>
    );
  }

  const standardBody = (
    <div className="container mx-auto px-4 py-12">
      <div className="flex items-center justify-between mb-12 border-b border-slate-100 pb-8">
        <h1 className="text-4xl font-black uppercase italic tracking-tighter flex items-center">
          <ShieldCheck className="mr-4 text-green-500" size={36} />
          Sicher zur Kasse
        </h1>
        <div className="hidden md:flex items-center space-x-4">
            <div className={`flex items-center ${step >= 1 ? 'text-slate-900' : 'text-slate-300'}`}>
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold mr-2 ${step >= 1 ? 'bg-slate-900 text-white' : 'bg-slate-100'}`}>1</span>
                <span className="text-xs font-black uppercase tracking-widest">Adresse</span>
            </div>
            <div className="w-8 h-[2px] bg-slate-100"></div>
            <div className={`flex items-center ${step >= 2 ? 'text-slate-900' : 'text-slate-300'}`}>
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold mr-2 ${step >= 2 ? 'bg-slate-900 text-white' : 'bg-slate-100'}`}>2</span>
                <span className="text-xs font-black uppercase tracking-widest">Zahlung</span>
            </div>
            <div className="w-8 h-[2px] bg-slate-100"></div>
            <div className={`flex items-center ${step >= 3 ? 'text-slate-900' : 'text-slate-300'}`}>
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold mr-2 ${step >= 3 ? 'bg-slate-900 text-white' : 'bg-slate-100'}`}>3</span>
                <span className="text-xs font-black uppercase tracking-widest">Abschluss</span>
            </div>
        </div>
      </div>

      {stockBlocked ? (
        <div className="mb-8 bg-red-50 border border-red-200 text-red-700 rounded-2xl px-5 py-4 flex items-start gap-3 text-sm font-bold">
          <AlertCircle size={18} className="mt-0.5 flex-shrink-0" />
          <span>{stockBlocked}</span>
        </div>
      ) : (stockExpiresAt && stockRemainingMs !== null && stockRemainingMs > 0) ? (
        <div className="mb-8 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl px-5 py-4 flex items-center gap-3 text-sm font-bold">
          <Clock size={18} className="flex-shrink-0" />
          <span>Deine Artikel sind für <strong>{stockRemainingLabel} Min.</strong> reserviert. Bitte schließe die Bestellung rechtzeitig ab, sonst werden sie wieder freigegeben.</span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-12">
        <div className="lg:col-span-2 space-y-8">
          {step === 1 && (
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-8 space-y-8 animate-in fade-in duration-500">
              <div className="flex items-center space-x-3 mb-2">
                <MapPin size={24} className="text-slate-400" />
                <h2 className="text-xl font-black uppercase italic tracking-tight">Lieferadresse & Versandart</h2>
              </div>
              
              {!guestCheckoutEnabled && !currentCustomer && (
                <div className="bg-red-50 p-6 rounded-xl border border-red-100 mb-8 space-y-3">
                  <div className="text-sm text-red-700 font-black uppercase tracking-widest">Gastbestellung deaktiviert</div>
                  <div className="text-sm text-red-700 font-medium">Bitte logge dich ein oder registriere dich, um zu bestellen.</div>
                  <div className="flex gap-3 pt-2">
                    <Link to={`${shopBaseUrl}/login`} className="px-4 py-2 bg-white border border-red-200 rounded-lg text-red-700 font-bold text-sm hover:bg-red-50">Einloggen</Link>
                    <Link to={`${shopBaseUrl}/register`} className="px-4 py-2 bg-red-600 rounded-lg text-white font-bold text-sm hover:bg-red-700">Registrieren</Link>
                  </div>
                </div>
              )}

              {!currentCustomer && (
                <div className="bg-slate-50 p-6 rounded-xl border border-slate-100 mb-8 flex items-center justify-between">
                  <div className="text-sm text-slate-600 font-medium">Bereits ein Konto? Melde dich an für schnelleren Checkout.</div>
                  <Link to={`${shopBaseUrl}/login`} className="text-blue-600 font-bold text-sm underline hover:text-blue-800">Jetzt einloggen</Link>
                </div>
              )}

              {/* Shipping Method Selection */}
              {shippingConfig?.pickup_enabled && (
                <div className="space-y-4">
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 border-b pb-2">Versandart wählen</h3>
                  <div className="grid gap-4">
                    <label className={`flex items-start p-5 border-2 rounded-2xl cursor-pointer transition-all group ${selectedShippingMethod === 'dhl' ? 'border-blue-500 bg-blue-50/40' : 'border-slate-100 hover:border-blue-100 hover:bg-blue-50/20'}`}>
                      <input 
                          type="radio" 
                          name="shipping_method" 
                          className="w-5 h-5 text-blue-600 mt-0.5" 
                          checked={selectedShippingMethod === 'dhl'} 
                          onChange={() => setSelectedShippingMethod('dhl')} 
                      />
                      <div className="ml-4 flex-1">
                        <div className="font-black uppercase italic tracking-tighter text-slate-800 flex items-center">
                          <Truck size={16} className="mr-2 text-blue-600" /> DHL Versand
                        </div>
                        <div className="text-xs text-slate-500 font-medium mt-1">Wir liefern deine Bestellung bequem nach Hause.</div>
                      </div>
                    </label>
                    {pickupOptions.map((option: any) => {
                      const optionFee = Number(option.fee) || 0;
                      const isSelected = selectedShippingMethod === option.id;
                      return (
                        <label key={option.id} className={`flex items-start p-5 border-2 rounded-2xl cursor-pointer transition-all group ${isSelected ? 'border-orange-500 bg-orange-50/40' : 'border-slate-100 hover:border-orange-100 hover:bg-orange-50/20'}`}>
                          <input
                              type="radio"
                              name="shipping_method"
                              className="w-5 h-5 text-orange-600 mt-0.5"
                              checked={isSelected}
                              onChange={() => setSelectedShippingMethod(option.id)}
                          />
                          <div className="ml-4 flex-1">
                            <div className="font-black uppercase italic tracking-tighter text-slate-800 flex items-center">
                              <MapPin size={16} className="mr-2 text-orange-600" /> {option.label || 'Abholung / Übergabe'}
                            </div>
                            {option.description && (
                              <div className="text-xs text-slate-500 font-medium mt-1">{option.description}</div>
                            )}
                            {optionFee > 0 ? (
                              <div className="text-xs font-bold text-orange-700 mt-2">Gebühr: {optionFee.toFixed(2).replace('.', ',')} €</div>
                            ) : (
                              <div className="text-xs font-bold text-green-700 mt-2">Kostenlos</div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Vorname*</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.firstName} onChange={e => setAddress({...address, firstName: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Nachname*</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.lastName} onChange={e => setAddress({...address, lastName: e.target.value})} />
                </div>
                <div className="col-span-full space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Firma (Optional)</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.company} onChange={e => setAddress({...address, company: e.target.value})} />
                </div>
                <div className="col-span-full space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Straße & Hausnummer*</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.street} onChange={e => setAddress({...address, street: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">PLZ*</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.zip} onChange={e => setAddress({...address, zip: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Stadt*</label>
                  <input type="text" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium" value={address.city} onChange={e => setAddress({...address, city: e.target.value})} />
                </div>
                {isPickupSelected && (
                  <div className="col-span-full">
                    <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 text-sm">
                      <div className="font-bold text-orange-800 flex items-center mb-2">
                        <MapPin size={14} className="mr-2" /> {selectedPickupOption?.label || 'Abholung / Übergabe'}
                      </div>
                      <div className="text-orange-700 text-xs leading-relaxed">
                        <strong>Hinweis:</strong> Die oben angegebenen Adressdaten dienen ausschließlich als <strong>Rechnungsadresse</strong> und werden auf deiner Rechnung abgebildet.<br />
                        {selectedPickupOption?.description
                          ? selectedPickupOption.description
                          : 'Die Lieferung erfolgt nicht! Du holst deine Bestellung persönlich bei uns ab. Du erhältst bald eine E-Mail mit Abholcode + Fachnummer, sobald sie fertig ist.'}
                      </div>
                    </div>
                  </div>
                )}
                <div className="col-span-full space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">E-Mail*</label>
                  <input
                    type="email"
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium"
                    value={address.email}
                    onChange={e => setAddress({...address, email: e.target.value})}
                  />
                  {!isEmailValid && (
                    <div className="text-xs text-red-600 font-bold">Bitte eine gültige E-Mail-Adresse eingeben.</div>
                  )}
                </div>
                <div className="col-span-full space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Telefon (Optional)</label>
                  <input
                    type="tel"
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-200 transition-all font-medium"
                    value={address.phone}
                    onChange={e => setAddress({...address, phone: e.target.value})}
                  />
                </div>
              </div>

              <div className="flex justify-end pt-8">
                <button 
                  onClick={() => {
                    console.log('Moving to step 2');
                    setStep(2);
                  }}
                  disabled={(!guestCheckoutEnabled && !currentCustomer) || !canProceedFromAddress}
                  className="px-10 py-4 rounded-xl font-black uppercase tracking-widest text-sm text-white shadow-lg hover:scale-105 transition-all flex items-center group disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ backgroundColor: primaryColor }}
                >
                  <span>Weiter zur Zahlung</span>
                  <ArrowRight size={18} className="ml-2 group-hover:translate-x-1 transition-transform" />
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-8 space-y-8 animate-in fade-in duration-500">
              <div className="flex items-center space-x-3 mb-2">
                <CreditCard size={24} className="text-slate-400" />
                <h2 className="text-xl font-black uppercase italic tracking-tight">Zahlungsmethode</h2>
              </div>

              <div className="grid gap-4">
                <label className={`flex items-center p-6 border-2 border-slate-100 rounded-2xl cursor-pointer hover:border-blue-100 hover:bg-blue-50/20 transition-all group ${!paypalConfig ? 'opacity-50 cursor-not-allowed' : ''}`}>
                  <input 
                      type="radio" 
                      name="payment" 
                      className="w-5 h-5 text-blue-600" 
                      checked={paymentMethod === 'PayPal'} 
                      onChange={() => paypalConfig && setPaymentMethod('PayPal')} 
                      disabled={!paypalConfig}
                  />
                  <div className="ml-4 flex-1">
                    <div className="font-black uppercase italic tracking-tighter text-slate-800">PayPal {!paypalConfig && '(Nicht verfügbar)'}</div>
                    <div className="text-xs text-slate-500 font-medium">Bezahle sicher und schnell mit deinem PayPal Konto.</div>
                  </div>
                  <div className="w-12 h-8 bg-slate-100 rounded-md flex items-center justify-center font-black italic text-blue-800 text-[10px]">PP</div>
                </label>
                <label className="flex items-center p-6 border-2 border-slate-100 rounded-2xl cursor-pointer hover:border-slate-200 transition-all">
                  <input type="radio" name="payment" className="w-5 h-5 text-slate-600" checked={paymentMethod === 'Vorkasse'} onChange={() => setPaymentMethod('Vorkasse')} />
                  <div className="ml-4 flex-1">
                    <div className="font-black uppercase italic tracking-tighter text-slate-800">Vorkasse</div>
                    <div className="text-xs text-slate-500 font-medium">Überweise direkt auf unser Bankkonto. Deine Bestellung wird nach Zahlungseingang produziert.</div>
                  </div>
                </label>
              </div>

              <div className="flex justify-between pt-8">
                <button 
                  onClick={() => setStep(1)}
                  className="px-6 py-4 rounded-xl font-bold uppercase tracking-widest text-xs text-slate-500 hover:bg-slate-50 transition-all flex items-center group"
                >
                  <ArrowLeft size={16} className="mr-2 group-hover:-translate-x-1 transition-transform" />
                  <span>Zurück zur Adresse</span>
                </button>
                <button 
                  onClick={() => {
                    console.log('Moving to step 3');
                    setStep(3);
                  }}
                  className="px-10 py-4 rounded-xl font-black uppercase tracking-widest text-sm text-white shadow-lg hover:scale-105 transition-all flex items-center group"
                  style={{ backgroundColor: primaryColor }}
                >
                  <span>Bestellung prüfen</span>
                  <ArrowRight size={18} className="ml-2 group-hover:translate-x-1 transition-transform" />
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-8 space-y-8 animate-in fade-in duration-500">
              <div className="flex items-center space-x-3 mb-2">
                <ShoppingBag size={24} className="text-slate-400" />
                <h2 className="text-xl font-black uppercase italic tracking-tight">Bestellung abschließen</h2>
              </div>

              {error && (
                <div className="bg-red-50 text-red-700 p-4 rounded-xl border border-red-100 font-bold text-sm flex items-center">
                  <div className="w-2 h-2 rounded-full bg-red-500 mr-3 animate-pulse"></div>
                  {error}
                </div>
              )}

              <div className="bg-slate-50 p-6 rounded-2xl space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-black uppercase tracking-widest text-slate-400">Deine Artikel</h3>
                    <Link to={`${shopBaseUrl}/cart`} className="text-xs font-bold underline text-slate-500">Bearbeiten</Link>
                  </div>
                  <div className="space-y-3">
                    {cart.map(item => {
                      const variant = [
                        item.size ? `Größe: ${item.size}` : null,
                        item.color ? `Farbe: ${item.color}` : null
                      ].filter(Boolean).join(' · ');
                      return (
                        <div key={item.id} className="flex items-center gap-3 text-sm">
                          <div className="w-14 h-14 shrink-0 rounded-lg bg-white border border-slate-200 overflow-hidden flex items-center justify-center">
                            {item.image ? (
                              <img src={item.image} alt={item.name} className="w-full h-full object-cover" />
                            ) : (
                              <ShoppingBag size={20} className="text-slate-300" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-bold text-slate-700 truncate">{item.name}</div>
                            {variant && <div className="text-xs text-slate-500 truncate">{variant}</div>}
                            <div className="text-xs text-slate-400">Menge: {item.quantity}</div>
                          </div>
                          <span className="font-black text-slate-900 whitespace-nowrap">{(item.price * item.quantity).toFixed(2).replace('.', ',')} €</span>
                        </div>
                      );
                    })}
                  </div>
              </div>

              <label className="flex items-start gap-3 p-4 border border-slate-200 rounded-xl bg-white cursor-pointer select-none hover:border-slate-300 transition-colors">
                <input
                  type="checkbox"
                  checked={agbAccepted}
                  onChange={(e) => setAgbAccepted(e.target.checked)}
                  className="mt-0.5 w-5 h-5 shrink-0 cursor-pointer rounded border-slate-300"
                  style={{ accentColor: '#800020' }}
                />
                <span className="text-xs text-slate-600 leading-relaxed">
                  Ich habe die{' '}
                  <Link
                    to={`${shopBaseUrl}/page/agb`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="font-bold underline hover:opacity-80"
                    style={{ color: '#800020' }}
                  >
                    AGB
                  </Link>{' '}
                  und die{' '}
                  <Link
                    to={`${shopBaseUrl}/page/datenschutz`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="font-bold underline hover:opacity-80"
                    style={{ color: '#800020' }}
                  >
                    Datenschutzerklärung
                  </Link>{' '}
                  gelesen und akzeptiere sie. Mit dem Abschluss der Bestellung stimme ich der Verarbeitung meiner Daten zu.
                </span>
              </label>

              <div className="flex justify-between pt-8 items-center">
                <button 
                  onClick={() => setStep(2)}
                  className="px-6 py-4 rounded-xl font-bold uppercase tracking-widest text-xs text-slate-500 hover:bg-slate-50 transition-all flex items-center group"
                >
                  <ArrowLeft size={16} className="mr-2 group-hover:-translate-x-1 transition-transform" />
                  <span>Zurück zur Zahlung</span>
                </button>
                
                {paymentMethod === 'PayPal' && paypalConfig ? (
                    <div className="w-full max-w-[300px]">
                        <PayPalScriptProvider options={{ 
                            clientId: paypalConfig.clientId, 
                            currency: "EUR",
                            intent: "capture"
                        }}>
                            <PayPalButtons 
                                style={{ layout: "vertical", shape: "rect", label: "pay" }}
                                disabled={(!guestCheckoutEnabled && !currentCustomer) || !agbAccepted || !!stockBlocked}
                                createOrder={async (data, actions) => {
                                    try {
                                        const res = await fetch('/api/paypal/create-order', {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({
                                                amount: total.toFixed(2),
                                                currency: "EUR",
                                                shipping: shipping.toFixed(2),
                                                discount: voucherDiscount.toFixed(2),
                                                shopId: shop.id,
                                                items: cart.map(i => ({
                                                    name: i.name,
                                                    quantity: i.quantity,
                                                    unit_amount: i.price
                                                }))
                                            })
                                        });
                                        const json = await res.json();
                                        if (!json.success) throw new Error(json.error?.message || 'Unknown error');
                                        return json.orderId;
                                    } catch (err: any) {
                                        console.error(err);
                                        setError('Fehler bei PayPal: ' + err.message);
                                        throw err;
                                    }
                                }}
                                onApprove={async (data, actions) => {
                                    try {
                                        const res = await fetch('/api/paypal/capture-order', {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ orderId: data.orderID, shopId: shop.id })
                                        });
                                        const json = await res.json();
                                        if (json.success) {
                                            const placed = await handlePlaceOrder(data.orderID);
                                            // Zahlung erfolgreich, Bestellung aber nicht angelegt: nicht still scheitern.
                                            // Warenkorb bleibt erhalten, der Kunde wird klar informiert (inkl. Transaktions-ID).
                                            if (!placed) {
                                                const msg = `Die Zahlung wurde durchgeführt (PayPal-Transaktion ${data.orderID}), die Bestellung konnte jedoch nicht abgeschlossen werden. Bitte kontaktieren Sie den Shop unter Angabe dieser Transaktions-ID.`;
                                                setError(msg);
                                                alert(msg);
                                            }
                                        } else {
                                            setError('Zahlung fehlgeschlagen: ' + (json.error?.message || 'Unknown error'));
                                        }
                                    } catch (err: any) {
                                        console.error(err);
                                        setError('Zahlungsfehler: ' + err.message);
                                    }
                                }}
                                onError={(err: any) => {
                                    console.error('PayPal Error:', err);
                                    setError('PayPal Fehler: ' + (err.message || 'Ein Fehler ist aufgetreten'));
                                }}
                            />
                        </PayPalScriptProvider>
                    </div>
                ) : (
                    <button 
                    onClick={() => handlePlaceOrder()}
                    disabled={loading || (!guestCheckoutEnabled && !currentCustomer) || !agbAccepted || !!stockBlocked}
                    className="px-10 py-4 rounded-xl font-black uppercase tracking-widest text-sm text-white shadow-lg hover:scale-105 transition-all flex items-center group disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ backgroundColor: primaryColor }}
                    >
                    {loading ? (
                        <>
                        <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin mr-3"></div>
                        <span>Wird verarbeitet...</span>
                        </>
                    ) : (
                        <>
                        <CheckCircle size={18} className="mr-2" />
                        <span>Kostenpflichtig bestellen</span>
                        </>
                    )}
                    </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Order Summary Sidebar */}
        <div className="lg:col-span-1">
          <div className="bg-slate-900 text-white rounded-3xl p-8 sticky top-32 shadow-2xl">
            <h2 className="text-xl font-black uppercase italic tracking-tighter mb-8 border-b border-slate-800 pb-4">Zusammenfassung</h2>
            
            <div className="space-y-4 mb-8">
              <div className="flex justify-between text-slate-400 font-bold uppercase tracking-widest text-[10px]">
                <span>Warenwert</span>
                <span>{cartTotal.toFixed(2).replace('.', ',')} €*</span>
              </div>
              {voucherDiscount > 0 && (
                <div className="flex justify-between text-emerald-400 font-bold uppercase tracking-widest text-[10px]">
                  <span>Gutschein ({voucher?.code})</span>
                  <span>−{voucherDiscount.toFixed(2).replace('.', ',')} €*</span>
                </div>
              )}
              <div className="flex justify-between text-slate-400 font-bold uppercase tracking-widest text-[10px] pb-4 border-b border-slate-800">
                <span>{isPickupSelected ? 'Abholgebühr' : 'Versandkosten'}</span>
                <span>{!isPickupSelected && shipping === 0 ? 'kostenlos' : `${shipping.toFixed(2).replace('.', ',')} €*`}</span>
              </div>
              {!isPickupSelected && freeShippingRemaining !== null && (
                <p className="text-[10px] text-amber-400 font-bold -mt-2">
                  Noch {freeShippingRemaining.toFixed(2).replace('.', ',')} € bis zur versandkostenfreien Lieferung
                </p>
              )}
              <div className="flex justify-between items-baseline pt-2">
                <span className="font-black uppercase tracking-widest text-xs">Gesamtbetrag</span>
                <div className="text-right">
                  <div className="text-3xl font-black">{(total).toFixed(2).replace('.', ',')} €*</div>
                  <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest mt-1">*inkl. MwSt.</p>
                </div>
              </div>
            </div>

            {/* 🎟️ Gutscheincode */}
            {vouchersEnabled && (
              <div className="pb-6 mb-6 border-b border-slate-800">
                {voucher ? (
                  <div className="flex items-center justify-between bg-emerald-950/60 border border-emerald-800/60 rounded-xl px-4 py-3">
                    <div className="flex items-center text-emerald-400 text-sm font-bold">
                      <CheckCircle2 size={16} className="mr-2 flex-shrink-0" />
                      <span className="truncate">Gutschein {voucher.code} aktiv</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveVoucher}
                      className="text-emerald-400 hover:text-emerald-200 transition-colors flex-shrink-0"
                      aria-label="Gutschein entfernen"
                    >
                      <X size={16} />
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Ticket size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                        <input
                          type="text"
                          value={voucherInput}
                          onChange={(e) => { setVoucherInput(e.target.value); setVoucherError(''); }}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleApplyVoucher(); } }}
                          placeholder="Gutscheincode"
                          className="w-full pl-9 pr-3 py-3 rounded-xl bg-slate-800 border border-slate-700 text-sm font-medium uppercase tracking-wider text-white placeholder-slate-500 focus:outline-none focus:border-slate-500"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleApplyVoucher}
                        disabled={voucherChecking || !voucherInput.trim()}
                        className="px-4 rounded-xl text-xs font-black uppercase tracking-widest text-white disabled:opacity-50 transition-opacity flex items-center"
                        style={{ backgroundColor: primaryColor }}
                      >
                        {voucherChecking ? <Loader2 size={16} className="animate-spin" /> : 'Einlösen'}
                      </button>
                    </div>
                    {voucherError && (
                      <p className="mt-2 flex items-center text-xs font-bold text-red-400">
                        <AlertCircle size={14} className="mr-1 flex-shrink-0" />
                        {voucherError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-4 pt-4 border-t border-slate-800">
              <div className="flex items-center space-x-3 text-slate-400">
                {isPickupSelected ? <MapPin size={16} /> : <Truck size={16} />}
                <span className="text-[10px] font-bold uppercase tracking-widest">
                  {isPickupSelected ? 'Abholbereit in ca. 10-14 Werktagen' : 'Lieferzeit: 10-14 Werktage'}
                </span>
              </div>
              <div className="flex items-center space-x-3 text-slate-400">
                <ShieldCheck size={16} />
                <span className="text-[10px] font-bold uppercase tracking-widest">Sicherer Checkout</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  const pageContext = {
    ...(templateContext || {}),
    cart_count: cart.reduce((s: number, i: any) => s + i.quantity, 0),
  };

  if (customTemplateActive && template?.blocks?.['checkout']) {
    return (
      <ShopTemplate
        template={template}
        page="checkout"
        context={pageContext}
        widgets={{ content: standardBody }}
        fallback={standardBody}
      />
    );
  }

  return standardBody;
};

export default ShopCheckoutPage;
