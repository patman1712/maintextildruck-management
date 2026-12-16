
import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAppStore, Shop, Product, ShopCategory, ShopProductAssignment } from '../../../store';
import { ArrowLeft, ShoppingBag, Layers, Layout, Save, Plus, Trash2, ExternalLink, Image as ImageIcon, Search, CheckCircle, X, Edit2, Users, Mail, Phone, MapPin, Calendar, User, Building, Truck, Key, RefreshCw, Zap, FileText, Lock, Unlock, Eye, EyeOff, Heart, Copy, GripVertical, Send, CreditCard, Bell, ChevronUp, ChevronDown, Star, Upload, Download } from 'lucide-react';
import ProductEditorModal from './ProductEditorModal';
import LegalTextEditor from './LegalTextEditor';
import { SAMPLE_TEMPLATE } from '../template/templateEngine';

// Mindestbreite (px), ab der ein Raster-Logo für den PDF-Druck ausreichend scharf ist.
const MIN_PRINT_LOGO_WIDTH = 1000;

// Zeigt die tatsächliche Qualität eines hochgeladenen Logos an
// (Auflösung, Dateiformat, Dateigröße) und warnt, wenn sie für den PDF-Druck
// zu gering ist. Für SVG wird auf die Vektorskalierbarkeit hingewiesen.
const LogoQualityInfo: React.FC<{ url?: string }> = ({ url }) => {
  const [info, setInfo] = useState<{ width?: number; height?: number; size?: number } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setInfo(null);
    setFailed(false);
    if (!url) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setInfo((prev) => ({ ...(prev || {}), width: img.naturalWidth, height: img.naturalHeight }));
    };
    img.onerror = () => { if (!cancelled) setFailed(true); };
    img.src = url;
    fetch(url, { method: 'HEAD' })
      .then((r) => {
        const len = r.headers.get('content-length');
        if (!cancelled && len) setInfo((prev) => ({ ...(prev || {}), size: Number(len) }));
      })
      .catch(() => { /* Größe optional */ });
    return () => { cancelled = true; };
  }, [url]);

  if (!url || failed) return null;

  const format = ((url.split('?')[0].split('#')[0].split('.').pop()) || '').toUpperCase();
  const isSvg = format === 'SVG';
  const resolution = isSvg
    ? 'Vektor (skalierbar)'
    : (info?.width && info?.height ? `${info.width} × ${info.height} px` : '…');
  const sizeLabel = info?.size ? `${(info.size / 1024).toFixed(0)} KB` : '…';
  const lowRes = !isSvg && !!info?.width && info.width < MIN_PRINT_LOGO_WIDTH;

  return (
    <div className="mt-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
      <div className="grid grid-cols-3 gap-2 text-slate-600">
        <div>
          <span className="block text-slate-400">Auflösung</span>
          <span className="font-medium text-slate-800">{resolution}</span>
        </div>
        <div>
          <span className="block text-slate-400">Format</span>
          <span className="font-medium text-slate-800">{format || '–'}</span>
        </div>
        <div>
          <span className="block text-slate-400">Dateigröße</span>
          <span className="font-medium text-slate-800">{sizeLabel}</span>
        </div>
      </div>
      {lowRes && (
        <p className="mt-2 text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
          Warnung: Diese Auflösung ist für den PDF-Druck zu gering (empfohlen mind. {MIN_PRINT_LOGO_WIDTH} px Breite).
          Bitte ein höher aufgelöstes Logo oder eine SVG-Vektorgrafik hochladen.
        </p>
      )}
    </div>
  );
};

const ShopDashboard: React.FC = () => {
  const { shopId } = useParams<{ shopId: string }>();
  const navigate = useNavigate();
  const { shops, updateShop, products, currentUser, shopOperatorShops, logout } = useAppStore();
  const [shop, setShop] = useState<Shop | null>(null);
  const isShopOperator = currentUser?.role === 'shop_operator';
  const currentShopPerms = shopOperatorShops.find((s) => s.id === shopId)?.permissions;
  const canViewGeneral = !isShopOperator || currentShopPerms?.design?.view;
  const canViewDesign = !isShopOperator || currentShopPerms?.design?.view;
  const canViewCategories = !isShopOperator || currentShopPerms?.categories?.view;
  const canViewProducts = !isShopOperator || currentShopPerms?.products?.view;
  const canEditDesign = !isShopOperator || currentShopPerms?.design?.edit;
  const canEditCategories = !isShopOperator || currentShopPerms?.categories?.edit;
  const canEditProducts = !isShopOperator || currentShopPerms?.products?.edit;

  const allowedTabs: string[] = [];
  if (canViewGeneral) allowedTabs.push('general');
  if (canViewDesign) allowedTabs.push('design');
  if (canViewCategories) allowedTabs.push('categories');
  if (canViewProducts) allowedTabs.push('products');
  if (!isShopOperator) {
    allowedTabs.push('customers', 'orders', 'donations', 'shipping', 'legal');
  }

  const [activeTab, setActiveTab] = useState<string>(allowedTabs[0] || 'general');

  useEffect(() => {
    if (isShopOperator && !allowedTabs.includes(activeTab) && allowedTabs.length > 0) {
      setActiveTab(allowedTabs[0]);
    }
  }, [isShopOperator, activeTab, allowedTabs]);

  const [categories, setCategories] = useState<ShopCategory[]>([]);
  const [shopProducts, setShopProducts] = useState<(ShopProductAssignment & { product_name?: string, product_number?: string, category_name?: string })[]>([]);
  const [shopCustomers, setShopCustomers] = useState<any[]>([]);
  const [shopOrders, setShopOrders] = useState<any[]>([]);
  const [shopDonations, setShopDonations] = useState<any[]>([]);
  const [donationsLoading, setDonationsLoading] = useState(false);
  const [donationsShowPaid, setDonationsShowPaid] = useState(false);
  const [donationsSavingId, setDonationsSavingId] = useState<string | null>(null);
  const [shippingConfig, setShippingConfig] = useState<any>({
    dhl_user: '',
    dhl_signature: '',
    dhl_ekp: '',
    dhl_api_key: '',
    dhl_sandbox: false,
    dhl_participation: '01',
    sender_name: '',
    sender_street: '',
    sender_house_number: '',
    sender_zip: '',
    sender_city: '',
    sender_country: 'DEU',
    packaging_weight: 0,
    shipping_tiers: [],
    pickup_enabled: false,
    pickup_fee: 0,
    pickup_email_template: '',
    pickup_options: []
  });
  const [isSavingShipping, setIsSavingShipping] = useState(false);

  // Pickup Ready Modal
  const [showPickupReadyModal, setShowPickupReadyModal] = useState(false);
  const [pendingPickupOrder, setPendingPickupOrder] = useState<any | null>(null);
  const [pickupCode, setPickupCode] = useState('');
  const [pickupCompartment, setPickupCompartment] = useState('');
  const [isProcessingPickupReady, setIsProcessingPickupReady] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<any | null>(null);
  const [personalizationOptions, setPersonalizationOptions] = useState<any[]>([]);
  const [isCreatingLabel, setIsCreatingLabel] = useState(false);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  
  // Forms
  const [newCategory, setNewCategory] = useState({
    name: '', slug: '', parent_id: '', image_url: '', password: '', remove_password: false, is_hidden: false
  });
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [assignProductSearch, setAssignProductSearch] = useState('');
  const [showProductModal, setShowProductModal] = useState(false);
  
  const [showWeightModal, setShowWeightModal] = useState(false);
  const [manualWeight, setManualWeight] = useState(0);
  const [pendingLabelOrder, setPendingLabelOrder] = useState<any | null>(null);
  const [recipientName, setRecipientName] = useState('');
  const [recipientStreet, setRecipientStreet] = useState('');
  const [recipientZip, setRecipientZip] = useState('');
  const [recipientCity, setRecipientCity] = useState('');
  
  // Editor Modal
  const [editorAssignment, setEditorAssignment] = useState<any | null>(null);
  const [isCreateMode, setIsCreateMode] = useState(false); // Track create mode

  // Import Modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [sourceShopId, setSourceShopId] = useState('');
  const [sourceShopProducts, setSourceShopProducts] = useState<any[]>([]);
  const [isImporting, setIsImporting] = useState<string | null>(null); // ID of product being imported
  const [isDuplicating, setIsDuplicating] = useState<string | null>(null);
  const [draggingCategory, setDraggingCategory] = useState<{ id: string; parentId: string | null } | null>(null);
  const [draggingProduct, setDraggingProduct] = useState<string | null>(null);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelSelections, setCancelSelections] = useState<Record<string, number>>({});
  const [isCancellingOrder, setIsCancellingOrder] = useState(false);
  
  const [showCorrectionModal, setShowCorrectionModal] = useState(false);
  const [correctionName, setCorrectionName] = useState('');
  const [correctionStreet, setCorrectionStreet] = useState('');
  const [correctionZip, setCorrectionZip] = useState('');
  const [correctionCity, setCorrectionCity] = useState('');
  const [correctionNote, setCorrectionNote] = useState('');
  const [isSavingCorrection, setIsSavingCorrection] = useState(false);
  const [correctionItems, setCorrectionItems] = useState<Array<{_id: string; item_name: string; quantity: number; price: number; color?: string|null; size?: string|null; item_number?: string|null; notes?: string|null;}>>([]);
  const [correctionItemsEnabled, setCorrectionItemsEnabled] = useState(false);
  const isAdmin = currentUser?.role === 'admin';
  
  const categoryFormRef = useRef<HTMLDivElement>(null);

  // ---- Custom Design-Template (nur Admin) ----
  const [templateHtml, setTemplateHtml] = useState('');
  const [templateEnabled, setTemplateEnabled] = useState(false);
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateMsg, setTemplateMsg] = useState<string | null>(null);
  const [templateFiles, setTemplateFiles] = useState<Array<{ path: string; size: number; url: string }>>([]);
  const [zipUploading, setZipUploading] = useState(false);
  const [emailHtml, setEmailHtml] = useState('');
  const [emailPartials, setEmailPartials] = useState<Record<string, string>>({});
  const [invoiceDesign, setInvoiceDesign] = useState('');
  const [testEmailTo, setTestEmailTo] = useState('');
  const [testEmailType, setTestEmailType] = useState('order_confirmation');
  const [testEmailSending, setTestEmailSending] = useState(false);
  const [testEmailMsg, setTestEmailMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ---- Shop-eigener PayPal-Account (nur Admin) ----
  const [isTestingShopPaypal, setIsTestingShopPaypal] = useState(false);
  const [shopPaypalMsg, setShopPaypalMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Auswählbare Mailarten für die Testmail (spiegelt die Mailtypen des Backends)
  const TEST_MAIL_TYPES: Array<{ value: string; label: string }> = [
    { value: 'order_confirmation', label: 'Bestellbestätigung' },
    { value: 'production_started', label: 'Produktionsstart / Versand- & Abholvorbereitung' },
    { value: 'shipment', label: 'Versandbestätigung' },
    { value: 'pickup_confirmation', label: 'Abholbestätigung (Bestellung eingegangen)' },
    { value: 'pickup_ready', label: 'Abholbereit' },
    { value: 'payment_reminder', label: 'Zahlungserinnerung' },
    { value: 'payment_confirmation', label: 'Zahlungsbestätigung' },
    { value: 'order_completed', label: 'Bestellabschluss' },
    { value: 'order_cancelled', label: 'Stornierungsbestätigung' },
    { value: 'order_refunded', label: 'Rückerstattungsbestätigung' },
    { value: 'shop_notification', label: 'Benachrichtigung an den Shop (intern)' },
    { value: 'contact', label: 'Kontaktanfrage' }
  ];

  const sendTestEmail = async () => {
    if (!shopId || !testEmailTo.includes('@')) {
      setTestEmailMsg({ type: 'err', text: 'Bitte eine gültige E-Mail-Adresse angeben.' });
      return;
    }
    setTestEmailSending(true);
    setTestEmailMsg(null);
    try {
      const res = await fetch(`/api/shop-management/${shopId}/template/test-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testEmailTo, mailType: testEmailType })
      });
      const data = await res.json();
      if (data.success) {
        setTestEmailMsg({ type: 'ok', text: `Test-Mail an ${data.data?.recipient || testEmailTo} gesendet ✓` });
      } else {
        setTestEmailMsg({ type: 'err', text: data.error || 'Versand fehlgeschlagen.' });
      }
    } catch {
      setTestEmailMsg({ type: 'err', text: 'Netzwerkfehler beim Versand.' });
    } finally {
      setTestEmailSending(false);
    }
  };

  const loadTemplateFiles = () => {
    if (!shopId) return;
    fetch(`/api/shop-management/${shopId}/template/files`)
      .then(r => r.json())
      .then(d => { if (d.success) setTemplateFiles(d.data.files || []); })
      .catch(console.error);
  };

  useEffect(() => {
    if (activeTab !== 'design' || !isAdmin || !shopId) return;
    fetch(`/api/shop-management/${shopId}/template`)
      .then(r => r.json())
      .then(d => {
        if (d.success) {
          setTemplateEnabled(!!d.data.enabled);
          setTemplateHtml(d.data.html || '');
          setEmailHtml(d.data.emailHtml || '');
          setEmailPartials(d.data.emailPartials || {});
          setInvoiceDesign(d.data.invoiceDesign || '');
        }
      })
      .catch(console.error);
    loadTemplateFiles();
  }, [activeTab, isAdmin, shopId]);

  const saveTemplate = async () => {
    if (!shopId) return;
    setTemplateSaving(true);
    setTemplateMsg(null);
    try {
      const res = await fetch(`/api/shop-management/${shopId}/template`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: templateEnabled, html: templateHtml, emailHtml, invoiceDesign })
      });
      const data = await res.json();
      if (data.success) {
        setTemplateMsg('Gespeichert ✓');
        setShop(prev => prev ? ({ ...prev, custom_template_enabled: templateEnabled ? 1 : 0, custom_template_html: templateHtml } as any) : prev);
      } else {
        setTemplateMsg(data.error || 'Fehler beim Speichern');
      }
    } catch (e) {
      setTemplateMsg('Fehler beim Speichern');
    } finally {
      setTemplateSaving(false);
      setTimeout(() => setTemplateMsg(null), 4000);
    }
  };

  const uploadTemplateZip = async (file: File) => {
    if (!shopId) return;
    setZipUploading(true);
    setTemplateMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/shop-management/${shopId}/template/zip`, { method: 'POST', body: form });
      const data = await res.json();
      if (data.success) {
        setTemplateHtml(data.data.html || '');
        loadTemplateFiles();
        // E-Mail-Vorlage und Rechnungs-Design aus dem Paket neu laden (falls enthalten)
        fetch(`/api/shop-management/${shopId}/template`)
          .then(r => r.json())
          .then(d => {
            if (d.success) {
              setEmailHtml(d.data.emailHtml || '');
              setEmailPartials(d.data.emailPartials || {});
              setInvoiceDesign(d.data.invoiceDesign || '');
            }
          })
          .catch(console.error);
        const skipped = data.data.skipped?.length || 0;
        const extras: string[] = [];
        if (data.data.hasEmailTemplate) extras.push('E-Mail-Vorlage');
        const partialKeys: string[] = data.data.emailPartialKeys || [];
        if (partialKeys.length) extras.push(`${partialKeys.length} Mail-Baustein(e)`);
        if (data.data.hasInvoiceDesign) extras.push('Rechnungs-Design');
        if (data.data.hasFeatures) extras.push('Feature-Konfiguration');
        const warnings: string[] = data.data.warnings || [];
        setTemplateMsg(
          `Paket hochgeladen ✓ (${data.data.files?.length || 0} Dateien${skipped ? `, ${skipped} übersprungen` : ''}${extras.length ? ` · ${extras.join(' + ')} übernommen` : ''})` +
          (warnings.length ? ` — Hinweis: ${warnings.join(' ')}` : '')
        );
      } else {
        setTemplateMsg(data.error || 'Upload fehlgeschlagen');
      }
    } catch (e) {
      setTemplateMsg('Upload fehlgeschlagen');
    } finally {
      setZipUploading(false);
      setTimeout(() => setTemplateMsg(null), 6000);
    }
  };

  const deleteTemplatePackage = async () => {
    if (!shopId) return;
    if (!confirm('Hochgeladenes Paket (CSS, Bilder, Fonts) wirklich löschen?')) return;
    try {
      const res = await fetch(`/api/shop-management/${shopId}/template/zip`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setTemplateFiles([]);
        setEmailHtml('');
        setEmailPartials({});
        setInvoiceDesign('');
        setTemplateMsg('Paket gelöscht ✓');
      } else {
        setTemplateMsg(data.error || 'Löschen fehlgeschlagen');
      }
    } catch (e) {
      setTemplateMsg('Löschen fehlgeschlagen');
    } finally {
      setTimeout(() => setTemplateMsg(null), 4000);
    }
  };

  useEffect(() => {
    if (shopId) {
      const foundShop = shops.find(s => s.id === shopId);
      if (foundShop) setShop(foundShop);
      fetchCategories();
      fetchShopProducts();
      fetchShopCustomers();
      fetchShopOrders();
      fetchPersonalizationOptions();
      fetchShippingConfig();
    }
  }, [shopId, shops]);

  const fetchShopDonations = async () => {
    if (!shopId) return;
    setDonationsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('shopId', shopId);
      const res = await fetch(`/api/donations?${params.toString()}`);
      const data = await res.json();
      if (data.success) setShopDonations(data.data);
    } catch (e) { console.error(e); }
    finally { setDonationsLoading(false); }
  };

  useEffect(() => {
    if (activeTab === 'donations' && shop?.donations_enabled) {
      fetchShopDonations();
    }
  }, [activeTab, shopId, shop?.donations_enabled]);

  const toggleDonationPaid = async (row: any) => {
    if (!row?.id) return;
    setDonationsSavingId(row.id);
    try {
      const paid = !(row.paid === 1);
      const res = await fetch(`/api/donations/${row.id}/paid`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paid, paidBy: currentUser?.name || null })
      });
      const data = await res.json();
      if (data.success) {
        setShopDonations(prev => prev.map(r => r.id === row.id ? { ...r, ...data.data } : r));
      }
    } catch (e) { console.error(e); }
    finally { setDonationsSavingId(null); }
  };

  useEffect(() => {
    if (sourceShopId) {
        fetchSourceShopProducts(sourceShopId);
    } else {
        setSourceShopProducts([]);
    }
  }, [sourceShopId]);

  const fetchSourceShopProducts = async (id: string) => {
    try {
      const res = await fetch(`/api/shop-management/${id}/products`);
      const data = await res.json();
      if (data.success) {
          setSourceShopProducts(data.data);
      }
    } catch (e) { console.error(e); }
  };

  const handleImportProduct = async (sourceAssignment: any) => {
      if (!shop) return;
      setIsImporting(sourceAssignment.id);
      try {
          const res = await fetch(`/api/shop-management/${shop.id}/products/import`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                  source_assignment_id: sourceAssignment.id
              })
          });
          const data = await res.json();
          if (data.success) {
              // Refresh current shop products
              fetchShopProducts();
              // Optional: Show success feedback
          } else {
              alert('Fehler beim Importieren: ' + data.error);
          }
      } catch (e) {
          console.error(e);
          alert('Ein Fehler ist aufgetreten.');
      } finally {
          setIsImporting(null);
      }
  };

  const handleDuplicateProduct = async (sourceAssignment: any) => {
      if (!shop) return;
      setIsDuplicating(sourceAssignment.id);
      try {
          const res = await fetch(`/api/shop-management/${shop.id}/products/import`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                  source_assignment_id: sourceAssignment.id,
                  skip_files: true
              })
          });
          const data = await res.json();
          if (data.success) {
              fetchShopProducts();
          } else {
              alert('Fehler beim Duplizieren: ' + data.error);
          }
      } catch (e) {
          console.error(e);
          alert('Ein Fehler ist aufgetreten.');
      } finally {
          setIsDuplicating(null);
      }
  };


  const fetchShippingConfig = async () => {
    try {
      const res = await fetch(`/api/shop-management/${shopId}/shipping-config`);
      const data = await res.json();
      if (data.success && data.data) {
        setShippingConfig({
            ...shippingConfig,
            ...data.data
        });
      }
    } catch (e) { console.error(e); }
  };

  const handleSaveShippingConfig = async () => {
    if (!shop) return;
    try {
      const res = await fetch(`/api/shop-management/${shopId}/shipping-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(shippingConfig)
      });
      const data = await res.json();
      if (data.success) {
        alert('Versandkonfiguration gespeichert!');
      } else {
        alert('Fehler beim Speichern: ' + data.error);
      }
    } catch (e) { console.error(e); }
  };

  // 🚚 Eigene Versandkosten + "versandkostenfrei ab X €" speichern.
  // Die Freigabe/der Freibetrag liegen am Shop, die Staffelpreise in der Versandkonfiguration.
  const handleSaveShippingSettings = async () => {
    if (!shop) return;
    setIsSavingShipping(true);
    try {
      const shopRes = await fetch(`/api/shops/${shop.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(shop)
      });
      const shopData = await shopRes.json();
      if (!shopData.success) throw new Error(shopData.error || 'Einstellungen konnten nicht gespeichert werden');

      const configRes = await fetch(`/api/shop-management/${shop.id}/shipping-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(shippingConfig)
      });
      const configData = await configRes.json();
      if (!configData.success) throw new Error(configData.error || 'Staffelpreise konnten nicht gespeichert werden');

      await updateShop(shop.id, shopData.data);
      setShop(shopData.data);
      alert('Versandkosten gespeichert!');
    } catch (e: any) {
      console.error(e);
      alert('Fehler: ' + e.message);
    } finally {
      setIsSavingShipping(false);
    }
  };

  const handleTestDHLConnection = async () => {
    setIsTestingConnection(true);
    try {
        const res = await fetch('/api/shop-management/shipping/test-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(shippingConfig)
        });
        const data = await res.json();
        if (data.success) {
            alert(data.message);
        } else {
            alert('Fehler: ' + data.error);
        }
    } catch (e: any) {
        alert('Verbindung fehlgeschlagen: ' + e.message);
    } finally {
        setIsTestingConnection(false);
    }
  };

  const handleOpenPickupReadyModal = (order: any) => {
    setPendingPickupOrder(order);
    setPickupCode(order?.pickup_code || '');
    setPickupCompartment(order?.pickup_compartment || '');
    setShowPickupReadyModal(true);
  };

  const handleMarkPickupReady = async () => {
    if (!pendingPickupOrder) return;
    setIsProcessingPickupReady(true);
    try {
      const res = await fetch(`/api/shop-management/${shopId}/shipping/pickup-ready`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: pendingPickupOrder.id,
          pickup_code: pickupCode || undefined,
          pickup_compartment: pickupCompartment || undefined,
          auto_generate: !pickupCode && !pickupCompartment
        })
      });
      const data = await res.json().catch(() => ({}));
      if (data && data.success) {
        // Robust: Versuche zuerst data.data.pickup_code, Fallback auf data.pickup_code
        const finalCode = (data.data && data.data.pickup_code) || data.pickup_code || pickupCode || 'Auto';
        const finalCompartment = (data.data && data.data.pickup_compartment) || data.pickup_compartment || pickupCompartment || 'Auto';
        const wasEmailSent = (data.email_sent === true) ? '\n\n✅ E-Mail wurde an den Kunden gesendet!' : '\n\n⚠️ E-Mail konnte nicht automatisch gesendet werden (bitte manuell informieren).';

        alert(`✅ Abholung bereit!${wasEmailSent}\n\nAbholcode: ${finalCode}\nFachnummer: ${finalCompartment}`);
        setShowPickupReadyModal(false);
        fetchShopOrders();
      } else {
        alert('❌ Fehler: ' + (data?.error || 'Unbekannter Server-Fehler. Bitte Konsole prüfen!'));
      }
    } catch (e: any) {
      alert('❌ Netzwerk-Fehler: ' + (e?.message || String(e)));
    } finally {
      setIsProcessingPickupReady(false);
    }
  };

  const fetchPersonalizationOptions = async () => {
    try {
      const res = await fetch('/api/personalization');
      const data = await res.json();
      if (data.success) setPersonalizationOptions(data.data);
    } catch (e) { console.error(e); }
  };

  const fetchShopOrders = async () => {
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders`);
      const data = await res.json();
      if (data.success) setShopOrders(data.data);
    } catch (e) { console.error(e); }
  };

  const fetchShopCustomers = async () => {
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/list`);
      const data = await res.json();
      if (data.success) setShopCustomers(data.data);
    } catch (e) { console.error(e); }
  };

  const fetchCategories = async () => {
    try {
      const res = await fetch(`/api/shop-management/${shopId}/categories`);
      const data = await res.json();
      if (data.success) setCategories(Array.isArray(data.data) ? data.data : []);
    } catch (e) { console.error(e); }
  };

  const fetchShopProducts = async () => {
    try {
      const res = await fetch(`/api/shop-management/${shopId}/products`);
      const data = await res.json();
      if (data.success) setShopProducts(data.data);
    } catch (e) { console.error(e); }
  };

  const handleSaveGeneral = async () => {
    if (!shop) return;
    try {
      const res = await fetch(`/api/shops/${shop.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(shop)
      });
      const data = await res.json();
      if (data.success) {
        // Force update the shop in the store AND local state to match backend
        await updateShop(shop.id, data.data);
        setShop(data.data); // CRITICAL: Update local state with response from server
        alert('Gespeichert!');
      } else {
        alert('Fehler beim Speichern: ' + data.error);
      }
    } catch (e: any) {
        console.error(e);
        alert('Fehler: ' + e.message);
    }
  };

  // Aktualisiert einzelne Felder der shop-eigenen PayPal-Konfiguration.
  const updateShopPaypal = (patch: Record<string, any>) => {
    setShop((prev) => prev ? ({ ...(prev as any), paypal_config: { ...((prev as any).paypal_config || {}), ...patch } } as any) : prev);
  };

  // Aktualisiert einzelne Felder der shop-eigenen Rechnungs-Firmendaten.
  const updateInvoiceCompany = (patch: Record<string, any>) => {
    setShop((prev) => prev ? ({ ...(prev as any), invoice_company: { ...((prev as any).invoice_company || {}), ...patch } } as any) : prev);
  };

  // Testet die shop-eigenen PayPal-Zugangsdaten (Secret wird bei Bedarf serverseitig nachgeladen).
  const handleTestShopPaypal = async () => {
    if (!shop) return;
    const cfg = (shop as any).paypal_config || {};
    setIsTestingShopPaypal(true);
    setShopPaypalMsg(null);
    try {
      const res = await fetch('/api/paypal/test-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: cfg.client_id,
          clientSecret: cfg.client_secret,
          mode: cfg.mode || 'sandbox',
          shopId: shop.id
        })
      });
      const data = await res.json();
      if (data.success) {
        setShopPaypalMsg({ type: 'ok', text: data.message || 'Verbindung erfolgreich!' });
      } else {
        setShopPaypalMsg({ type: 'err', text: data.error || 'Verbindung fehlgeschlagen.' });
      }
    } catch (e: any) {
      setShopPaypalMsg({ type: 'err', text: 'Netzwerkfehler: ' + e.message });
    } finally {
      setIsTestingShopPaypal(false);
    }
  };

  const handleSaveCategory = async () => {
    if (!newCategory.name || !shop) return;
    try {
      if (editingCategoryId) {
          // Update
          const res = await fetch(`/api/shop-management/${shop.id}/categories/${editingCategoryId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: newCategory.name,
                slug: newCategory.slug || newCategory.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                parent_id: newCategory.parent_id || null,
                image_url: newCategory.image_url || null,
                password: newCategory.password || undefined,
                remove_password: newCategory.remove_password,
                is_hidden: newCategory.is_hidden
            })
          });
          const data = await res.json();
          if (data.success) {
              setCategories(categories.map(c => c.id === editingCategoryId ? data.data : c));
              setNewCategory({ name: '', slug: '', parent_id: '', image_url: '', password: '', remove_password: false, is_hidden: false });
              setEditingCategoryId(null);
          }
      } else {
          // Create
          const res = await fetch(`/api/shop-management/${shop.id}/categories`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: newCategory.name,
                slug: newCategory.slug || newCategory.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                parent_id: newCategory.parent_id || null,
                image_url: newCategory.image_url || null,
                password: newCategory.password || undefined,
                is_hidden: newCategory.is_hidden
            })
          });
          const data = await res.json();
          if (data.success) {
              setCategories([...categories, data.data]);
              setNewCategory({ name: '', slug: '', parent_id: '', image_url: '', password: '', remove_password: false, is_hidden: false });
          }
      }
    } catch (e) { console.error(e); }
  };

  const handleDeleteCategory = async (id: string) => {
    if (!confirm('Kategorie wirklich löschen?')) return;
    try {
      await fetch(`/api/shop-management/${shopId}/categories/${id}`, { method: 'DELETE' });
      setCategories(categories.filter(c => c.id !== id));
    } catch (e) { console.error(e); }
  };

  // Baut die öffentliche URL einer Kategorie – bevorzugt die eigene Domain,
  // sonst die Standard-Adresse /shop/<slug>.
  const buildCategoryShareUrl = (slug: string): string => {
    const customDomain = (shop as any)?.custom_domain as string | undefined;
    const base = customDomain
      ? (customDomain.startsWith('http') ? customDomain : `https://${customDomain}`)
      : `${window.location.origin}/shop/${shop?.domain_slug || shopId || ''}`;
    return `${base.replace(/\/$/, '')}/category/${slug}`;
  };

  // Kopiert den Direktlink der Kategorie in die Zwischenablage, damit er z. B.
  // für ausgeblendete Kategorien gezielt weitergegeben werden kann.
  const handleCopyCategoryLink = async (slug: string) => {
    const url = buildCategoryShareUrl(slug);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Kategorie-Link kopieren:', url);
    }
  };

  const reorderCategoryGroup = async (parentId: string | null, orderedIds: string[]) => {
    if (!shopId) return;
    setCategories(prev => prev.map(c => {
      if ((parentId ? c.parent_id === parentId : !c.parent_id) && orderedIds.includes(c.id)) {
        const idx = orderedIds.indexOf(c.id);
        return { ...c, sort_order: (idx + 1) * 10 };
      }
      return c;
    }));
    try {
      const res = await fetch(`/api/shop-management/${shopId}/categories/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_id: parentId, ordered_ids: orderedIds })
      });
      const data = await res.json();
      if (data.success) setCategories(Array.isArray(data.data) ? data.data : []);
      else throw new Error(data.error || 'Reorder fehlgeschlagen');
    } catch (e) {
      fetchCategories();
    }
  };

  const handleCategoryDragStart = (cat: ShopCategory) => (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    setDraggingCategory({ id: cat.id, parentId: cat.parent_id || null });
  };

  const handleCategoryDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleCategoryDrop = (target: ShopCategory) => async (e: React.DragEvent) => {
    e.preventDefault();
    if (!draggingCategory) return;
    const sourceId = draggingCategory.id;
    const sourceParent = draggingCategory.parentId;
    const targetParent = target.parent_id || null;
    if (sourceParent !== targetParent) {
      setDraggingCategory(null);
      return;
    }

    const group = categories
      .filter(c => (sourceParent ? c.parent_id === sourceParent : !c.parent_id))
      .slice()
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

    const fromIdx = group.findIndex(c => c.id === sourceId);
    const toIdx = group.findIndex(c => c.id === target.id);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) {
      setDraggingCategory(null);
      return;
    }

    const next = [...group];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    await reorderCategoryGroup(sourceParent, next.map(c => c.id));
    setDraggingCategory(null);
  };

  const handleCategoryDragEnd = () => {
    setDraggingCategory(null);
  };

  const reorderProducts = async (orderedIds: string[]) => {
    if (!shopId) return;
    setShopProducts(prev => prev.map(p => {
      const idx = orderedIds.indexOf(p.id);
      if (idx !== -1) return { ...p, sort_order: (idx + 1) * 10 };
      return p;
    }).sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)));
    try {
      const res = await fetch(`/api/shop-management/${shopId}/products/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ordered_ids: orderedIds })
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Reorder fehlgeschlagen');
    } catch (e) {
      fetchShopProducts();
    }
  };

  const handleProductDragStart = (id: string) => (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    setDraggingProduct(id);
  };

  const handleProductDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleProductDrop = (targetId: string) => async (e: React.DragEvent) => {
    e.preventDefault();
    if (!draggingProduct || draggingProduct === targetId) return;
    const ordered = shopProducts
      .slice()
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    const fromIdx = ordered.findIndex(p => p.id === draggingProduct);
    const toIdx = ordered.findIndex(p => p.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...ordered];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    await reorderProducts(next.map(p => p.id));
    setDraggingProduct(null);
  };

  const handleProductDragEnd = () => {
    setDraggingProduct(null);
  };

  const toggleFeatured = async (id: string, current: boolean) => {
    await handleUpdateProduct(id, { is_featured: !current });
  };

  const handleAssignProduct = async (product: Product) => {
    if (!shop) return;
    try {
      // Default: Nimm die erste verfügbare Top-Level-Kategorie, falls vorhanden, sonst null
      const defaultCategoryId = categories && categories.find(c => !c.parent_id)?.id || categories?.[0]?.id || null;
      
      const res = await fetch(`/api/shop-management/${shop.id}/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            product_id: product.id,
            category_id: defaultCategoryId,
            category_ids: defaultCategoryId ? [defaultCategoryId] : [],
            price: 0, 
            is_featured: false
        })
      });
      const data = await res.json();
      if (data.success) {
          fetchShopProducts();
          // Don't close modal to allow multiple adds
      } else {
          alert(data.error);
      }
    } catch (e) { console.error(e); }
  };

  const handleRemoveProduct = async (id: string) => {
    try {
      await fetch(`/api/shop-management/${shopId}/products/${id}`, { method: 'DELETE' });
      setShopProducts(shopProducts.filter(p => p.id !== id));
    } catch (e) { console.error(e); }
  };

  const handleCreateProduct = (newAssignment: any) => {
    // Add new assignment to list immediately
    setShopProducts(prev => [newAssignment, ...prev]);
    // Also we might want to switch to edit mode for this new product immediately?
    // For now, let's just close the create modal (which ProductEditorModal does)
    // and optionally open it in edit mode.
    // ProductEditorModal calls onClose internally.
    
    // Open in edit mode to allow image upload immediately
    setIsCreateMode(false);
    setEditorAssignment(newAssignment);
  };

  const handleUpdateProduct = async (id: string, updates: any) => {
    try {
      // Find current state to merge
      const currentProduct = shopProducts.find(p => p.id === id);
      if (!currentProduct) return;
      
      const payload = { ...currentProduct, ...updates };

      const res = await fetch(`/api/shop-management/${shop.id}/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            category_id: payload.category_id,
            category_ids: updates.category_ids !== undefined ? updates.category_ids : payload.category_ids,
            price: payload.price,
            is_featured: payload.is_featured,
            personalization_enabled: payload.personalization_enabled,
            sort_order: payload.sort_order,
            is_active: payload.is_active, // Include is_active in payload
            supplier_id: payload.supplier_id, // Include supplier_id
            // Also update product details if provided in updates
            manufacturer_info: updates.manufacturer_info !== undefined ? updates.manufacturer_info : payload.manufacturer_info,
            description: updates.description !== undefined ? updates.description : payload.description,
            size: updates.size !== undefined ? updates.size : payload.size,
            weight: updates.weight !== undefined ? updates.weight : payload.weight,
            color: updates.color !== undefined ? updates.color : payload.color,
            variants: updates.variants !== undefined ? updates.variants : payload.variants,
            personalization_options: updates.personalization_options !== undefined ? updates.personalization_options : payload.personalization_options,
            donation_amount: updates.donation_amount !== undefined ? updates.donation_amount : (payload as any).donation_amount,
            stock_enabled: updates.stock_enabled !== undefined ? updates.stock_enabled : (payload as any).stock_enabled,
            stock_quantity: updates.stock_quantity !== undefined ? updates.stock_quantity : (payload as any).stock_quantity
        })
      });
      setShopProducts(shopProducts.map(p => p.id === id ? { ...p, ...updates } : p));
    } catch (e) { console.error(e); }
  };

  const handleUpdateOrderStatus = async (orderId: string, newStatus: string) => {
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${orderId}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      });
      const data = await res.json();
      if (data.success) {
        setShopOrders(shopOrders.map(o => o.id === orderId ? { ...o, status: newStatus } : o));
        if (selectedOrder && selectedOrder.id === orderId) {
            setSelectedOrder({ ...selectedOrder, status: newStatus });
        }
      } else {
        alert(data.error || 'Fehler beim Aktualisieren des Status.');
      }
    } catch (e) { console.error(e); }
  };

  const handleUpdateOrderPaymentStatus = async (orderId: string, newStatus: string) => {
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${orderId}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_status: newStatus })
      });
      const data = await res.json();
      if (data.success) {
        setShopOrders(shopOrders.map(o => o.id === orderId ? { ...o, payment_status: newStatus } : o));
        if (selectedOrder && selectedOrder.id === orderId) {
            setSelectedOrder({ ...selectedOrder, payment_status: newStatus });
        }
      } else {
        alert(data.error || 'Fehler beim Aktualisieren des Zahlstatus.');
      }
    } catch (e) { console.error(e); }
  };

  const handleDeleteOrder = async (orderId: string) => {
    if (!confirm('Bestellung wirklich löschen? Diese Aktion entfernt die Bestellung auch aus der Kundenansicht und kann nicht rückgängig gemacht werden.')) return;
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${orderId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.success) {
        setShopOrders(shopOrders.filter(o => o.id !== orderId));
        if (selectedOrder && selectedOrder.id === orderId) {
            setSelectedOrder(null);
        }
      } else {
        alert(data.error || 'Fehler beim Löschen der Bestellung.');
      }
    } catch (e) { console.error(e); }
  };

  const openCancelModal = () => {
    if (!selectedOrder?.items?.length) return;
    const initial: Record<string, number> = {};
    selectedOrder.items.forEach((item: any) => {
      const available = Math.max(0, Number(item.quantity || 0) - Number(item.cancelled_quantity || 0));
      if (available > 0) initial[item.id] = 0;
    });
    setCancelSelections(initial);
    setShowCancelModal(true);
  };

  const setCancelQuantity = (itemId: string, quantity: number) => {
    const item = selectedOrder?.items?.find((row: any) => row.id === itemId);
    if (!item) return;
    const available = Math.max(0, Number(item.quantity || 0) - Number(item.cancelled_quantity || 0));
    const next = Math.max(0, Math.min(available, Math.floor(Number(quantity) || 0)));
    setCancelSelections(prev => ({ ...prev, [itemId]: next }));
  };

  const handleCreateCancellation = async () => {
    if (!selectedOrder?.id) return;
    const items = Object.entries(cancelSelections)
      .filter(([, quantity]) => Number(quantity) > 0)
      .map(([itemId, quantity]) => ({ itemId, quantity }));

    if (items.length === 0) {
      alert('Bitte mindestens einen Artikel zum Stornieren auswählen.');
      return;
    }

    setIsCancellingOrder(true);
    try {
      const cancelledBy = currentUser?.name || currentUser?.username || 'Unbekannt';
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, cancelledBy })
      });
      const data = await res.json();
      if (!data.success) {
        alert(data.error || 'Storno fehlgeschlagen.');
        return;
      }

      await fetchShopOrders();
      const detailsRes = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}`);
      const detailsData = await detailsRes.json();
      if (detailsData.success) setSelectedOrder(detailsData.data);
      setShowCancelModal(false);
      setCancelSelections({});

      if (data.data?.downloadUrl) {
        window.open(data.data.downloadUrl, '_blank');
      }
    } catch (e) {
      console.error(e);
      alert('Storno fehlgeschlagen.');
    } finally {
      setIsCancellingOrder(false);
    }
  };

  const isVorkasseUnpaid = (order: any) => {
    if (!order) return false;
    const pm = String(order.payment_method || order.paymentMethod || '').toLowerCase().trim();
    const isVorkasse = pm === 'vorkasse' || pm === 'advance' || pm === 'bank_transfer' || pm === 'überweisung' || pm === 'uberweisung' || pm.includes('vorkass') || pm.includes('uberweis') || pm.includes('bank');
    if (!isVorkasse) return false;
    const ps = String(order.payment_status || 'pending').toLowerCase().trim();
    const isPaid = ps === 'paid' || ps === 'completed';
    return !isPaid;
  };

  const handleSendPaymentReminder = async (orderId: string, orderEmail?: string) => {
    if (!orderId || !shopId) return;
    const note = window.prompt(
      `Zahlungserinnerung senden an ${orderEmail || 'Kunde'}?\n\n(Optional) Individueller Hinweis (wird zusätzlich im blauen Kasten in der E-Mail angezeigt):`,
      ''
    );
    if (note === null) return;
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${orderId}/send-payment-reminder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note.trim() || undefined })
      });
      const data = await res.json();
      if (!data.success) {
        alert(data.error || 'Zahlungserinnerung konnte nicht versandt werden.');
        return;
      }
      await fetchShopOrders();
      if (selectedOrder?.id === orderId) {
        const detailsRes = await fetch(`/api/shop-customers/${shopId}/admin/orders/${orderId}`);
        const detailsData = await detailsRes.json();
        if (detailsData.success) setSelectedOrder(detailsData.data);
      }
      alert(`✅ ${data.message || 'Zahlungserinnerung erfolgreich versandt.'}`);
    } catch (e: any) {
      console.error(e);
      alert('Zahlungserinnerung konnte nicht versandt werden.');
    }
  };

  const openCorrectionModal = () => {
    const addr = selectedOrder?.customer_address || '';
    let street = '';
    let zip = '';
    let city = '';
    const parts = addr.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      street = parts[0];
      const last = parts[parts.length - 1];
      const zipMatch = last.match(/^(\d{4,5})\s+(.+)$/);
      if (zipMatch) {
        zip = zipMatch[1];
        city = zipMatch[2];
      } else {
        city = last;
      }
    } else if (parts.length === 1) {
      const zipMatch = parts[0].match(/^(\d{4,5})\s+(.+)$/);
      if (zipMatch) {
        zip = zipMatch[1];
        city = zipMatch[2];
      } else {
        street = parts[0];
      }
    }
    setCorrectionName((selectedOrder.customer_name as string) || '');
    setCorrectionStreet(street);
    setCorrectionZip(zip);
    setCorrectionCity(city);
    setCorrectionNote('');

    // --------- ADMIN: Positionen initialisieren ---------
    if (isAdmin) {
      const baseItems = Array.isArray(selectedOrder?.items) && selectedOrder.items.length > 0
        ? selectedOrder.items
        : (Array.isArray(selectedOrder?.cancellations?.[0]?.items) ? selectedOrder.cancellations[0].items : []);
      let initialItems: any[] = [];
      if (baseItems.length > 0) {
        initialItems = baseItems.map((it: any, idx: number) => {
          const qtyRaw = Number(it.quantity ?? it.qty ?? it.anzahl ?? 1);
          const priceRaw = Number(it.price ?? it.unit_price ?? it.einzelpreis ?? it.amount ?? (Number(it.item_total ?? it.line_total ?? 0) / (Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1)));
          return {
            _id: `init-${idx}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            item_name: String(it.item_name ?? it.name ?? it.product_name ?? it.title ?? `Produkt ${idx+1}`).trim(),
            quantity: Math.max(1, Number.isFinite(qtyRaw) ? Math.floor(qtyRaw) : 1),
            price: Number.isFinite(priceRaw) && priceRaw >= 0 ? +(priceRaw).toFixed(2) : 0,
            color: it.color != null ? String(it.color) : null,
            size: it.size != null ? String(it.size) : null,
            item_number: it.item_number ?? it.sku ?? it.artikelnr ?? null,
            notes: it.notes != null ? String(it.notes) : null
          };
        });
      } else if (isAdmin) {
        const total = Number(selectedOrder?.total_amount ?? 0);
        const shipping = Number(selectedOrder?.shipping_costs ?? 0);
        const netto = +(Math.max(0, total - shipping)).toFixed(2);
        initialItems = [{
          _id: `init-new-${Date.now()}`,
          item_name: 'Position 1',
          quantity: 1,
          price: netto,
          color: null,
          size: null,
          item_number: null,
          notes: null
        }];
      }
      setCorrectionItems(initialItems);
      setCorrectionItemsEnabled(initialItems.length > 0 || isAdmin);
    } else {
      setCorrectionItems([]);
      setCorrectionItemsEnabled(false);
    }

    setShowCorrectionModal(true);
  };

  const handleSaveCorrection = async () => {
    if (!selectedOrder?.id) return;
    if (!correctionName.trim()) {
      alert('Bitte Name / Rechnungsempfänger ausfüllen.');
      return;
    }
    if (!correctionStreet.trim() || !correctionZip.trim() || !correctionCity.trim()) {
      alert('Bitte Straße, PLZ und Ort ausfüllen.');
      return;
    }

    let customItemsToSend: any[] | undefined = undefined;
    if (isAdmin && correctionItemsEnabled && correctionItems.length > 0) {
      const validated = correctionItems.map(it => ({
        item_name: String(it.item_name || '').trim(),
        quantity: Math.max(1, Number.isFinite(Number(it.quantity)) ? Math.floor(Number(it.quantity)) : 1),
        price: Number.isFinite(Number(it.price)) && Number(it.price) >= 0 ? +(Number(it.price).toFixed(2)) : 0,
        color: it.color ?? undefined,
        size: it.size ?? undefined,
        item_number: it.item_number ?? undefined,
        notes: it.notes ?? undefined
      }));
      for (let i = 0; i < validated.length; i++) {
        if (!validated[i].item_name) {
          alert(`Position ${i+1}: Artikelname darf nicht leer sein.`);
          return;
        }
        if (validated[i].quantity < 1) {
          alert(`Position ${i+1}: Menge muss mindestens 1 sein.`);
          return;
        }
        if (validated[i].price < 0) {
          alert(`Position ${i+1}: Preis muss ≥ 0 sein.`);
          return;
        }
      }
      customItemsToSend = validated;
    }

    const newAddress = `${correctionStreet.trim()}, ${correctionZip.trim()} ${correctionCity.trim()}`;

    setIsSavingCorrection(true);
    try {
      const createdBy = currentUser?.name || currentUser?.username || 'Unbekannt';
      const payload: any = {
        new_customer_name: correctionName.trim(),
        new_address: newAddress,
        created_by: createdBy,
        note: correctionNote.trim() || undefined
      };
      if (customItemsToSend) {
        payload.created_by_user_id = currentUser?.id || '';
        payload.customItems = customItemsToSend;
      }
      const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/correct-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!data.success) {
        alert(data.error || 'Rechnungskorrektur fehlgeschlagen.');
        return;
      }

      await fetchShopOrders();
      const detailsRes = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}`);
      const detailsData = await detailsRes.json();
      if (detailsData.success) setSelectedOrder(detailsData.data);
      setShowCorrectionModal(false);
      setCorrectionName('');
      setCorrectionStreet('');
      setCorrectionZip('');
      setCorrectionCity('');
      setCorrectionNote('');
      setCorrectionItems([]);
      setCorrectionItemsEnabled(false);

      if (data.data?.correction?.download_url) {
        window.open(data.data.correction.download_url, '_blank');
      }
      alert('Rechnungskorrektur erfolgreich erstellt!');
    } catch (e) {
      console.error(e);
      alert('Rechnungskorrektur fehlgeschlagen.');
    } finally {
      setIsSavingCorrection(false);
    }
  };

  const handleCreateShippingLabel = async (order: any) => {
    // 1. Calculate default weight on client side if possible
    let defaultWeight = 0.5;

    // We need to fetch order details (items) if they are not present in the order object
    // The order object from the list might not have items
    try {
        const res = await fetch(`/api/shop-customers/${shopId}/orders/${order.shop_customer_id || 'guest'}/${order.id}`);
        const data = await res.json();
        
        if (data.success && data.data && data.data.items) {
             const items = data.data.items;
             let totalItemWeight = 0;
             
             // Calculate weight based on items
             for (const item of items) {
                 // Try to find matching shop product in current shopProducts state
                 const shopProduct = shopProducts.find(sp => {
                     // Check by SKU if available
                     if (item.item_number && sp.product_number === item.item_number) return true;
                     // Check by Name (fuzzy)
                     if (sp.product_name && item.item_name && sp.product_name.toLowerCase().trim() === item.item_name.toLowerCase().trim()) return true;
                     return false;
                 });
                 
                 if (shopProduct && shopProduct.weight > 0) {
                     totalItemWeight += (shopProduct.weight * item.quantity);
                 } else {
                     console.warn(`Product weight not found for item: ${item.item_name}`);
                 }
             }
             
             if (totalItemWeight > 0) {
                 // Add packaging weight
                 const pkgWeight = parseFloat(String(shippingConfig.packaging_weight || 0));
                 defaultWeight = totalItemWeight + pkgWeight;
                 console.log(`Calculated weight: Items (${totalItemWeight}) + Pkg (${pkgWeight}) = ${defaultWeight}`);
             }
        }
    } catch (e) {
        console.error("Could not calculate default weight", e);
    }

    // Use a simpler prompt for now, as custom styling requires a proper Modal component.
    // However, the user asked for custom CSS/design for the prompt.
    // Browser 'prompt' cannot be styled.
    // I need to replace 'prompt' with a custom state-driven Modal.
    setShowWeightModal(true);
    setPendingLabelOrder(order);
    setManualWeight(defaultWeight);

    const parseAddress = (raw: string) => {
        const s = String(raw || '').trim();
        if (!s) return { street: '', zip: '', city: '' };
        const parts = s.split(',').map(p => p.trim()).filter(Boolean);
        const street = parts[0] || '';
        const rest = parts.slice(1).join(' ') || '';
        const m = rest.match(/(\d{4,6})\s+(.+)$/);
        if (m) return { street, zip: m[1], city: m[2].trim() };
        const m2 = s.match(/^(.*?)[,\n]\s*(\d{4,6})\s+(.+)$/);
        if (m2) return { street: m2[1].trim(), zip: m2[2], city: m2[3].trim() };
        return { street, zip: '', city: rest.trim() };
    };
    const addr = parseAddress(order?.customer_address || '');
    setRecipientName(String(order?.customer_name || '').trim());
    setRecipientStreet(addr.street);
    setRecipientZip(addr.zip);
    setRecipientCity(addr.city);
  };

  const handleConfirmWeight = async () => {
    if (!pendingLabelOrder) return;
    
    setShowWeightModal(false);
    setIsCreatingLabel(true);
    try {
      const res = await fetch(`/api/shop-management/${shopId}/shipping/create-label`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
            orderId: pendingLabelOrder.id,
            manualWeight: manualWeight,
            recipientName: recipientName,
            shippingStreet: recipientStreet,
            shippingZip: recipientZip,
            shippingCity: recipientCity
        })
      });
      const data = await res.json();
      if (data.success) {
        alert('DHL Label erfolgreich erstellt!');
        fetchShopOrders();
        if (selectedOrder?.id === pendingLabelOrder.id) {
          setSelectedOrder({ ...selectedOrder, tracking_number: data.trackingNumber, label_url: data.labelUrl, status: 'shipped' });
        }
      } else {
        // Check for specific error about missing API key
        if (data.error && data.error.includes('API-Key')) {
             if (confirm(`${data.error}\n\nMöchten Sie jetzt die Shop-Einstellungen öffnen, um den API-Key zu hinterlegen?`)) {
                 setActiveTab('shipping'); // Switch to shipping tab
                 // Scroll to top
                 window.scrollTo(0, 0);
             }
        } else if (data.labelUrl) {
            if (confirm(`${data.error}\n\nMöchten Sie das Fehler-Protokoll (PDF) öffnen?`)) {
                window.open(data.labelUrl, '_blank');
            }
        } else {
            alert('Fehler beim Erstellen des DHL Labels: ' + data.error);
        }
      }
    } catch (e: any) { 
      console.error(e);
      alert('Ein technischer Fehler ist aufgetreten: ' + e.message);
    } finally {
      setIsCreatingLabel(false);
      setPendingLabelOrder(null);
    }
  };

  const handleDeleteCustomer = async (customerId: string) => {
    if (!confirm('Kunden wirklich löschen? Dieser Vorgang kann nicht rückgängig gemacht werden.')) return;
    try {
      const res = await fetch(`/api/shop-customers/${shopId}/admin/${customerId}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.success) {
        setShopCustomers(shopCustomers.filter(c => c.id !== customerId));
        if (selectedCustomer?.id === customerId) setSelectedCustomer(null);
      } else {
        alert(data.error || 'Fehler beim Löschen des Kunden.');
      }
    } catch (e) { console.error(e); }
  };

  const handleToggleBlockCustomer = async (customerId: string, isBlocked: boolean) => {
      try {
          const res = await fetch(`/api/shop-customers/${shopId}/admin/customers/${customerId}/block`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ is_blocked: !isBlocked })
          });
          const data = await res.json();
          if (data.success) {
              setShopCustomers(shopCustomers.map(c => c.id === customerId ? { ...c, is_blocked: !isBlocked ? 1 : 0 } : c));
              if (selectedCustomer?.id === customerId) {
                  setSelectedCustomer({ ...selectedCustomer, is_blocked: !isBlocked ? 1 : 0 });
              }
          } else {
              alert(data.error || 'Fehler beim Ändern des Status.');
          }
      } catch (e) { console.error(e); }
  };

  if (!shop) return <div className="p-8">Lade Shop...</div>;

  const formatPersonalization = (notes: string) => {
    if (!notes) return '';
    
    // Split multiple options separated by '|'
    return notes.split('|').map(part => {
        const [id, value] = part.split(':');
        if (!id || !value) return part;
        
        const option = personalizationOptions.find(o => o.id === id);
        if (option) {
            // Handle boolean values (true/false as strings)
            if (value === 'true') return option.name;
            if (value === 'false') return '';
            return `${option.name}: ${value}`;
        }
        return part;
    }).filter(p => !!p).join(', ');
  };

  // Filter products available to add (belonging to customer, not yet assigned)
  const customerProducts = products.filter(p => p.customer_id === shop.customer_id);
  const availableProducts = customerProducts.filter(p => !shopProducts.some(sp => sp.product_id === p.id))
    .filter(p => p.name.toLowerCase().includes(assignProductSearch.toLowerCase()));
  const visibleDonations = shopDonations.filter((d: any) => donationsShowPaid ? true : !(d.paid === 1));
  const visibleDonationsTotal = visibleDonations.reduce((sum: number, d: any) => sum + (Number(d.donation_total) || 0), 0);

  return (
    <div className="p-8 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center">
            {!isShopOperator && (
              <button onClick={() => navigate('/dashboard/shops')} className="mr-4 text-slate-400 hover:text-slate-600">
                  <ArrowLeft size={24} />
              </button>
            )}
            {isShopOperator && (
              <button onClick={() => navigate('/shop-operator')} className="mr-4 text-slate-400 hover:text-slate-600" title="Shop wechseln">
                  <ArrowLeft size={24} />
              </button>
            )}
            <div>
                <h1 className="text-2xl font-bold text-slate-800">{shop.name}</h1>
                <div className="flex items-center text-sm text-slate-500 mt-1">
                    <span className="bg-green-100 text-green-700 px-2 py-0.5 rounded text-xs font-bold uppercase mr-2">Active</span>
                    <a href={`/shop/${shop.domain_slug}`} target="_blank" className="flex items-center hover:text-blue-600">
                        /shop/{shop.domain_slug} <ExternalLink size={12} className="ml-1" />
                    </a>
                </div>
            </div>
        </div>
        <div className="flex items-center gap-3">
          {isShopOperator && (
            <button
              onClick={() => { logout(); navigate('/shop-login'); }}
              className="text-slate-500 hover:text-red-600 px-3 py-2 text-sm flex items-center"
            >
              Abmelden
            </button>
          )}
          <button onClick={handleSaveGeneral} disabled={isShopOperator && !canEditDesign} className="bg-slate-800 text-white px-4 py-2 rounded-lg flex items-center hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed">
              <Save size={18} className="mr-2" /> Speichern
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="border-b border-slate-200 flex">
            {(!isShopOperator || canViewGeneral) && (
              <button 
                  onClick={() => setActiveTab('general')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'general' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <ShoppingBag size={16} className="mr-2" /> Allgemein
              </button>
            )}
            {(!isShopOperator || canViewDesign) && (
              <button 
                  onClick={() => setActiveTab('design')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'design' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <Layout size={16} className="mr-2" /> Design
              </button>
            )}
            {(!isShopOperator || canViewCategories) && (
              <button 
                  onClick={() => setActiveTab('categories')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'categories' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <Layers size={16} className="mr-2" /> Kategorien
              </button>
            )}
            {(!isShopOperator || canViewProducts) && (
              <button 
                  onClick={() => setActiveTab('products')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'products' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <ShoppingBag size={16} className="mr-2" /> Produkte
              </button>
            )}
            {!isShopOperator && (
              <button 
                  onClick={() => setActiveTab('customers')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'customers' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <Users size={16} className="mr-2" /> Kunden
              </button>
            )}
            {!isShopOperator && (
              <button 
                  onClick={() => setActiveTab('orders')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'orders' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <ShoppingBag size={16} className="mr-2" /> Bestellungen
              </button>
            )}
            {!isShopOperator && shop.donations_enabled && (
                <button 
                    onClick={() => setActiveTab('donations')}
                    className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'donations' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
                >
                    <Heart size={16} className="mr-2" /> Spenden
                </button>
            )}
            {!isShopOperator && (
              <button 
                  onClick={() => setActiveTab('shipping')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'shipping' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <Truck size={16} className="mr-2" /> Versand
              </button>
            )}
            {!isShopOperator && (
              <button 
                  onClick={() => setActiveTab('legal')}
                  className={`px-6 py-4 text-sm font-medium border-b-2 transition-colors flex items-center ${activeTab === 'legal' ? 'border-red-600 text-red-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
              >
                  <FileText size={16} className="mr-2" /> Rechtliches
              </button>
            )}
        </div>

        <div className="p-8">
            {activeTab === 'general' && (
                <div className="max-w-2xl space-y-6">
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Shop Name</label>
                        <input 
                            type="text" 
                            className="w-full border border-slate-300 rounded-lg p-2"
                            value={shop.name}
                            onChange={(e) => setShop({ ...shop, name: e.target.value })}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Domain Slug</label>
                        <div className="flex">
                            <span className="bg-slate-100 border border-r-0 border-slate-300 rounded-l-lg p-2 text-slate-500 text-sm">/shop/</span>
                            <input 
                                type="text" 
                                className="flex-1 border border-slate-300 rounded-r-lg p-2"
                                value={shop.domain_slug}
                                onChange={(e) => setShop({ ...shop, domain_slug: e.target.value })}
                            />
                        </div>
                    </div>
                    
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Eigene Domain / Subdomain (Optional)</label>
                        <input 
                            type="text" 
                            className="w-full border border-slate-300 rounded-lg p-2"
                            value={shop.custom_domain || ''}
                            onChange={(e) => setShop({ ...shop, custom_domain: e.target.value })}
                            placeholder="z.B. shop.mein-verein.de"
                        />
                        <p className="text-xs text-slate-500 mt-1">
                            Wenn Sie eine eigene Domain (z.B. Subdomain) verwenden möchten, tragen Sie diese hier ein. 
                            Sie müssen dann einen CNAME-Record bei Ihrem Domain-Provider setzen, der auf diese App zeigt.
                        </p>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Kontakt-E-Mail für das Kontaktformular</label>
                        <input 
                            type="email" 
                            className="w-full border border-slate-300 rounded-lg p-2"
                            value={(shop as any).notification_email || ''}
                            onChange={(e) => setShop({ ...(shop as any), notification_email: e.target.value } as any)}
                            placeholder="z.B. kontakt@mein-verein.de"
                        />
                        <p className="text-xs text-slate-500 mt-1">
                            Nachrichten aus dem Kontaktformular des Shops gehen an diese Adresse. Bleibt das Feld leer, wird die globale Shop-Kontaktadresse bzw. info@maintextildruck.com verwendet.
                        </p>
                    </div>

                    <div className="pt-6 border-t border-slate-200">
                        <h4 className="font-bold text-slate-700 mb-4">Spenden</h4>
                        <label className="flex items-center space-x-3">
                            <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={!!(shop as any).donations_enabled}
                                onChange={(e) => setShop({ ...(shop as any), donations_enabled: e.target.checked } as any)}
                            />
                            <span className="text-sm text-slate-700 font-medium">Spenden aktivieren</span>
                        </label>
                        <p className="text-xs text-slate-500 mt-1">
                            Wenn aktiv, kann pro Artikel ein Spendenbetrag gepflegt werden und Bestellungen erscheinen im Spendenbereich.
                        </p>
                    </div>

                    {isAdmin && (
                        <div className="pt-6 border-t border-slate-200">
                            <h4 className="font-bold text-slate-700 mb-4">Gutscheine</h4>
                            <label className="flex items-center space-x-3">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={!!(shop as any).vouchers_enabled}
                                    onChange={(e) => setShop({ ...(shop as any), vouchers_enabled: e.target.checked } as any)}
                                />
                                <span className="text-sm text-slate-700 font-medium">Gutscheincodes erlauben</span>
                            </label>
                            <p className="text-xs text-slate-500 mt-1">
                                Nur ein Administrator kann diese Freigabe setzen. Wenn aktiv, können im Menüpunkt „Gutscheine" Codes für diesen Shop angelegt und im Warenkorb eingelöst werden.
                            </p>
                        </div>
                    )}

                    {isAdmin && (
                        <div className="pt-6 border-t border-slate-200">
                            <h4 className="font-bold text-slate-700 mb-4">Versandkosten</h4>
                            <label className="flex items-center space-x-3">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={!!(shop as any).custom_shipping_enabled}
                                    onChange={(e) => setShop({ ...(shop as any), custom_shipping_enabled: e.target.checked } as any)}
                                />
                                <span className="text-sm text-slate-700 font-medium">Eigene Versandkosten für diesen Shop verwenden</span>
                            </label>
                            <p className="text-xs text-slate-500 mt-1">
                                Nur ein Administrator kann das setzen. Wenn aktiv, gelten die hier hinterlegten Staffelpreise – nicht die globalen Standardpreise.
                            </p>

                            {(shop as any).custom_shipping_enabled && (
                                <div className="mt-4 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-bold text-slate-600 uppercase tracking-widest">Gewichtsstaffel (Gesamtgewicht)</span>
                                        <button
                                            type="button"
                                            onClick={() => setShippingConfig({
                                                ...shippingConfig,
                                                shipping_tiers: [...(shippingConfig.shipping_tiers || []), { min_weight: 0, max_weight: 1, price: 0 }]
                                            })}
                                            className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center"
                                        >
                                            <Plus size={14} className="mr-1" /> Staffel hinzufügen
                                        </button>
                                    </div>

                                    {(shippingConfig.shipping_tiers || []).length === 0 && (
                                        <p className="text-xs text-slate-400 italic">Noch keine Staffel angelegt – es würden keine Versandkosten berechnet.</p>
                                    )}

                                    {(shippingConfig.shipping_tiers || []).map((tier: any, idx: number) => (
                                        <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                                            <div className="col-span-4">
                                                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">von kg</label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                                    value={tier.min_weight}
                                                    onChange={(e) => {
                                                        const tiers = [...(shippingConfig.shipping_tiers || [])];
                                                        tiers[idx] = { ...tiers[idx], min_weight: parseFloat(e.target.value) || 0 };
                                                        setShippingConfig({ ...shippingConfig, shipping_tiers: tiers });
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-4">
                                                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">bis kg</label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                                    value={tier.max_weight}
                                                    onChange={(e) => {
                                                        const tiers = [...(shippingConfig.shipping_tiers || [])];
                                                        tiers[idx] = { ...tiers[idx], max_weight: parseFloat(e.target.value) || 0 };
                                                        setShippingConfig({ ...shippingConfig, shipping_tiers: tiers });
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-3">
                                                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">Preis €</label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                                    value={tier.price}
                                                    onChange={(e) => {
                                                        const tiers = [...(shippingConfig.shipping_tiers || [])];
                                                        tiers[idx] = { ...tiers[idx], price: parseFloat(e.target.value) || 0 };
                                                        setShippingConfig({ ...shippingConfig, shipping_tiers: tiers });
                                                    }}
                                                />
                                            </div>
                                            <div className="col-span-1 flex justify-center pb-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const tiers = [...(shippingConfig.shipping_tiers || [])];
                                                        tiers.splice(idx, 1);
                                                        setShippingConfig({ ...shippingConfig, shipping_tiers: tiers });
                                                    }}
                                                    className="text-slate-400 hover:text-red-600 transition-colors"
                                                    aria-label="Staffel entfernen"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}

                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-widest mb-1">Verpackungsgewicht (kg)</label>
                                        <input
                                            type="number"
                                            step="0.001"
                                            className="w-full md:w-40 border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                            value={shippingConfig.packaging_weight || 0}
                                            onChange={(e) => setShippingConfig({ ...shippingConfig, packaging_weight: parseFloat(e.target.value) || 0 })}
                                        />
                                    </div>
                                </div>
                            )}

                            <div className="mt-4 bg-slate-50 border border-slate-200 rounded-lg p-4">
                                <label className="block text-sm font-medium text-slate-700 mb-1">Versandkostenfrei ab einem Warenwert von (€)</label>
                                <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    className="w-full md:w-64 border border-slate-300 rounded-lg p-2 bg-white"
                                    value={(shop as any).free_shipping_threshold ?? ''}
                                    onChange={(e) => setShop({
                                        ...(shop as any),
                                        free_shipping_threshold: e.target.value === '' ? null : parseFloat(e.target.value)
                                    } as any)}
                                    placeholder="z. B. 50 (leer = deaktiviert)"
                                />
                                <p className="text-xs text-slate-500 mt-1">
                                    Bezogen auf den Warenwert nach Gutscheinabzug. Ab diesem Wert entfallen die Versandkosten – Abholgebühren bleiben unberührt.
                                </p>
                            </div>

                            <button
                                type="button"
                                onClick={handleSaveShippingSettings}
                                disabled={isSavingShipping}
                                className={`mt-4 px-4 py-2 rounded-lg font-bold text-sm flex items-center text-white ${isSavingShipping ? 'bg-slate-300 cursor-not-allowed' : 'bg-slate-800 hover:bg-slate-700'}`}
                            >
                                <Save size={16} className="mr-2" />
                                {isSavingShipping ? 'Speichert...' : 'Versandkosten speichern'}
                            </button>
                        </div>
                    )}

                    {isAdmin && (
                        <div className="pt-6 border-t border-slate-200">
                            <h4 className="font-bold text-slate-700 mb-4">PayPal</h4>
                            <label className="flex items-center space-x-3">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={!!(shop as any).paypal_config?.enabled}
                                    onChange={(e) => updateShopPaypal({ enabled: e.target.checked })}
                                />
                                <span className="text-sm text-slate-700 font-medium">Eigenen PayPal-Account für diesen Shop verwenden</span>
                            </label>
                            <p className="text-xs text-slate-500 mt-1">
                                Nur ein Administrator kann das setzen. Ist die Option deaktiviert oder sind die Zugangsdaten unvollständig, wird automatisch der globale Standard-PayPal-Account verwendet.
                            </p>

                            {(shop as any).paypal_config?.enabled && (
                                <div className="mt-4 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-widest mb-1">Client-ID</label>
                                        <input
                                            type="text"
                                            className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                            value={(shop as any).paypal_config?.client_id || ''}
                                            onChange={(e) => updateShopPaypal({ client_id: e.target.value })}
                                            placeholder="z. B. AXxxxxxxxxxxxxxxxxxx"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-widest mb-1">Client-Secret</label>
                                        <input
                                            type="password"
                                            className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                            value={(shop as any).paypal_config?.client_secret || ''}
                                            onChange={(e) => updateShopPaypal({ client_secret: e.target.value })}
                                            placeholder={(shop as any).paypal_config?.has_secret ? '•••••••• (gespeichert – leer lassen zum Beibehalten)' : 'z. B. ELxxxxxxxxxxxxxxxxxxxx'}
                                        />
                                        <p className="text-xs text-slate-500 mt-1">
                                            Aus Sicherheitsgründen wird das Secret nie angezeigt. Leer lassen, um das hinterlegte Secret beizubehalten.
                                        </p>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-widest mb-1">Modus</label>
                                        <select
                                            className="w-full md:w-64 border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                            value={(shop as any).paypal_config?.mode || 'sandbox'}
                                            onChange={(e) => updateShopPaypal({ mode: e.target.value })}
                                        >
                                            <option value="sandbox">Sandbox (Test)</option>
                                            <option value="live">Live (Produktion)</option>
                                        </select>
                                    </div>

                                    <div className="flex items-center gap-3">
                                        <button
                                            type="button"
                                            onClick={handleTestShopPaypal}
                                            disabled={isTestingShopPaypal}
                                            className={`px-4 py-2 rounded-lg font-bold text-sm flex items-center text-white ${isTestingShopPaypal ? 'bg-slate-300 cursor-not-allowed' : 'bg-slate-800 hover:bg-slate-700'}`}
                                        >
                                            <Zap size={16} className="mr-2" />
                                            {isTestingShopPaypal ? 'Teste...' : 'Verbindung testen'}
                                        </button>
                                        {shopPaypalMsg && (
                                            <span className={`text-xs font-medium ${shopPaypalMsg.type === 'ok' ? 'text-green-600' : 'text-red-600'}`}>
                                                {shopPaypalMsg.text}
                                            </span>
                                        )}
                                    </div>

                                    <p className="text-xs text-slate-500">
                                        Änderungen werden über „Speichern" oben übernommen.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {isAdmin && (
                        <div className="pt-6 border-t border-slate-200">
                            <h4 className="font-bold text-slate-700 mb-4">Rechnungs-Firmendaten</h4>
                            <label className="flex items-center space-x-3">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={!!(shop as any).invoice_company?.enabled}
                                    onChange={(e) => updateInvoiceCompany({ enabled: e.target.checked })}
                                />
                                <span className="text-sm text-slate-700 font-medium">Shop verwaltet sich selbst (eigene Firmendaten auf der Rechnung)</span>
                            </label>
                            <p className="text-xs text-slate-500 mt-1">
                                Nur ein Administrator kann das setzen. Wenn deaktiviert, erscheinen auf der Rechnung immer die globalen Standard-Firmendaten (Main Textildruck GmbH).
                            </p>

                            {(shop as any).invoice_company?.enabled && (
                                <div className="mt-4 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                                    {([
                                        { key: 'company_name', label: 'Firmenname' },
                                        { key: 'company_address', label: 'Adresse (mehrzeilig erlaubt)', multiline: true },
                                        { key: 'ceo_name', label: 'Geschäftsführer (GF)' },
                                        { key: 'contact_email', label: 'E-Mail' },
                                        { key: 'contact_phone', label: 'Telefon' },
                                        { key: 'website', label: 'Website' },
                                        { key: 'bank_name', label: 'Bank' },
                                        { key: 'bank_iban', label: 'IBAN' },
                                        { key: 'bank_bic', label: 'BIC' },
                                        { key: 'tax_number', label: 'Steuer-Nr.' },
                                        { key: 'vat_id', label: 'USt-ID' },
                                        { key: 'commercial_register', label: 'Handelsregister (HRB)' }
                                    ] as Array<{ key: string; label: string; multiline?: boolean }>).map((field) => (
                                        <div key={field.key}>
                                            <label className="block text-xs font-bold text-slate-600 uppercase tracking-widest mb-1">{field.label}</label>
                                            {field.multiline ? (
                                                <textarea
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                                    rows={3}
                                                    value={(shop as any).invoice_company?.[field.key] || ''}
                                                    onChange={(e) => updateInvoiceCompany({ [field.key]: e.target.value })}
                                                />
                                            ) : (
                                                <input
                                                    type="text"
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm bg-white"
                                                    value={(shop as any).invoice_company?.[field.key] || ''}
                                                    onChange={(e) => updateInvoiceCompany({ [field.key]: e.target.value })}
                                                />
                                            )}
                                        </div>
                                    ))}
                                    <p className="text-xs text-slate-500">
                                        Änderungen werden über „Speichern" oben übernommen. Leere Felder blenden die jeweilige Zeile auf der Rechnung aus.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="pt-6 border-t border-slate-200">
                        <h4 className="font-bold text-slate-700 mb-4">Checkout</h4>
                        <label className="flex items-center space-x-3">
                            <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={(shop as any).guest_checkout_enabled === undefined || (shop as any).guest_checkout_enabled === null ? true : !!(shop as any).guest_checkout_enabled}
                                onChange={(e) => setShop({ ...(shop as any), guest_checkout_enabled: e.target.checked } as any)}
                            />
                            <span className="text-sm text-slate-700 font-medium">Gastbestellungen erlauben</span>
                        </label>
                        <p className="text-xs text-slate-500 mt-1">
                            Wenn deaktiviert, müssen Kunden sich einloggen oder registrieren, um zu bestellen.
                        </p>
                    </div>

                    <div className="pt-6 border-t border-slate-200">
                        <h4 className="font-bold text-slate-700 mb-4">Bestellnummern & Rechnungen</h4>
                        <div className="grid grid-cols-2 gap-6">
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Bestellnummer Format
                                </label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2 font-mono text-sm"
                                    value={shop.order_number_circle || ''}
                                    onChange={(e) => setShop({ ...shop, order_number_circle: e.target.value })}
                                    placeholder="{YEAR}-{NR}"
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Nächste Bestellnummer
                                </label>
                                <input 
                                    type="number" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shop.next_order_number || 1}
                                    onChange={(e) => setShop({ ...shop, next_order_number: parseInt(e.target.value) || 1 })}
                                />
                            </div>
                            
                            {/* Invoice Settings */}
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Rechnungsnummer Format
                                </label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2 font-mono text-sm"
                                    value={shop.invoice_number_circle || ''}
                                    onChange={(e) => setShop({ ...shop, invoice_number_circle: e.target.value })}
                                    placeholder="RE-{YEAR}-{NR}"
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Nächste Rechnungsnummer
                                </label>
                                <input 
                                    type="number" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shop.next_invoice_number || 1}
                                    onChange={(e) => setShop({ ...shop, next_invoice_number: parseInt(e.target.value) || 1 })}
                                />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {activeTab === 'design' && (
                <div className="max-w-2xl space-y-6">
                    <div className="grid grid-cols-2 gap-6">
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">Primärfarbe</label>
                            <div className="flex items-center space-x-2">
                                <input 
                                    type="color" 
                                    className="h-10 w-10 border border-slate-300 rounded cursor-pointer"
                                    value={shop.primary_color}
                                    onChange={(e) => setShop({ ...shop, primary_color: e.target.value })}
                                />
                                <input 
                                    type="text" 
                                    className="flex-1 border border-slate-300 rounded-lg p-2 font-mono text-sm"
                                    value={shop.primary_color}
                                    onChange={(e) => setShop({ ...shop, primary_color: e.target.value })}
                                />
                            </div>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">Sekundärfarbe</label>
                            <div className="flex items-center space-x-2">
                                <input 
                                    type="color" 
                                    className="h-10 w-10 border border-slate-300 rounded cursor-pointer"
                                    value={shop.secondary_color}
                                    onChange={(e) => setShop({ ...shop, secondary_color: e.target.value })}
                                />
                                <input 
                                    type="text" 
                                    className="flex-1 border border-slate-300 rounded-lg p-2 font-mono text-sm"
                                    value={shop.secondary_color}
                                    onChange={(e) => setShop({ ...shop, secondary_color: e.target.value })}
                                />
                            </div>
                        </div>

                        {/* Email Logo (Neu) */}
                        <div className="bg-white p-6 rounded-lg shadow-sm border border-slate-200 mt-6">
                            <h2 className="text-lg font-semibold text-slate-800 mb-4 flex items-center gap-2">
                                <Mail className="w-5 h-5 text-blue-600" />
                                E-Mail & PDF Logo
                            </h2>
                            
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-2">
                                        Logo für E-Mails & Rechnungen (PDF)
                                    </label>
                                    <p className="text-xs text-slate-500 mb-3">
                                        Empfohlen: Transparentes PNG mit 1.500–2.000 Pixeln Breite oder SVG-Vektorgrafik.
                                        Die Anzeigegröße wird automatisch angepasst.
                                    </p>
                                    
                                    <div className="flex items-start gap-4">
                                        {shop.email_logo_url ? (
                                            <div className="relative group">
                                                <div className="w-48 h-24 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-center p-2">
                                                    <img 
                                                        src={shop.email_logo_url} 
                                                        alt="Email Logo" 
                                                        className="max-w-full max-h-full object-contain"
                                                    />
                                                </div>
                                                <button
                                                    onClick={() => setShop({...shop, email_logo_url: ''})}
                                                    className="absolute -top-2 -right-2 bg-red-500 text-white p-1 rounded-full opacity-0 group-hover:opacity-100 transition-opacity"
                                                >
                                                    <X className="w-3 h-3" />
                                                </button>
                                            </div>
                                        ) : (
                                            <div className="w-48 h-24 bg-slate-50 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-slate-400 text-sm">
                                                Kein Logo
                                            </div>
                                        )}
                                        
                                        <div className="flex-1">
                                            <label className="cursor-pointer bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center w-full justify-center">
                                                <ImageIcon size={16} className="mr-2" />
                                                Logo hochladen
                                                <input 
                                                    type="file" 
                                                    className="hidden" 
                                                    accept="image/*"
                                                    onChange={async (e) => {
                                                        const file = e.target.files?.[0];
                                                        if (!file) return;
                                                        
                                                        const formData = new FormData();
                                                        formData.append('preview', file);
                                                        
                                                        try {
                                                            const res = await fetch('/api/upload', { method: 'POST', body: formData });
                                                            const data = await res.json();
                                                            if (data.success && data.files?.preview?.[0]) {
                                                                // Immer die Originaldatei (volle Auflösung) speichern – das
                                                                // Thumbnail (max. 300 px) ist für PDF-Rechnungen zu unscharf.
                                                                const url = data.files.preview[0].path;
                                                                setShop(prev => prev ? ({ ...prev, email_logo_url: url }) : null);
                                                            }
                                                        } catch (err) { console.error(err); }
                                                    }}
                                                />
                                            </label>
                                        </div>
                                    </div>
                                    <LogoQualityInfo url={shop.email_logo_url} />
                                </div>
                            </div>
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Logo URL</label>
                        <div className="flex items-center space-x-2 mb-2">
                            <input 
                                type="text" 
                                className="flex-1 border border-slate-300 rounded-lg p-2"
                                value={shop.logo_url || ''}
                                onChange={(e) => setShop({ ...shop, logo_url: e.target.value })}
                                placeholder="https://..."
                            />
                            {shop.logo_url && (
                                <button 
                                    onClick={() => setShop({ ...shop, logo_url: '' })}
                                    className="p-2 text-red-500 hover:bg-red-50 rounded"
                                    title="Logo entfernen"
                                >
                                    <Trash2 size={18} />
                                </button>
                            )}
                        </div>
                        
                        {shop.logo_url ? (
                            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg flex justify-center relative group">
                                <img src={shop.logo_url} alt="Logo Preview" className="h-16 object-contain" loading="lazy" decoding="async" />
                            </div>
                        ) : (
                             <div className="mt-2">
                                <label className="block text-sm font-medium text-slate-700 mb-1">Oder Logo hochladen</label>
                                <div className="flex items-center space-x-2">
                                    <label className="cursor-pointer bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center">
                                        <ImageIcon size={16} className="mr-2" />
                                        Datei auswählen...
                                        <input 
                                            type="file" 
                                            className="hidden" 
                                            accept="image/*"
                                            onChange={async (e) => {
                                                const file = e.target.files?.[0];
                                                if (!file) return;
                                                
                                                const formData = new FormData();
                                                formData.append('preview', file); // Use 'preview' field for general images
                                                
                                                try {
                                                    const res = await fetch('/api/upload', {
                                                        method: 'POST',
                                                        body: formData
                                                    });
                                                    const data = await res.json();
                                                    if (data.success && data.files && data.files.preview && data.files.preview.length > 0) {
                                                        // Immer die Originaldatei (volle Auflösung) verwenden – das
                                                        // Thumbnail (max. 300 px) ist für den PDF-Druck zu unscharf.
                                                        const logoUrl = data.files.preview[0].path;
                                                        setShop({ ...shop, logo_url: logoUrl });
                                                    } else {
                                                        alert('Fehler beim Hochladen.');
                                                    }
                                                } catch (err) {
                                                    console.error(err);
                                                    alert('Fehler beim Hochladen.');
                                                }
                                            }}
                                        />
                                    </label>
                                    <span className="text-xs text-slate-500">PNG, JPG, SVG (max. 2MB)</span>
                                </div>
                            </div>
                        )}
                        <LogoQualityInfo url={shop.logo_url} />
                    </div>
                    
                    <div className="pt-6 border-t border-slate-200">
                        <label className="block text-sm font-medium text-slate-700 mb-2">Willkommenstext (Startseite)</label>
                        <textarea
                            className="w-full border border-slate-300 rounded-lg p-2 min-h-[100px]"
                            value={shop.welcome_text || ''}
                            onChange={(e) => setShop({ ...shop, welcome_text: e.target.value })}
                            placeholder="Ein kurzer Text, der unter dem Slider angezeigt wird..."
                        />
                    </div>

                    <div className="pt-6 border-t border-slate-200">
                        <label className="block text-sm font-medium text-slate-700 mb-2">Hero Bilder (Slider)</label>
                        <p className="text-xs text-slate-500 mb-4">Bilder per Drag &amp; Drop sortieren. Position 1 = erstes Bild. Jedem Bild kann ein Link (URL / Kategorie / Produkt) zugewiesen werden.</p>

                        <label className="flex items-center space-x-3 mb-3">
                            <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={(shop as any).hero_enabled === undefined || (shop as any).hero_enabled === null ? true : !!(shop as any).hero_enabled}
                                onChange={(e) => setShop({ ...(shop as any), hero_enabled: e.target.checked } as any)}
                            />
                            <span className="text-sm text-slate-700 font-medium">Slider anzeigen</span>
                        </label>
                        <p className="text-xs text-slate-500 mb-4">
                            Wenn deaktiviert, wird auf der Startseite kein Slider angezeigt (auch kein Demo-Bild).
                        </p>

                        {(() => {
                            const heroList: any[] = (Array.isArray(shop.hero_images) ? shop.hero_images : [])
                                .map((item: any, i: number) =>
                                    typeof item === 'string'
                                        ? { url: item, link_type: 'none', link_target: null, sort_order: i }
                                        : { url: item?.url || '', link_type: item?.link_type || 'none', link_target: item?.link_target ?? null, sort_order: item?.sort_order ?? i }
                                );

                            const updateHeroItem = (idx: number, patch: any) => {
                                const next = [...heroList];
                                next[idx] = { ...next[idx], ...patch, sort_order: idx };
                                setShop({ ...shop, hero_images: next.map((it, i) => ({ ...it, sort_order: i })) });
                            };

                            const removeHeroItem = (idx: number) => {
                                const next = heroList.filter((_, i) => i !== idx).map((it, i) => ({ ...it, sort_order: i }));
                                setShop({ ...shop, hero_images: next });
                            };

                            const moveHeroItem = (fromIdx: number, toIdx: number) => {
                                if (toIdx < 0 || toIdx >= heroList.length) return;
                                const next = [...heroList];
                                const [moved] = next.splice(fromIdx, 1);
                                next.splice(toIdx, 0, moved);
                                setShop({ ...shop, hero_images: next.map((it, i) => ({ ...it, sort_order: i })) });
                            };

                            let dragFromIdx: number | null = null;

                            return (
                                <div className="space-y-3 mb-4">
                                    {heroList.map((img, idx) => (
                                        <div
                                            key={idx}
                                            className="flex flex-col md:flex-row gap-3 p-3 bg-white border border-slate-200 rounded-xl hover:border-indigo-300 transition-colors"
                                            draggable
                                            onDragStart={(e) => { dragFromIdx = idx; e.dataTransfer.effectAllowed = 'move'; }}
                                            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                                            onDrop={(e) => {
                                                e.preventDefault();
                                                if (dragFromIdx !== null && dragFromIdx !== idx) {
                                                    moveHeroItem(dragFromIdx, idx);
                                                }
                                                dragFromIdx = null;
                                            }}
                                        >
                                            <div className="flex items-center gap-2 md:w-48 shrink-0">
                                                <div className="cursor-grab text-slate-400 hover:text-indigo-500 active:cursor-grabbing" title="Zum Sortieren ziehen">
                                                    <GripVertical size={20} />
                                                </div>
                                                <div className="relative w-40 aspect-video bg-slate-100 rounded-lg overflow-hidden border border-slate-200 shrink-0">
                                                    <img src={img.url} alt={`Hero ${idx + 1}`} className="w-full h-full object-cover" loading="lazy" decoding="async" />
                                                    <span className="absolute top-1.5 left-1.5 bg-indigo-600 text-white text-[11px] font-bold px-1.5 py-0.5 rounded">Pos {idx + 1}</span>
                                                </div>
                                            </div>

                                            <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-start">
                                                <div className="lg:col-span-3">
                                                    <label className="block text-xs font-medium text-slate-600 mb-1">Link-Typ</label>
                                                    <select
                                                        className="w-full border border-slate-300 rounded-lg p-2 text-sm"
                                                        value={img.link_type || 'none'}
                                                        onChange={(e) => updateHeroItem(idx, { link_type: e.target.value as any, link_target: null })}
                                                    >
                                                        <option value="none">Kein Link</option>
                                                        <option value="url">Externe URL</option>
                                                        <option value="category">Kategorie</option>
                                                        <option value="product">Produkt</option>
                                                    </select>
                                                </div>

                                                <div className="lg:col-span-7">
                                                    {img.link_type === 'url' && (
                                                        <>
                                                            <label className="block text-xs font-medium text-slate-600 mb-1">URL (z.B. https://...)</label>
                                                            <input
                                                                type="url"
                                                                className="w-full border border-slate-300 rounded-lg p-2 text-sm"
                                                                placeholder="https://..."
                                                                value={img.link_target || ''}
                                                                onChange={(e) => updateHeroItem(idx, { link_target: e.target.value })}
                                                            />
                                                        </>
                                                    )}
                                                    {img.link_type === 'category' && (
                                                        <>
                                                            <label className="block text-xs font-medium text-slate-600 mb-1">Kategorie wählen</label>
                                                            <select
                                                                className="w-full border border-slate-300 rounded-lg p-2 text-sm"
                                                                value={img.link_target || ''}
                                                                onChange={(e) => updateHeroItem(idx, { link_target: e.target.value })}
                                                            >
                                                                <option value="">— Bitte wählen —</option>
                                                                {categories.map((c) => (
                                                                    <option key={c.id} value={c.id}>
                                                                        {c.parent_id ? `↳ ` : ''}{c.name}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </>
                                                    )}
                                                    {img.link_type === 'product' && (
                                                        <>
                                                            <label className="block text-xs font-medium text-slate-600 mb-1">Produkt wählen</label>
                                                            <select
                                                                className="w-full border border-slate-300 rounded-lg p-2 text-sm"
                                                                value={img.link_target || ''}
                                                                onChange={(e) => updateHeroItem(idx, { link_target: e.target.value })}
                                                            >
                                                                <option value="">— Bitte wählen —</option>
                                                                {shopProducts.map((p) => (
                                                                    <option key={p.id} value={p.product_id}>
                                                                        {p.product_number ? `[${p.product_number}] ` : ''}{p.product_name || 'Unbenanntes Produkt'}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </>
                                                    )}
                                                    {img.link_type === 'none' && (
                                                        <div className="flex items-center h-[38px] text-xs text-slate-400">
                                                            Kein Link zugewiesen
                                                        </div>
                                                    )}
                                                </div>

                                                <div className="lg:col-span-2 flex items-end gap-1">
                                                    <button
                                                        onClick={() => moveHeroItem(idx, idx - 1)}
                                                        disabled={idx === 0}
                                                        className="p-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 disabled:cursor-not-allowed rounded-lg text-slate-600"
                                                        title="Nach oben"
                                                    >
                                                        <ChevronUp size={16} />
                                                    </button>
                                                    <button
                                                        onClick={() => moveHeroItem(idx, idx + 1)}
                                                        disabled={idx === heroList.length - 1}
                                                        className="p-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 disabled:cursor-not-allowed rounded-lg text-slate-600"
                                                        title="Nach unten"
                                                    >
                                                        <ChevronDown size={16} />
                                                    </button>
                                                    <button
                                                        onClick={() => removeHeroItem(idx)}
                                                        className="p-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg"
                                                        title="Bild entfernen"
                                                    >
                                                        <Trash2 size={16} />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}

                                    <label className="border-2 border-dashed border-slate-300 rounded-xl flex flex-col items-center justify-center p-6 cursor-pointer hover:bg-slate-50 hover:border-indigo-400 hover:text-indigo-500 transition-all">
                                        <Plus size={28} className="text-slate-400 mb-1" />
                                        <span className="text-sm text-slate-500 font-medium">Bild hinzufügen</span>
                                        <input
                                            type="file"
                                            className="hidden"
                                            accept="image/*"
                                            multiple
                                            onChange={async (e) => {
                                                if (!e.target.files || e.target.files.length === 0) return;

                                                const formData = new FormData();
                                                Array.from(e.target.files).forEach(file => {
                                                    formData.append('preview', file);
                                                });

                                                try {
                                                    const res = await fetch('/api/upload', {
                                                        method: 'POST',
                                                        body: formData
                                                    });
                                                    const data = await res.json();
                                                    if (data.success && data.files && data.files.preview) {
                                                        const newItems = data.files.preview.map((f: any, i: number) => ({
                                                            url: f.path,
                                                            link_type: 'none',
                                                            link_target: null,
                                                            sort_order: heroList.length + i
                                                        }));
                                                        setShop({
                                                            ...shop,
                                                            hero_images: [...heroList, ...newItems].map((it, i) => ({ ...it, sort_order: i }))
                                                        });
                                                    }
                                                } catch (err) {
                                                    console.error(err);
                                                    alert('Fehler beim Hochladen.');
                                                }
                                            }}
                                        />
                                    </label>
                                </div>
                            );
                        })()}
                    </div>

                    {/* Custom Design-Template (nur Admin) */}
                    {isAdmin && (
                        <div className="bg-white p-6 rounded-lg shadow-sm border-2 border-indigo-200 mt-6 md:col-span-2">
                            <h2 className="text-lg font-semibold text-slate-800 mb-1 flex items-center gap-2">
                                <Layout className="w-5 h-5 text-indigo-600" />
                                Eigenes Design-Template
                                <span className="text-[10px] font-bold uppercase tracking-wider bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">Nur Admin</span>
                            </h2>
                            <p className="text-xs text-slate-500 mb-4">
                                Lade eine HTML-Datei mit Platzhaltern hoch, um das komplette Design des Online-Shops zu ersetzen (alle Seiten).
                                Ist das Template deaktiviert, leer oder fehlerhaft, greift automatisch das Standard-Design.
                            </p>

                            {/* Toggle Standard / Custom */}
                            <div className="flex items-center justify-between bg-slate-50 rounded-lg p-4 mb-4 border border-slate-200">
                                <div>
                                    <p className="font-bold text-slate-800 text-sm">{templateEnabled ? 'Custom Design aktiv' : 'Standard Design aktiv'}</p>
                                    <p className="text-xs text-slate-500">{templateEnabled ? 'Der Shop verwendet das eigene Template.' : 'Der Shop verwendet das Standard-Design.'}</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setTemplateEnabled(v => !v)}
                                    className={`relative w-14 h-8 rounded-full transition-colors flex-shrink-0 ${templateEnabled ? 'bg-indigo-600' : 'bg-slate-300'}`}
                                    title="Zwischen Standard- und Custom-Design umschalten"
                                >
                                    <span className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow transition-all ${templateEnabled ? 'left-7' : 'left-1'}`} />
                                </button>
                            </div>

                            {/* Paket-Upload (ZIP) */}
                            <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-4 mb-4">
                                <p className="text-sm font-bold text-slate-800 mb-1">ZIP-Paket hochladen</p>
                                <p className="text-xs text-slate-600 mb-3">
                                    Empfohlen: <span className="font-mono">index.html</span> + <span className="font-mono">assets/style.css</span> + Bilder/Fonts als ZIP.
                                    Optional dazu: <span className="font-mono">email.html</span> (Rahmen für alle Kunden-Mails) und
                                    <span className="font-mono"> invoice.json</span> (Design der Rechnung).
                                    Ebenfalls optional über den eigenen Mail-Look gestaltbar:
                                    <span className="font-mono"> email-message.html</span>,
                                    <span className="font-mono"> email-progress.html</span>,
                                    <span className="font-mono"> email-order-items.html</span> und
                                    <span className="font-mono"> email-order-totals.html</span>
                                    (fehlt eine Datei, gilt der Standard).
                                    Relative Pfade wie <span className="font-mono">assets/bild.png</span> werden automatisch aufgelöst.
                                    JavaScript wird nicht ausgeführt.
                                </p>
                                {(emailHtml.trim() || invoiceDesign.trim() || Object.keys(emailPartials).length > 0) && (
                                    <div className="flex flex-wrap gap-2 mb-3">
                                        {emailHtml.trim() && (
                                            <span className="inline-flex items-center text-[11px] font-bold bg-emerald-100 text-emerald-700 rounded-full px-2 py-1">
                                                ✓ E-Mail-Rahmen aktiv
                                            </span>
                                        )}
                                        {Object.keys(emailPartials).length > 0 && (
                                            <span className="inline-flex items-center text-[11px] font-bold bg-emerald-100 text-emerald-700 rounded-full px-2 py-1">
                                                ✓ {Object.keys(emailPartials).length} Mail-Baustein(e) aktiv
                                            </span>
                                        )}
                                        {invoiceDesign.trim() && (
                                            <span className="inline-flex items-center text-[11px] font-bold bg-emerald-100 text-emerald-700 rounded-full px-2 py-1">
                                                ✓ Rechnungs-Design aktiv
                                            </span>
                                        )}
                                    </div>
                                )}
                                <div className="flex flex-wrap gap-3">
                                    <label className={`cursor-pointer text-white px-4 py-2 rounded-lg transition-colors flex items-center text-sm font-bold ${zipUploading ? 'bg-indigo-400' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
                                        <Upload size={16} className="mr-2" />
                                        {zipUploading ? 'Wird hochgeladen...' : 'ZIP-Paket wählen'}
                                        <input
                                            type="file"
                                            className="hidden"
                                            accept=".zip,application/zip"
                                            disabled={zipUploading}
                                            onChange={(e) => {
                                                const file = e.target.files?.[0];
                                                if (file) uploadTemplateZip(file);
                                                e.target.value = '';
                                            }}
                                        />
                                    </label>
                                    <a
                                        href={`/api/shop-management/${shopId}/template/standard.zip`}
                                        className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center text-sm font-medium"
                                    >
                                        <Download size={16} className="mr-2" />
                                        Standard-Vorlage herunterladen
                                    </a>
                                    <a
                                        href={`/api/shop-management/${shopId}/template/test-invoice.pdf`}
                                        className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center text-sm font-medium"
                                    >
                                        <Download size={16} className="mr-2" />
                                        Test-Rechnung (PDF)
                                    </a>
                                </div>

                                <div className="mt-3 pt-3 border-t border-indigo-200">
                                    <p className="text-xs font-bold text-slate-700 mb-2">Test-Mail (nutzt die gespeicherten Custom-Vorlagen)</p>
                                    <div className="flex flex-wrap gap-2">
                                        <select
                                            value={testEmailType}
                                            onChange={(e) => setTestEmailType(e.target.value)}
                                            className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                                        >
                                            {TEST_MAIL_TYPES.map(t => (
                                                <option key={t.value} value={t.value}>{t.label}</option>
                                            ))}
                                        </select>
                                        <input
                                            type="email"
                                            value={testEmailTo}
                                            onChange={(e) => setTestEmailTo(e.target.value)}
                                            placeholder="empfaenger@beispiel.de"
                                            className="flex-1 min-w-[220px] border border-slate-300 rounded-lg px-3 py-2 text-sm"
                                        />
                                        <button
                                            type="button"
                                            onClick={sendTestEmail}
                                            disabled={testEmailSending}
                                            className={`text-white px-4 py-2 rounded-lg text-sm font-bold ${testEmailSending ? 'bg-slate-400' : 'bg-indigo-600 hover:bg-indigo-700'}`}
                                        >
                                            {testEmailSending ? 'Sendet...' : 'Test-Mail senden'}
                                        </button>
                                    </div>
                                    {testEmailMsg && (
                                        <p className={`text-xs mt-2 ${testEmailMsg.type === 'ok' ? 'text-emerald-600' : 'text-red-600'}`}>
                                            {testEmailMsg.text}
                                        </p>
                                    )}
                                </div>

                                {templateFiles.length > 0 && (
                                    <div className="mt-3 pt-3 border-t border-indigo-200">
                                        <div className="flex items-center justify-between mb-2">
                                            <p className="text-xs font-bold text-slate-700">Paket-Inhalt ({templateFiles.length} Dateien)</p>
                                            <button
                                                type="button"
                                                onClick={deleteTemplatePackage}
                                                className="text-xs font-bold text-red-600 hover:text-red-700 flex items-center"
                                            >
                                                <Trash2 size={13} className="mr-1" />
                                                Paket löschen
                                            </button>
                                        </div>
                                        <div className="max-h-32 overflow-y-auto space-y-1">
                                            {templateFiles.map(f => (
                                                <div key={f.path} className="flex items-center justify-between text-[11px] font-mono text-slate-600 bg-white rounded px-2 py-1">
                                                    <span className="truncate">{f.path}</span>
                                                    <span className="text-slate-400 ml-2 flex-shrink-0">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Einzeldatei + Beispiel */}
                            <div className="flex flex-wrap gap-3 mb-3">
                                <label className="cursor-pointer bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center text-sm font-medium">
                                    <ImageIcon size={16} className="mr-2" />
                                    Einzelne HTML-Datei
                                    <input
                                        type="file"
                                        className="hidden"
                                        accept=".html,.htm,text/html"
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            if (!file) return;
                                            const reader = new FileReader();
                                            reader.onload = () => setTemplateHtml(String(reader.result || ''));
                                            reader.onerror = () => alert('Datei konnte nicht gelesen werden.');
                                            reader.readAsText(file);
                                            e.target.value = '';
                                        }}
                                    />
                                </label>
                                <button
                                    type="button"
                                    onClick={() => setTemplateHtml(SAMPLE_TEMPLATE)}
                                    className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg hover:bg-slate-50 transition-colors flex items-center text-sm font-medium"
                                >
                                    <FileText size={16} className="mr-2" />
                                    Beispiel einfügen
                                </button>
                                {templateHtml && (
                                    <button
                                        type="button"
                                        onClick={() => { if (confirm('Template-Inhalt wirklich leeren?')) setTemplateHtml(''); }}
                                        className="bg-white border border-red-200 text-red-600 px-4 py-2 rounded-lg hover:bg-red-50 transition-colors flex items-center text-sm font-medium"
                                    >
                                        <Trash2 size={16} className="mr-2" />
                                        Leeren
                                    </button>
                                )}
                            </div>

                            {/* Editor */}
                            <textarea
                                value={templateHtml}
                                onChange={(e) => setTemplateHtml(e.target.value)}
                                spellCheck={false}
                                placeholder="<!DOCTYPE html> ... <template data-page=&quot;layout&quot;> ... </template>"
                                className="w-full h-80 border border-slate-300 rounded-lg p-3 font-mono text-xs leading-relaxed bg-slate-50 focus:bg-white focus:border-indigo-400 outline-none"
                            />

                            {/* Platzhalter-Doku */}
                            <details className="mt-3 bg-slate-50 rounded-lg border border-slate-200 p-3">
                                <summary className="cursor-pointer text-sm font-bold text-slate-700">Verfügbare Platzhalter &amp; Seiten-Blöcke</summary>
                                <div className="mt-3 space-y-3 text-xs text-slate-600">
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Seiten-Blöcke (&lt;template data-page="…"&gt;)</p>
                                        <p className="font-mono">layout (Rahmen mit {`{{content}}`}) · home · category · product · cart · checkout · content</p>
                                        <p className="italic text-slate-500 mt-1">Ohne Blöcke wird die ganze Datei als Layout verwendet.</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Werte</p>
                                        <p className="font-mono">{`{{shop_name}} {{logo_url}} {{footer_logo_url}} {{primary_color}} {{secondary_color}} {{shop_url}} {{asset_base}} {{year}} {{cart_count}}`}</p>
                                        <p className="font-mono">{`{{welcome_text}} {{contact_phone}} {{contact_email}} {{contact_address}} {{opening_hours}}`}</p>
                                        <p className="font-mono">{`{{social_instagram}} {{social_tiktok}} {{social_whatsapp}}`}</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Standard-Inhalt &amp; Widgets</p>
                                        <p className="font-mono">{`{{content}}`} – Standard-Inhalt der Seite (inkl. Warenkorb/Checkout-Logik)</p>
                                        <p className="font-mono">{`{{widget:products}}`} – fertiges Produktraster</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Listen &amp; Bedingungen</p>
                                        <p className="font-mono">{`{{#products}}…{{/products}}`} (Felder: name, price, url, image, product_number)</p>
                                        <p className="font-mono">{`{{#categories}}…{{/categories}}`} (Felder: name, url)</p>
                                        <p className="font-mono">{`{{#cart_items}}…{{/cart_items}}`} (Felder: name, price, quantity, image, size, color)</p>
                                        <p className="font-mono">{`{{^logo_url}}…{{/logo_url}}`} – wird angezeigt, wenn der Wert leer ist</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Format-Notation</p>
                                        <p className="font-mono">{`{{key}}`} = HTML-sicher (escaped) · {`{{{key}}}`} = Roh-HTML erlaubt</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Bilder &amp; Dateien aus dem ZIP-Paket</p>
                                        <p className="font-mono">{`<img src="assets/logo.png">`} – relative Pfade werden automatisch aufgelöst</p>
                                        <p className="font-mono">{`<link rel="stylesheet" href="assets/style.css">`} – wird eingebunden</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Kunden-Mails (<span className="font-mono">email.html</span>)</p>
                                        <p>Eine <span className="font-mono">email.html</span> im ZIP wird als Rahmen um alle Kunden-Mails gelegt (Bestellbestätigung, Versand, Abholbereit, Zahlungserinnerung).</p>
                                        <p className="font-mono mt-1">{`{{content}}`} – Inhalt der jeweiligen Mail (muss erhalten bleiben!)</p>
                                        <p className="font-mono">{`{{logo_html}} {{shop_name}} {{customer_name}} {{order_number}} {{subject}} {{year}}`}</p>
                                        <p className="font-mono">{`{{primary_color}} {{secondary_color}} {{logo_url}} {{email_logo_url}} {{footer_text}}`}</p>
                                        <p className="font-mono">{`{{order_items_html}}`} – Artikeltabelle mit Bild, Variante, Menge, Preisen (nur Bestell-Mails)</p>
                                        <p className="font-mono">{`{{order_totals_html}}`} – Summenübersicht (nur Bestell-Mails)</p>
                                        <p className="font-mono">{`{{order_progress_html}}`} – Fortschrittsanzeige aus dem Bestellstatus: Versand/Abholung getrennt, Zahlung separat (nur Bestell-Mails; in Kontakt-Mails leer)</p>
                                        <p className="italic text-slate-500 mt-1">Nutzt die Vorlage diese Platzhalter, entfallen die Angaben im Standard-Inhalt (keine Dopplung).</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Rechnung (<span className="font-mono">invoice.json</span>)</p>
                                        <p>Eine <span className="font-mono">invoice.json</span> im ZIP passt das Rechnungs-Layout an. Alle Felder optional.</p>
                                        <p className="font-mono mt-1">logo_url · logo_width_mm · primary_color · muted_color · text_color · font_size_title · font_size_footer</p>
                                        <p className="font-mono">background_color · background_image · font_family (helvetica/times/courier)</p>
                                        <p className="font-mono">font_file · font_file_bold (eigene .ttf aus dem ZIP, z.B. assets/fonts/Inter-Regular.ttf)</p>
                                        <p className="font-mono">title_font_file · title_font_family (Display-Schrift nur für den Rechnungstitel, z.B. assets/fonts/Anton-Regular.ttf; .ttf erforderlich)</p>
                                        <p className="font-mono">header_company_name · intro_text · payment_note · footer_note · footer_website</p>
                                        <p className="font-mono">bank_account_holder (Kontoinhaber, erscheint über der IBAN)</p>
                                        <p className="mt-1 text-slate-500">„Test-Rechnung (PDF)" zeigt sofort das aktuelle Design.</p>
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-800 mb-1">Aktionen (Buttons/Links)</p>
                                        <p className="font-mono">data-shop-action="open-cart" · "open-search"</p>
                                    </div>
                                </div>
                            </details>

                            {/* Speichern */}
                            <div className="flex items-center gap-3 mt-4">
                                <button
                                    type="button"
                                    onClick={saveTemplate}
                                    disabled={templateSaving || (templateEnabled && !templateHtml.trim())}
                                    className="bg-indigo-600 text-white px-5 py-2.5 rounded-lg font-bold hover:bg-indigo-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center"
                                >
                                    <Save size={16} className="mr-2" />
                                    {templateSaving ? 'Speichern...' : 'Template speichern'}
                                </button>
                                {templateMsg && (
                                    <span className={`text-sm font-bold ${templateMsg.includes('✓') ? 'text-green-600' : 'text-red-600'}`}>{templateMsg}</span>
                                )}
                                {templateEnabled && !templateHtml.trim() && (
                                    <span className="text-xs text-amber-600">Bitte zuerst ein Template einfügen oder das Custom-Design deaktivieren.</span>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'categories' && (
                <div>
                    <div ref={categoryFormRef} className="mb-6 bg-slate-50 p-6 rounded-xl border border-slate-200">
                        <h4 className="font-bold text-slate-800 mb-4">{editingCategoryId ? 'Kategorie bearbeiten' : 'Neue Kategorie erstellen'}</h4>
                        <div className="flex space-x-4 items-end">
                            <div className="flex-1 space-y-2">
                             <input 
                                type="text" 
                                placeholder="Neue Kategorie Name"
                                className="w-full border border-slate-300 rounded-lg p-2"
                                value={newCategory.name}
                                onChange={(e) => setNewCategory({ ...newCategory, name: e.target.value })}
                            />
                            <div className="flex gap-2">
                                <select
                                    className="flex-1 border border-slate-300 rounded-lg p-2 text-sm text-slate-600"
                                    value={newCategory.parent_id}
                                    onChange={(e) => setNewCategory({ ...newCategory, parent_id: e.target.value })}
                                >
                                    <option value="">Keine Überkategorie (Hauptkategorie)</option>
                                    {categories.filter(c => !c.parent_id).map(c => (
                                        <option key={c.id} value={c.id}>{c.name}</option>
                                    ))}
                                </select>
                                <label className="flex-1 cursor-pointer border border-slate-300 rounded-lg p-2 text-sm text-slate-600 hover:bg-slate-50 flex items-center justify-center truncate relative">
                                    {newCategory.image_url ? (
                                        <>
                                            <ImageIcon size={14} className="mr-2 text-green-500" />
                                            <span className="truncate max-w-[100px]">Bild ausgewählt</span>
                                            <button 
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    setNewCategory({ ...newCategory, image_url: '' });
                                                }}
                                                className="absolute right-1 top-1.5 p-0.5 bg-white rounded-full text-red-500 shadow-sm"
                                            >
                                                <X size={12} />
                                            </button>
                                        </>
                                    ) : (
                                        <>
                                            <ImageIcon size={14} className="mr-2" /> Bild (optional)
                                        </>
                                    )}
                                    <input 
                                        type="file" 
                                        className="hidden" 
                                        accept="image/*"
                                        onChange={async (e) => {
                                            const file = e.target.files?.[0];
                                            if (!file) return;
                                            const formData = new FormData();
                                            formData.append('preview', file);
                                            try {
                                                const res = await fetch('/api/upload', { method: 'POST', body: formData });
                                                const data = await res.json();
                                                if (data.success && data.files?.preview?.[0]) {
                                                    const url = data.files.preview[0].thumbnail || data.files.preview[0].path;
                                                    setNewCategory({ ...newCategory, image_url: url });
                                                }
                                            } catch (err) { console.error(err); }
                                        }}
                                    />
                                </label>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <input
                                    type="password"
                                    autoComplete="new-password"
                                    placeholder={editingCategoryId ? 'Neues Passwort (leer lassen = unverändert)' : 'Passwort (optional)'}
                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm"
                                    value={newCategory.password}
                                    onChange={(e) => setNewCategory({ ...newCategory, password: e.target.value })}
                                />
                                {editingCategoryId && categories.find(c => c.id === editingCategoryId)?.is_password_protected && (
                                    <label className="flex items-center gap-2 text-sm text-slate-600">
                                        <input
                                            type="checkbox"
                                            checked={newCategory.remove_password}
                                            onChange={(e) => setNewCategory({ ...newCategory, remove_password: e.target.checked })}
                                        />
                                        Passwortschutz entfernen
                                    </label>
                                )}
                                <label className="flex items-center gap-2 text-sm text-slate-600">
                                    <input
                                        type="checkbox"
                                        checked={newCategory.is_hidden}
                                        onChange={(e) => setNewCategory({ ...newCategory, is_hidden: e.target.checked })}
                                    />
                                    In der Navigation verbergen (nur per Direktlink erreichbar)
                                </label>
                            </div>
                        </div>
                        <div className="flex gap-2">
                            <button onClick={handleSaveCategory} disabled={isShopOperator && !canEditCategories} className="bg-slate-800 text-white px-4 py-2 h-10 rounded-lg hover:bg-slate-700 mb-0.5 disabled:opacity-50 disabled:cursor-not-allowed">
                                {editingCategoryId ? 'Speichern' : 'Hinzufügen'}
                            </button>
                            {editingCategoryId && (
                                <button 
                                    onClick={() => {
                                        setEditingCategoryId(null);
                                        setNewCategory({ name: '', slug: '', parent_id: '', image_url: '', password: '', remove_password: false, is_hidden: false });
                                    }} 
                                    className="bg-slate-100 text-slate-600 px-4 py-2 h-10 rounded-lg hover:bg-slate-200 mb-0.5"
                                >
                                    Abbrechen
                                </button>
                            )}
                        </div>
                    </div>
                </div>
                    
                    <div className="space-y-2">
                        {categories.length === 0 ? (
                            <p className="text-slate-500 italic">Keine Kategorien vorhanden.</p>
                        ) : (
                            // Render hierarchically
                            categories
                              .filter(c => !c.parent_id)
                              .slice()
                              .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
                              .map(cat => (
                                <div key={cat.id} className="space-y-2">
                                    <div
                                        className={`flex items-center justify-between p-4 bg-slate-50 rounded-lg border border-slate-200 ${draggingCategory?.id === cat.id ? 'opacity-60' : ''}`}
                                        draggable
                                        onDragStart={handleCategoryDragStart(cat)}
                                        onDragOver={handleCategoryDragOver}
                                        onDrop={handleCategoryDrop(cat)}
                                        onDragEnd={handleCategoryDragEnd}
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <GripVertical size={18} className="text-slate-300 shrink-0" />
                                            <span className="font-bold text-slate-800 truncate">{cat.name}</span>
                                            {cat.is_password_protected && <Lock size={14} className="shrink-0 text-amber-600" aria-label="Passwortgeschützt" />}
                                            {cat.is_hidden && <EyeOff size={14} className="shrink-0 text-slate-400" aria-label="In Navigation ausgeblendet" />}
                                        </div>
                                        <div className="flex items-center space-x-2">
                                            <span className="text-xs text-slate-400 font-mono bg-white px-2 py-1 rounded border border-slate-200">/{cat.slug}</span>
                                            <button 
                                                onClick={() => handleCopyCategoryLink(cat.slug)}
                                                className="text-slate-400 hover:text-slate-700 p-1"
                                                title="Kategorie-Link kopieren"
                                            >
                                                <Copy size={18} />
                                            </button>
                                            <button 
                                                onClick={() => {
                                                    setEditingCategoryId(cat.id);
                                                    setNewCategory({ name: cat.name, slug: cat.slug, parent_id: cat.parent_id || '', image_url: cat.image_url || '', password: '', remove_password: false, is_hidden: !!cat.is_hidden });
                                                    categoryFormRef.current?.scrollIntoView({ behavior: 'smooth' });
                                                }} 
                                                disabled={isShopOperator && !canEditCategories}
                                                className="text-slate-400 hover:text-blue-600 p-1 disabled:opacity-30 disabled:cursor-not-allowed"
                                            >
                                                <Edit2 size={18} />
                                            </button>
                                            <button onClick={() => handleDeleteCategory(cat.id)} disabled={isShopOperator && !canEditCategories} className="text-slate-400 hover:text-red-600 p-1 disabled:opacity-30 disabled:cursor-not-allowed">
                                                <Trash2 size={18} />
                                            </button>
                                        </div>
                                    </div>
                                    {/* Subcategories */}
                                    <div className="pl-8 space-y-2 border-l-2 border-slate-100 ml-4">
                                        {categories
                                          .filter(sub => sub.parent_id === cat.id)
                                          .slice()
                                          .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
                                          .map(sub => (
                                             <div
                                                key={sub.id}
                                                className={`flex items-center justify-between p-3 bg-white rounded-lg border border-slate-100 shadow-sm ${draggingCategory?.id === sub.id ? 'opacity-60' : ''}`}
                                                draggable
                                                onDragStart={handleCategoryDragStart(sub)}
                                                onDragOver={handleCategoryDragOver}
                                                onDrop={handleCategoryDrop(sub)}
                                                onDragEnd={handleCategoryDragEnd}
                                             >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <GripVertical size={16} className="text-slate-200 shrink-0" />
                                                    {sub.image_url ? (
                                                        <img src={sub.image_url} alt="" className="w-8 h-8 rounded object-cover border border-slate-100" loading="lazy" decoding="async" />
                                                    ) : <div className="w-8 h-8 bg-slate-50 rounded border border-slate-100" />}
                                                    <span className="font-medium text-slate-600 truncate">{sub.name}</span>
                                                    {sub.is_password_protected && <Lock size={13} className="shrink-0 text-amber-600" aria-label="Passwortgeschützt" />}
                                                    {sub.is_hidden && <EyeOff size={13} className="shrink-0 text-slate-400" aria-label="In Navigation ausgeblendet" />}
                                                </div>
                                                <div className="flex items-center space-x-2">
                                                    <span className="text-xs text-slate-400 font-mono bg-slate-50 px-2 py-0.5 rounded">/{sub.slug}</span>
                                                    <button 
                                                        onClick={() => handleCopyCategoryLink(sub.slug)}
                                                        className="text-slate-300 hover:text-slate-700 p-1"
                                                        title="Kategorie-Link kopieren"
                                                    >
                                                        <Copy size={16} />
                                                    </button>
                                                    <button 
                                                        onClick={() => {
                                                            setEditingCategoryId(sub.id);
                                                            setNewCategory({ name: sub.name, slug: sub.slug, parent_id: sub.parent_id || '', image_url: sub.image_url || '', password: '', remove_password: false, is_hidden: !!sub.is_hidden });
                                                            categoryFormRef.current?.scrollIntoView({ behavior: 'smooth' });
                                                        }} 
                                                        disabled={isShopOperator && !canEditCategories}
                                                        className="text-slate-300 hover:text-blue-600 p-1 disabled:opacity-30 disabled:cursor-not-allowed"
                                                    >
                                                        <Edit2 size={16} />
                                                    </button>
                                                    <button onClick={() => handleDeleteCategory(sub.id)} disabled={isShopOperator && !canEditCategories} className="text-slate-300 hover:text-red-600 p-1 disabled:opacity-30 disabled:cursor-not-allowed">
                                                        <Trash2 size={16} />
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'products' && (
                <div>
                    <div className="flex justify-between items-center mb-6">
                        <h3 className="font-bold text-lg">Shop Produkte ({shopProducts.length})</h3>
                        <div className="flex gap-2">
                            <button onClick={() => setShowImportModal(true)} disabled={isShopOperator && !canEditProducts} className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg flex items-center hover:bg-slate-50 transition-colors font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                                <ExternalLink size={16} className="mr-2" /> Importieren
                            </button>
                            <button onClick={() => setShowProductModal(true)} disabled={isShopOperator && !canEditProducts} className="bg-red-600 text-white px-4 py-2 rounded-lg flex items-center hover:bg-red-700 font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                                <Plus size={16} className="mr-2" /> Produkt hinzufügen
                            </button>
                        </div>
                    </div>

                    <p className="text-xs text-slate-500 mb-4 flex items-center gap-1">
                        <Star size={12} className="text-amber-400" /> = Auf Startseite anzeigen
                        <span className="mx-2">•</span>
                        <GripVertical size={12} /> = Drag & Drop zum Sortieren der Reihenfolge
                    </p>

                    <div className="space-y-4">
                        {shopProducts.slice().sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)).map(sp => {
                            const isFeatured = !!sp.is_featured;
                            return (
                            <div
                                key={sp.id}
                                draggable
                                onDragStart={handleProductDragStart(sp.id)}
                                onDragOver={handleProductDragOver}
                                onDrop={handleProductDrop(sp.id)}
                                onDragEnd={handleProductDragEnd}
                                className={`bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between ${draggingProduct === sp.id ? 'opacity-50' : ''}`}
                            >
                                <div className="flex items-center space-x-4">
                                    <GripVertical size={18} className="text-slate-300 cursor-grab active:cursor-grabbing shrink-0" />
                                    <button
                                        onClick={() => toggleFeatured(sp.id, isFeatured)}
                                        disabled={isShopOperator && !canEditProducts}
                                        title={isFeatured ? 'Auf Startseite angezeigt' : 'Auf Startseite anzeigen'}
                                        className={`shrink-0 ${isFeatured ? 'text-amber-400' : 'text-slate-300 hover:text-amber-300'} disabled:opacity-30 disabled:cursor-not-allowed`}
                                    >
                                        <Star size={18} fill={isFeatured ? 'currentColor' : 'none'} />
                                    </button>
                                    <div className="h-12 w-12 bg-slate-100 rounded flex items-center justify-center">
                                        <ImageIcon size={20} className="text-slate-400" />
                                    </div>
                                    <div>
                                        <h4 className={`font-bold ${(sp.is_active === false || sp.is_active === 0) ? 'text-slate-400' : 'text-slate-800'}`}>
                                            {sp.product_name}
                                            {isFeatured && (
                                                <span className="ml-2 text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-bold uppercase">
                                                    Startseite
                                                </span>
                                            )}
                                            {(sp.is_active === false || sp.is_active === 0) && (
                                                <span className="ml-2 text-[10px] bg-red-100 text-red-600 px-1.5 py-0.5 rounded font-bold uppercase">
                                                    Inaktiv
                                                </span>
                                            )}
                                        </h4>
                                        <div className="flex items-center space-x-2">
                                            <p className="text-xs text-slate-500">{sp.product_number}</p>
                                            {sp.weight > 0 && (
                                                <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-medium">
                                                    {sp.weight.toFixed(3)} kg
                                                </span>
                                            )}
                                            {(sp.stock_enabled === 1 || sp.stock_enabled === true) ? (
                                                <>
                                                    <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-bold">
                                                        Gesamt: {Math.max(0, Number(sp.stock_quantity) || 0)}
                                                    </span>
                                                    <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-bold">
                                                        Verkauft: {Math.max(0, Number((sp as any).stock_sold) || 0)}
                                                    </span>
                                                    {Number((sp as any).stock_reserved) > 0 && (
                                                        <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-bold">
                                                            Reserviert: {Math.max(0, Number((sp as any).stock_reserved) || 0)}
                                                        </span>
                                                    )}
                                                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${(sp as any).available === false ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                                                        Verfügbar: {Math.max(0, Number((sp as any).stock_available) || 0)}
                                                    </span>
                                                </>
                                            ) : (
                                                <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded font-medium">
                                                    Bestand: aus
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center space-x-6">
                                    <select 
                                        className="border border-slate-300 rounded p-1 text-sm max-w-[150px] disabled:bg-slate-50 disabled:text-slate-400"
                                        value={sp.category_id || ''}
                                        onChange={(e) => handleUpdateProduct(sp.id, { category_id: e.target.value || null })}
                                        disabled={isShopOperator && !canEditProducts}
                                    >
                                        <option value="">Keine Kategorie</option>
                                        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                    </select>
                                    
                                    <div className="flex items-center border border-slate-300 rounded px-2 py-1 bg-white">
                                        <span className="text-slate-400 text-sm mr-1">€</span>
                                        <input 
                                            type="number" 
                                            className="w-16 text-sm outline-none disabled:bg-slate-50"
                                            value={sp.price || ''}
                                            placeholder="0.00"
                                            onChange={(e) => handleUpdateProduct(sp.id, { price: parseFloat(e.target.value) })}
                                            disabled={isShopOperator && !canEditProducts}
                                        />
                                    </div>

                                    <button onClick={() => setEditorAssignment(sp)} disabled={isShopOperator && !canEditProducts} className="text-slate-400 hover:text-blue-600 disabled:opacity-30 disabled:cursor-not-allowed">
                                        <Edit2 size={18} />
                                    </button>
                                    <button
                                        onClick={() => handleDuplicateProduct(sp)}
                                        disabled={isDuplicating === sp.id || (isShopOperator && !canEditProducts)}
                                        className={`text-slate-400 hover:text-slate-700 disabled:opacity-30 disabled:cursor-not-allowed ${isDuplicating === sp.id ? 'animate-spin' : ''}`}
                                        title="Duplizieren (ohne Druckdaten)"
                                    >
                                        {isDuplicating === sp.id ? <RefreshCw size={18} /> : <Copy size={18} />}
                                    </button>
                                    <button onClick={() => handleRemoveProduct(sp.id)} disabled={isShopOperator && !canEditProducts} className="text-slate-400 hover:text-red-600 disabled:opacity-30 disabled:cursor-not-allowed">
                                        <Trash2 size={18} />
                                    </button>
                                </div>
                            </div>
                            );
                        })}
                        {shopProducts.length === 0 && <p className="text-center text-slate-500 py-8">Keine Produkte im Shop.</p>}
                    </div>
                </div>
            )}

            {activeTab === 'customers' && (
                <div>
                    <div className="flex justify-between items-center mb-6">
                        <h3 className="font-bold text-lg">Registrierte Kunden ({shopCustomers.length})</h3>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="border-b border-slate-100 text-slate-400 text-xs uppercase tracking-widest">
                                    <th className="py-4 px-4 font-bold">Nr.</th>
                                    <th className="py-4 px-4 font-bold">Kunde</th>
                                    <th className="py-4 px-4 font-bold">Unternehmen</th>
                                    <th className="py-4 px-4 font-bold">Kontakt</th>
                                    <th className="py-4 px-4 font-bold">Adresse</th>
                                    <th className="py-4 px-4 font-bold">Registriert am</th>
                                    <th className="py-4 px-4 font-bold">Aktionen</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {shopCustomers.map(customer => (
                                    <tr key={customer.id} className={`hover:bg-slate-50 transition-colors cursor-pointer ${customer.is_blocked ? 'bg-red-50 hover:bg-red-100' : ''}`} onClick={() => setSelectedCustomer(customer)}>
                                        <td className="py-4 px-4">
                                            <span className="font-mono text-xs font-bold bg-slate-100 px-2 py-1 rounded text-slate-600">
                                                {customer.customer_number || '-'}
                                            </span>
                                        </td>
                                        <td className="py-4 px-4">
                                            <div className="flex items-center space-x-3">
                                                <div className={`w-10 h-10 rounded-full flex items-center justify-center ${customer.is_blocked ? 'bg-red-200 text-red-600' : 'bg-slate-100 text-slate-400'}`}>
                                                    {customer.is_blocked ? <Lock size={20} /> : <User size={20} />}
                                                </div>
                                                <div>
                                                    <p className={`font-bold ${customer.is_blocked ? 'text-red-800' : 'text-slate-800'}`}>
                                        {customer.first_name} {customer.last_name}
                                        {!!customer.is_blocked && <span className="ml-2 text-[10px] bg-red-600 text-white px-1.5 py-0.5 rounded uppercase">Gesperrt</span>}
                                    </p>
                                                    <p className="text-xs text-slate-500">{customer.email}</p>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="py-4 px-4">
                                            {customer.company ? (
                                                <div className="flex items-center text-slate-600">
                                                    <Building size={14} className="mr-2 opacity-50" />
                                                    <span className="text-sm">{customer.company}</span>
                                                </div>
                                            ) : <span className="text-slate-300 italic text-xs">-</span>}
                                        </td>
                                        <td className="py-4 px-4">
                                            <div className="space-y-1">
                                                <div className="flex items-center text-slate-600">
                                                    <Mail size={14} className="mr-2 opacity-50" />
                                                    <span className="text-sm">{customer.email}</span>
                                                </div>
                                                {customer.phone && (
                                                    <div className="flex items-center text-slate-600">
                                                        <Phone size={14} className="mr-2 opacity-50" />
                                                        <span className="text-sm">{customer.phone}</span>
                                                    </div>
                                                )}
                                            </div>
                                        </td>
                                        <td className="py-4 px-4">
                                            {customer.street ? (
                                                <div className="flex items-start text-slate-600">
                                                    <MapPin size={14} className="mr-2 mt-1 opacity-50" />
                                                    <div className="text-sm">
                                                        <p>{customer.street}</p>
                                                        <p>{customer.zip} {customer.city}</p>
                                                    </div>
                                                </div>
                                            ) : <span className="text-slate-300 italic text-xs">-</span>}
                                        </td>
                                        <td className="py-4 px-4">
                                            <div className="flex items-center text-slate-400 text-xs">
                                                <Calendar size={14} className="mr-2 opacity-50" />
                                                {new Date(customer.created_at).toLocaleDateString('de-DE')}
                                            </div>
                                        </td>
                                        <td className="py-4 px-4" onClick={(e) => e.stopPropagation()}>
                                            <div className="flex space-x-2">
                                                <button 
                                                    onClick={() => handleToggleBlockCustomer(customer.id, !!customer.is_blocked)}
                                                    className={`p-2 rounded-lg transition-colors ${customer.is_blocked ? 'text-green-600 hover:bg-green-50' : 'text-slate-400 hover:text-red-600 hover:bg-red-50'}`}
                                                    title={customer.is_blocked ? "Entsperren" : "Sperren"}
                                                >
                                                    {customer.is_blocked ? <Unlock size={18} /> : <Lock size={18} />}
                                                </button>
                                                <button 
                                                    onClick={() => handleDeleteCustomer(customer.id)} 
                                                    className="text-slate-300 hover:text-red-600 transition-colors p-2 rounded-lg hover:bg-red-50"
                                                    title="Kunde löschen"
                                                >
                                                    <Trash2 size={18} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {shopCustomers.length === 0 && (
                            <div className="py-20 text-center">
                                <Users size={40} className="mx-auto text-slate-200 mb-4" />
                                <p className="text-slate-400 italic">Noch keine Kunden registriert.</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'orders' && (
                <div>
                    <div className="flex justify-between items-center mb-6">
                        <h3 className="font-bold text-lg">Shop Bestellungen ({shopOrders.length})</h3>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="border-b border-slate-100 text-slate-400 text-xs uppercase tracking-widest">
                                    <th className="py-4 px-4 font-bold">Bestellung</th>
                                    <th className="py-4 px-4 font-bold">Kunde</th>
                                    <th className="py-4 px-4 font-bold">Status</th>
                                    <th className="py-4 px-4 font-bold">Zahlstatus</th>
                                    <th className="py-4 px-4 font-bold">Versand</th>
                                    <th className="py-4 px-4 font-bold">Betrag</th>
                                    <th className="py-4 px-4 font-bold">Datum</th>
                                    <th className="py-4 px-4 font-bold">Aktionen</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {shopOrders.map(order => {
                                    const isPickupOrder = String(order.shipping_method || 'dhl').toLowerCase() === 'pickup';
                                    const isPickupReady = order.pickup_status === 'ready';
                                    return (
                                    <tr key={order.id} className={`hover:bg-slate-50 transition-colors ${isPickupReady ? 'bg-green-50/30' : ''}`}>
                                        <td className="py-4 px-4 font-bold text-slate-800">
                                            #{order.order_number}
                                        </td>
                                        <td className="py-4 px-4">
                                            <div className="text-sm font-medium text-slate-700">{order.customer_name}</div>
                                            <div className="text-xs text-slate-400">{order.customer_email}</div>
                                        </td>
                                        <td className="py-4 px-4">
                                            <select 
                                                value={order.status} 
                                                onChange={(e) => handleUpdateOrderStatus(order.id, e.target.value)}
                                                className={`px-2 py-1 rounded text-[10px] font-black uppercase outline-none cursor-pointer border-transparent hover:border-slate-200 transition-all ${
                                                    order.status === 'active' ? 'bg-blue-50 text-blue-600' : 
                                                    order.status === 'pending_payment' ? 'bg-yellow-50 text-yellow-600' :
                                                    order.status === 'shipped' ? 'bg-green-50 text-green-600' :
                                                    'bg-slate-100 text-slate-600'
                                                }`}
                                            >
                                                <option value="active">In Bearbeitung</option>
                                                <option value="pending_payment">Zahlung ausstehend</option>
                                                <option value="shipped">Versendet</option>
                                                <option value="cancelled">Storniert</option>
                                            </select>
                                        </td>
                                        <td className="py-4 px-4">
                                            <select 
                                                value={order.payment_status === 'pending' ? 'open' : (order.payment_status || 'open')} 
                                                onChange={(e) => handleUpdateOrderPaymentStatus(order.id, e.target.value)}
                                                className={`px-2 py-1 rounded text-[10px] font-black uppercase outline-none cursor-pointer border-transparent hover:border-slate-200 transition-all ${
                                                    order.payment_status === 'paid' ? 'bg-green-50 text-green-600' : 
                                                    'bg-yellow-50 text-yellow-600'
                                                }`}
                                            >
                                                <option value="open">Offen</option>
                                                <option value="paid">Komplett bezahlt</option>
                                            </select>
                                        </td>
                                        <td className="py-4 px-4">
                                            {isPickupOrder ? (
                                                <div className="space-y-1">
                                                    <span className={`inline-flex items-center px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider ${
                                                        isPickupReady ? 'bg-green-100 text-green-800' : 'bg-orange-100 text-orange-800'
                                                    }`}>
                                                        <MapPin size={10} className="mr-1" />
                                                        {isPickupReady ? 'ABHOLBEREIT' : 'ABHOLUNG'}
                                                    </span>
                                                    {order.pickup_code && (
                                                        <div className="text-[10px] font-mono text-slate-600 font-bold">
                                                            {order.pickup_code}
                                                        </div>
                                                    )}
                                                    {order.pickup_compartment && (
                                                        <div className="text-[10px] text-slate-500 font-bold">
                                                            {order.pickup_compartment}
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="inline-flex items-center px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-blue-100 text-blue-800">
                                                    <Truck size={10} className="mr-1" />
                                                    DHL
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-4 px-4 font-bold text-slate-800">
                                            {order.total_amount?.toFixed(2).replace('.', ',')} €
                                        </td>
                                        <td className="py-4 px-4 text-xs text-slate-500">
                                            {new Date(order.created_at).toLocaleDateString('de-DE')}
                                        </td>
                                        <td className="py-4 px-4">
                                            <div className="flex items-center space-x-2">
                                                <button 
                                                    onClick={async () => {
                                                        try {
                                                            const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${order.id}`);
                                                            const data = await res.json();
                                                            if (data.success) {
                                                                setSelectedOrder(data.data);
                                                            } else {
                                                                alert(data.error || 'Bestellung konnte nicht geladen werden.');
                                                            }
                                                        } catch (e) {
                                                            console.error(e);
                                                            alert('Bestellung konnte nicht geladen werden.');
                                                        }
                                                    }}
                                                    className="text-blue-600 hover:bg-blue-50 p-2 rounded-lg text-sm font-bold"
                                                >
                                                    Details
                                                </button>
                                                {isVorkasseUnpaid(order) && (
                                                    <button
                                                        onClick={() => handleSendPaymentReminder(order.id, order.customer_email as string)}
                                                        className="text-amber-600 hover:text-amber-800 hover:bg-amber-50 p-2 rounded-lg transition-colors animate-pulse-once"
                                                        title="Zahlungserinnerung mit Bankdaten per E-Mail senden"
                                                    >
                                                        <Bell size={18} />
                                                    </button>
                                                )}
                                                <button 
                                                    onClick={() => handleDeleteOrder(order.id)}
                                                    className="text-slate-400 hover:text-red-600 hover:bg-red-50 p-2 rounded-lg transition-colors"
                                                    title="Bestellung löschen"
                                                >
                                                    <Trash2 size={18} />
                                                </button>
                                                {order.status !== 'cancelled' && (
                                                    <div className="flex items-center space-x-1">
                                                        {isPickupOrder ? (
                                                            <>
                                                                <button 
                                                                    onClick={() => handleOpenPickupReadyModal(order)}
                                                                    disabled={isProcessingPickupReady}
                                                                    className={`px-3 py-1.5 rounded-lg transition-all text-[10px] font-black uppercase tracking-wider flex items-center space-x-1 ${
                                                                        isPickupReady 
                                                                        ? 'bg-green-600 text-white hover:bg-green-700' 
                                                                        : 'bg-orange-500 text-white hover:bg-orange-600 shadow-sm'
                                                                    }`}
                                                                    title={isPickupReady ? 'Abholcode wurde bereits gesendet (erneut senden)' : 'Bestellung als abholbereit markieren + Code senden'}
                                                                >
                                                                    <MapPin size={12} className={isProcessingPickupReady ? 'animate-pulse' : ''} />
                                                                    <span>{isPickupReady ? 'ERNEUT SENDEN' : 'ABHOLUNG BEREIT'}</span>
                                                                </button>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <button 
                                                                    onClick={() => handleCreateShippingLabel(order)}
                                                                    disabled={isCreatingLabel}
                                                                    className={`p-2 rounded-lg transition-all ${
                                                                        order.tracking_number 
                                                                        ? 'text-green-600 hover:bg-green-50' 
                                                                        : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                                                                    }`}
                                                                    title={order.tracking_number ? `Label erstellt: ${order.tracking_number}` : 'DHL Label erstellen'}
                                                                >
                                                                    <Truck size={18} className={isCreatingLabel ? 'animate-pulse' : ''} />
                                                                </button>
                                                                {order.label_url && (
                                                                    <a 
                                                                        href={order.label_url} 
                                                                        target="_blank" 
                                                                        rel="noopener noreferrer"
                                                                        className="flex items-center space-x-1 px-2 py-1 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition-all text-[10px] font-bold"
                                                                        title="Versandlabel öffnen"
                                                                    >
                                                                        <Truck size={12} />
                                                                        <span>LABEL</span>
                                                                    </a>
                                                                )}
                                                            </>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                            </tbody>
                        </table>
                        {shopOrders.length === 0 && (
                            <div className="py-20 text-center text-slate-400 italic">
                                Keine Bestellungen vorhanden.
                            </div>
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'donations' && shop.donations_enabled && (
                <div>
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h3 className="font-bold text-lg">Spenden</h3>
                            <p className="text-sm text-slate-500">Spendenanteile aus Shop-Bestellungen</p>
                        </div>
                        <button onClick={fetchShopDonations} className="px-4 py-2 rounded-lg bg-slate-900 text-white font-bold text-sm hover:bg-slate-800">
                            Aktualisieren
                        </button>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl p-4 mb-6 flex flex-col md:flex-row md:items-center gap-4">
                        <div className="flex items-center space-x-3">
                            <input
                                id="donationsShowPaid"
                                type="checkbox"
                                className="h-4 w-4"
                                checked={donationsShowPaid}
                                onChange={(e) => setDonationsShowPaid(e.target.checked)}
                            />
                            <label htmlFor="donationsShowPaid" className="text-sm font-medium text-slate-700">
                                Bezahlte anzeigen
                            </label>
                        </div>
                        <div className="md:ml-auto text-right">
                            <div className="text-xs font-bold uppercase text-slate-400">Summe (Filter)</div>
                            <div className="text-xl font-black text-slate-900">€ {visibleDonationsTotal.toFixed(2)}</div>
                        </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                        <div className="grid grid-cols-12 gap-2 px-4 py-3 bg-slate-50 text-[11px] font-black uppercase tracking-widest text-slate-400">
                            <div className="col-span-2">Datum</div>
                            <div className="col-span-2">Bestellnr.</div>
                            <div className="col-span-5">Artikel</div>
                            <div className="col-span-1 text-right">Gesamt</div>
                            <div className="col-span-2 text-right">Spende</div>
                        </div>

                        {donationsLoading ? (
                            <div className="p-10 text-center text-slate-400">Lade Spenden...</div>
                        ) : visibleDonations.length === 0 ? (
                            <div className="p-10 text-center text-slate-400">Keine Spenden gefunden.</div>
                        ) : (
                            <div className="divide-y divide-slate-100">
                                {visibleDonations.map((r: any) => {
                                    const isPaid = r.paid === 1;
                                    return (
                                        <div key={r.id} className="grid grid-cols-12 gap-2 px-4 py-3 items-center">
                                            <div className="col-span-2 text-sm text-slate-700">
                                                {r.order_date ? new Date(r.order_date).toLocaleDateString('de-DE') : '-'}
                                            </div>
                                            <div className="col-span-2 text-sm font-mono text-slate-600">{r.order_number || '-'}</div>
                                            <div className="col-span-5 text-sm text-slate-800">
                                                <div className="font-semibold">{r.item_name || '-'}</div>
                                                <div className="text-xs text-slate-400">Menge: {r.quantity || 0}</div>
                                            </div>
                                            <div className="col-span-1 text-sm font-bold text-slate-800 text-right">
                                                € {(Number(r.order_total_amount) || 0).toFixed(2)}
                                            </div>
                                            <div className="col-span-2 text-right">
                                                <div className="text-sm font-black text-slate-900">€ {(Number(r.donation_total) || 0).toFixed(2)}</div>
                                                <button
                                                    onClick={() => toggleDonationPaid(r)}
                                                    disabled={donationsSavingId === r.id}
                                                    className={`mt-1 text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded border ${
                                                        isPaid ? 'bg-green-50 text-green-700 border-green-200' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                                    } ${donationsSavingId === r.id ? 'opacity-60' : ''}`}
                                                >
                                                    {isPaid ? 'Bezahlt' : 'Offen'}
                                                </button>
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'shipping' && (
                <div className="max-w-4xl space-y-8">
                    <div className="flex justify-between items-center border-b border-slate-200 pb-4">
                        <div>
                            <h3 className="font-bold text-lg text-slate-800">DHL Versandkonfiguration</h3>
                            <p className="text-sm text-slate-500">Hier können Sie die DHL Zugangsdaten für diesen Shop hinterlegen.</p>
                        </div>
                        <div className="flex space-x-2">
                            <button 
                                onClick={handleTestDHLConnection}
                                disabled={isTestingConnection}
                                className={`text-sm px-4 py-2 rounded-lg flex items-center border transition-all ${
                                    isTestingConnection 
                                    ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed' 
                                    : 'bg-white text-blue-600 border-blue-200 hover:bg-blue-50'
                                }`}
                            >
                                {isTestingConnection ? (
                                    <>
                                        <RefreshCw size={16} className="mr-2 animate-spin" />
                                        Testet...
                                    </>
                                ) : (
                                    <>
                                        <Zap size={16} className="mr-2" /> Verbindung testen
                                    </>
                                )}
                            </button>
                            <button onClick={handleSaveShippingConfig} className="bg-slate-800 text-white px-4 py-2 rounded-lg hover:bg-slate-700 flex items-center font-bold text-sm">
                                <Save size={16} className="mr-2" />
                                Speichern
                            </button>
                        </div>
                    </div>

                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 mb-6">
                        <div className="flex items-start">
                            <Key className="text-yellow-600 mr-3 mt-1" size={20} />
                            <div>
                                <h4 className="font-bold text-yellow-800 text-sm">Neue Authentifizierungsmethode</h4>
                                <p className="text-sm text-yellow-700 mt-1">
                                    Für die Erstellung von Versandlabels wird jetzt der <strong>API-Key</strong> benötigt (DHL REST API v2). 
                                    Bitte generieren Sie diesen im DHL Geschäftskundenportal unter "Integration" oder "Entwickler".
                                    <br />
                                    Benutzername und Signatur werden weiterhin für Legacy-Funktionen benötigt.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="space-y-4">
                            <h4 className="font-bold text-slate-700 uppercase tracking-widest text-xs border-b pb-2">DHL Zugangsdaten</h4>
                            
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex flex-col mb-4">
                                <div className="flex items-center mb-2">
                                    <input 
                                        type="checkbox" 
                                        id="dhl_sandbox"
                                        className="h-4 w-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                                        checked={!!shippingConfig.dhl_sandbox}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_sandbox: e.target.checked })}
                                    />
                                    <label htmlFor="dhl_sandbox" className="ml-3 block text-sm font-bold text-slate-700">
                                        Sandbox-Modus aktivieren (Testumgebung)
                                    </label>
                                </div>
                                {shippingConfig.dhl_sandbox && (
                                    <button 
                                        onClick={() => setShippingConfig({
                                            ...shippingConfig,
                                            dhl_user: '2222222222_01',
                                            dhl_signature: 'pass',
                                            dhl_ekp: '2222222222'
                                        })}
                                        className="text-xs text-blue-600 hover:text-blue-800 underline self-start ml-7"
                                    >
                                        Standard DHL Test-Daten laden
                                    </button>
                                )}
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">DHL Benutzername (Geschäftskundenportal)</label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shippingConfig.dhl_user || ''}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_user: e.target.value })}
                                    placeholder="z.B. ihr_benutzername"
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">DHL Signatur / Passwort</label>
                                <input 
                                    type="password" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shippingConfig.dhl_signature || ''}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_signature: e.target.value })}
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">DHL EKP (Abrechnungsnummer)</label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shippingConfig.dhl_ekp || ''}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_ekp: e.target.value })}
                                    placeholder="z.B. 6374664203"
                                    maxLength={10}
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-bold text-blue-700 mb-1">DHL API-Key (REST API v2) *WICHTIG*</label>
                                <input 
                                    type="text" 
                                    className="w-full border-2 border-blue-200 bg-blue-50 rounded-lg p-2 font-mono text-sm"
                                    value={shippingConfig.dhl_api_key || ''}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_api_key: e.target.value })}
                                    placeholder="Ihr generierter API-Key"
                                />
                                <p className="text-xs text-slate-500 mt-1">Dieser Key ist zwingend erforderlich für die neue Schnittstelle.</p>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Teilnahme (01)</label>
                                    <input 
                                        type="text" 
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.dhl_participation || '01'}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, dhl_participation: e.target.value })}
                                        maxLength={2}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Verpackungsgewicht (kg)</label>
                                    <input 
                                        type="number" 
                                        step="0.001"
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.packaging_weight || 0}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, packaging_weight: parseFloat(e.target.value) })}
                                        placeholder="0.000"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="space-y-4">
                            <h4 className="font-bold text-slate-700 uppercase tracking-widest text-xs border-b pb-2">Absenderadresse (Label)</h4>
                            
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">Firma / Name</label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shippingConfig.sender_name || ''}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, sender_name: e.target.value })}
                                />
                            </div>

                            <div className="grid grid-cols-3 gap-4">
                                <div className="col-span-2">
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Straße</label>
                                    <input 
                                        type="text" 
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.sender_street || ''}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, sender_street: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Nr.</label>
                                    <input 
                                        type="text" 
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.sender_house_number || ''}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, sender_house_number: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-3 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">PLZ</label>
                                    <input 
                                        type="text" 
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.sender_zip || ''}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, sender_zip: e.target.value })}
                                    />
                                </div>
                                <div className="col-span-2">
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Stadt</label>
                                    <input 
                                        type="text" 
                                        className="w-full border border-slate-300 rounded-lg p-2"
                                        value={shippingConfig.sender_city || ''}
                                        onChange={(e) => setShippingConfig({ ...shippingConfig, sender_city: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">Land (ISO 3)</label>
                                <input 
                                    type="text" 
                                    className="w-full border border-slate-300 rounded-lg p-2"
                                    value={shippingConfig.sender_country || 'DEU'}
                                    onChange={(e) => setShippingConfig({ ...shippingConfig, sender_country: e.target.value })}
                                    maxLength={3}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Pickup / individuelle Abhol- & Übergabemöglichkeiten */}
                    <div className="pt-8 mt-8 border-t border-slate-200">
                        <div className="flex items-center justify-between mb-6">
                            <div>
                                <h3 className="font-bold text-lg text-slate-800 flex items-center">
                                    <MapPin size={20} className="mr-2 text-orange-600" />
                                    Abhol- & Übergabemöglichkeiten
                                </h3>
                                <p className="text-sm text-slate-500 mt-1">
                                    Lege individuelle Optionen an, die Kunden im Checkout zusätzlich zu DHL wählen können. Pro Option: Bezeichnung, Beschreibung, Gebühr und Mailtext.
                                </p>
                            </div>
                        </div>

                        {(() => {
                            const opts: any[] = Array.isArray(shippingConfig.pickup_options) ? shippingConfig.pickup_options : [];
                            const setOpts = (next: any[]) => setShippingConfig({ ...shippingConfig, pickup_options: next, pickup_enabled: next.some((o: any) => o.enabled) });
                            const update = (idx: number, patch: any) => setOpts(opts.map((o: any, i: number) => i === idx ? { ...o, ...patch } : o));
                            return (
                                <div className="space-y-4">
                                    {opts.length === 0 && (
                                        <div className="text-sm text-slate-500 bg-slate-50 border border-dashed border-slate-300 rounded-lg p-6 text-center">
                                            Noch keine Abhol-/Übergabemöglichkeit angelegt. Klicke unten auf „Möglichkeit hinzufügen“.
                                        </div>
                                    )}
                                    {opts.map((opt: any, idx: number) => (
                                        <div key={opt.id || idx} className={`border rounded-xl p-4 space-y-4 ${opt.enabled ? 'border-orange-300 bg-orange-50/40' : 'border-slate-200 bg-white'}`}>
                                            <div className="flex items-center justify-between">
                                                <label className="flex items-center gap-3 cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        className="h-5 w-5 text-orange-600 rounded border-orange-300 focus:ring-orange-500"
                                                        checked={!!opt.enabled}
                                                        onChange={(e) => update(idx, { enabled: e.target.checked })}
                                                    />
                                                    <span className={`font-bold text-xs uppercase tracking-widest ${opt.enabled ? 'text-green-700' : 'text-slate-400'}`}>
                                                        {opt.enabled ? 'Aktiv' : 'Inaktiv'}
                                                    </span>
                                                </label>
                                                <button
                                                    type="button"
                                                    onClick={() => setOpts(opts.filter((_: any, i: number) => i !== idx))}
                                                    className="text-xs font-bold text-red-600 hover:text-red-800 flex items-center"
                                                >
                                                    <Trash2 size={14} className="mr-1" /> Entfernen
                                                </button>
                                            </div>

                                            <div>
                                                <label className="block text-sm font-bold text-slate-700 mb-1">Bezeichnung</label>
                                                <input
                                                    type="text"
                                                    className="w-full border border-slate-300 rounded-lg p-2"
                                                    value={opt.label || ''}
                                                    onChange={(e) => update(idx, { label: e.target.value })}
                                                    placeholder="z. B. Abholung Packstation Main Textildruck"
                                                />
                                            </div>

                                            <div>
                                                <label className="block text-sm font-bold text-slate-700 mb-1">
                                                    Beschreibung <span className="text-slate-400 font-normal text-xs">(im Checkout sichtbar)</span>
                                                </label>
                                                <textarea
                                                    className="w-full border border-slate-300 rounded-lg p-2 text-sm min-h-[60px]"
                                                    value={opt.description || ''}
                                                    onChange={(e) => update(idx, { description: e.target.value })}
                                                    placeholder="z. B. Du holst deine Bestellung persönlich bei uns ab. Du erhältst einen Code + Fachnummer, sobald sie fertig ist."
                                                />
                                            </div>

                                            <div>
                                                <label className="block text-sm font-bold text-slate-700 mb-1">
                                                    Gebühr (€) <span className="text-slate-400 font-normal text-xs">(statt Versandkosten)</span>
                                                </label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    className="w-full md:w-1/2 border border-slate-300 rounded-lg p-2 font-bold"
                                                    value={opt.fee ?? 0}
                                                    onChange={(e) => update(idx, { fee: parseFloat(e.target.value) || 0 })}
                                                    placeholder="0.00"
                                                />
                                                <p className="text-xs text-slate-500 mt-1">0.00 = kostenlos. Bei einem Wert &gt; 0 wird die Gebühr im Checkout berechnet.</p>
                                            </div>

                                            <div>
                                                <label className="block text-sm font-bold text-slate-700 mb-2">
                                                    Text für die Bestätigungsmail
                                                </label>
                                                <p className="text-xs text-slate-500 mb-2">
                                                    Dieser Text wird sofort nach der Bestellung an den Kunden gesendet. Verwende folgende Platzhalter:
                                                    <code className="ml-2 px-2 py-0.5 bg-slate-100 rounded text-[10px] font-mono">{'{{order_number}}'} {'{{customer_name}}'} {'{{shop_name}}'}</code>
                                                </p>
                                                <textarea
                                                    className="w-full border border-slate-300 rounded-lg p-3 min-h-[140px] font-mono text-sm"
                                                    value={opt.email_template || ''}
                                                    onChange={(e) => update(idx, { email_template: e.target.value })}
                                                    placeholder={`Hallo {{customer_name}},\n\nVielen Dank für deine Bestellung ({{order_number}}) bei {{shop_name}}!\n\n...`}
                                                />
                                                <p className="text-xs text-slate-400 mt-2 italic">Bleibt das Feld leer, wird der globale Standardtext verwendet.</p>
                                            </div>
                                        </div>
                                    ))}

                                    <button
                                        type="button"
                                        onClick={() => setOpts([...opts, {
                                            id: `pickup-${Date.now().toString(36)}-${opts.length}`,
                                            label: 'Abholung Packstation Main Textildruck',
                                            description: 'Du holst deine Bestellung persönlich bei uns ab. Du erhältst einen Code + Fachnummer, sobald deine Bestellung fertig ist.',
                                            fee: 0,
                                            email_template: '',
                                            enabled: true,
                                        }])}
                                        className="w-full border-2 border-dashed border-orange-300 text-orange-700 font-bold rounded-xl p-3 hover:bg-orange-50 transition-colors flex items-center justify-center"
                                    >
                                        <Plus size={18} className="mr-2" /> Möglichkeit hinzufügen
                                    </button>
                                </div>
                            );
                        })()}

                        <div className="mt-6">
                            <label className="block text-sm font-bold text-slate-700 mb-1">
                                Globaler Standardtext für die Bestätigungsmail (optional)
                            </label>
                            <p className="text-xs text-slate-500 mb-2">
                                Wird verwendet, wenn bei einer Option kein eigener Mailtext hinterlegt ist.
                            </p>
                            <textarea
                                className="w-full border border-slate-300 rounded-lg p-3 min-h-[120px] font-mono text-sm"
                                value={shippingConfig.pickup_email_template || ''}
                                onChange={(e) => setShippingConfig({ ...shippingConfig, pickup_email_template: e.target.value })}
                                placeholder={`Hallo {{customer_name}},\n\nVielen Dank für deine Bestellung ({{order_number}}) bei {{shop_name}}!`}
                            />
                        </div>
                    </div>
                </div>
            )}
            {activeTab === 'legal' && (
                <div className="max-w-4xl space-y-8">
                    <div>
                        <h3 className="font-bold text-lg text-slate-800 mb-2">Rechtstexte & Seiten</h3>
                        <p className="text-sm text-slate-500 mb-6">
                            Hier können Sie die Inhalte für die rechtlichen Seiten dieses Shops bearbeiten. 
                            Wenn Sie Felder leer lassen, werden die globalen Standardtexte verwendet.
                        </p>
                    </div>

                    <div className="space-y-8">
                        {([
                            { key: 'about_us_text', label: 'Über uns' },
                            { key: 'impressum_text', label: 'Impressum' },
                            { key: 'privacy_text', label: 'Datenschutz' },
                            { key: 'agb_text', label: 'AGB' },
                            { key: 'revocation_text', label: 'Widerrufsrecht' },
                            { key: 'shipping_info_text', label: 'Versand- und Zahlungsbedingungen' },
                            { key: 'contact_text', label: 'Kontakt (Text auf Seite)' },
                        ] as const).map(page => (
                            <div key={page.key} className="bg-white rounded-lg border border-slate-200 p-4 shadow-sm">
                                <div className="flex justify-between items-center mb-2">
                                    <label className="block font-bold text-slate-700">{page.label}</label>
                                    <span className="text-xs text-slate-400 uppercase bg-slate-100 px-2 py-1 rounded">HTML Editor</span>
                                </div>
                                <LegalTextEditor
                                    value={(shop as any)[page.key] || ''}
                                    onChange={(content) => setShop({ ...shop!, [page.key]: content })}
                                    placeholder={`Inhalt für ${page.label}...`}
                                />
                                <p className="text-xs text-slate-400 mt-2">
                                    Lassen Sie dieses Feld leer, um den globalen Standardtext zu verwenden.
                                </p>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
      </div>

      {/* Customer Details Modal */}
      {selectedCustomer && (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                <div className={`p-6 border-b flex justify-between items-center ${selectedCustomer.is_blocked ? 'bg-red-50' : 'bg-slate-50'}`}>
                    <div className="flex items-center space-x-4">
                        <div className={`w-12 h-12 rounded-full flex items-center justify-center ${selectedCustomer.is_blocked ? 'bg-red-200 text-red-600' : 'bg-white text-slate-400 border border-slate-200'}`}>
                            {selectedCustomer.is_blocked ? <Lock size={24} /> : <User size={24} />}
                        </div>
                        <div>
                            <h3 className="font-bold text-xl text-slate-800">
                                {selectedCustomer.first_name} {selectedCustomer.last_name}
                                {!!selectedCustomer.is_blocked && <span className="ml-2 text-xs bg-red-600 text-white px-2 py-0.5 rounded-full uppercase font-bold tracking-wider">Gesperrt</span>}
                            </h3>
                            <p className="text-sm text-slate-500 font-mono">{selectedCustomer.customer_number || 'Keine Kundennummer'}</p>
                        </div>
                    </div>
                    <button onClick={() => setSelectedCustomer(null)} className="p-2 hover:bg-slate-200 rounded-full transition-colors">
                        <X size={20} className="text-slate-500" />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-8">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                        <div className="space-y-6">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2">Kontaktdaten</h4>
                            <div className="space-y-3">
                                <div className="flex items-center text-slate-600">
                                    <Mail size={16} className="mr-3 text-slate-400" />
                                    <span>{selectedCustomer.email}</span>
                                </div>
                                {selectedCustomer.phone && (
                                    <div className="flex items-center text-slate-600">
                                        <Phone size={16} className="mr-3 text-slate-400" />
                                        <span>{selectedCustomer.phone}</span>
                                    </div>
                                )}
                                <div className="flex items-start text-slate-600">
                                    <MapPin size={16} className="mr-3 text-slate-400 mt-1" />
                                    <div className="whitespace-pre-line">
                                        {selectedCustomer.company && <div className="font-bold">{selectedCustomer.company}</div>}
                                        <div>{selectedCustomer.street}</div>
                                        <div>{selectedCustomer.zip} {selectedCustomer.city}</div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="space-y-6">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2">Konto-Status</h4>
                            <div className="bg-slate-50 rounded-lg p-4 border border-slate-100">
                                <p className="text-sm text-slate-600 mb-4">
                                    {selectedCustomer.is_blocked 
                                        ? "Der Kunde ist aktuell gesperrt und kann sich nicht anmelden oder Bestellungen tätigen." 
                                        : "Das Kundenkonto ist aktiv und uneingeschränkt nutzbar."}
                                </p>
                                <button 
                                    onClick={() => handleToggleBlockCustomer(selectedCustomer.id, !!selectedCustomer.is_blocked)}
                                    className={`w-full py-2 px-4 rounded-lg font-bold text-sm flex items-center justify-center transition-colors ${
                                        selectedCustomer.is_blocked 
                                        ? 'bg-green-600 text-white hover:bg-green-700 shadow-green-200 shadow-lg' 
                                        : 'bg-red-50 text-red-600 hover:bg-red-100 border border-red-200'
                                    }`}
                                >
                                    {selectedCustomer.is_blocked ? (
                                        <>
                                            <Unlock size={16} className="mr-2" />
                                            Konto entsperren
                                        </>
                                    ) : (
                                        <>
                                            <Lock size={16} className="mr-2" />
                                            Konto sperren
                                        </>
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>

                    <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2 mb-4">Bestellhistorie</h4>
                    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                        <table className="w-full text-left">
                            <thead className="bg-slate-50 text-slate-500 text-xs uppercase font-bold">
                                <tr>
                                    <th className="px-4 py-3">Nr.</th>
                                    <th className="px-4 py-3">Datum</th>
                                    <th className="px-4 py-3">Status</th>
                                    <th className="px-4 py-3 text-right">Betrag</th>
                                    <th className="px-4 py-3"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {shopOrders.filter(o => o.shop_customer_id === selectedCustomer.id).length > 0 ? (
                                    shopOrders.filter(o => o.shop_customer_id === selectedCustomer.id).map(order => (
                                        <tr key={order.id} className="hover:bg-slate-50">
                                            <td className="px-4 py-3 font-mono font-bold text-slate-700">#{order.order_number}</td>
                                            <td className="px-4 py-3 text-sm text-slate-600">{new Date(order.created_at).toLocaleDateString('de-DE')}</td>
                                            <td className="px-4 py-3">
                                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                    order.status === 'active' ? 'bg-blue-100 text-blue-700' : 
                                                    order.status === 'shipped' ? 'bg-green-100 text-green-700' :
                                                    'bg-slate-100 text-slate-600'
                                                }`}>
                                                    {order.status === 'active' ? 'In Bearbeitung' : 
                                                     order.status === 'shipped' ? 'Versendet' : 
                                                     order.status === 'pending_payment' ? 'Zahlung offen' :
                                                     order.status}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-right font-bold text-slate-800">
                                                {order.total_amount?.toFixed(2).replace('.', ',')} €
                                            </td>
                                            <td className="px-4 py-3 text-right">
                                                <button 
                                                    onClick={() => {
                                                        // Close customer modal and open order modal
                                                        setSelectedCustomer(null);
                                                        // Fetch full order details
                                                        (async () => {
                                                            const res = await fetch(`/api/shop-customers/${shopId}/orders/${order.shop_customer_id}/${order.id}`);
                                                            const data = await res.json();
                                                            if (data.success) setSelectedOrder(data.data);
                                                        })();
                                                    }}
                                                    className="text-blue-600 hover:text-blue-800"
                                                >
                                                    <Eye size={16} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))
                                ) : (
                                    <tr>
                                        <td colSpan={5} className="px-4 py-8 text-center text-slate-400 italic">
                                            Keine Bestellungen vorhanden.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
          </div>
      )}

      {/* Order Details Modal */}
      {selectedOrder && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                <div className="p-6 border-b flex justify-between items-center bg-slate-50">
                    <div>
                        <h3 className="font-black uppercase italic tracking-tighter text-xl">Bestellung #{selectedOrder.order_number}</h3>
                        <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">
                            {new Date(selectedOrder.created_at).toLocaleString('de-DE')}
                        </p>
                    </div>
                    <button onClick={() => setSelectedOrder(null)} className="p-2 hover:bg-slate-200 rounded-full transition-colors">
                        <X size={20} className="text-slate-500" />
                    </button>
                </div>
                
                <div className="flex-1 overflow-y-auto p-8">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-12 mb-12">
                        <div className="space-y-6">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2">Kundeninformationen</h4>
                            <div className="space-y-2">
                                <p className="font-bold text-slate-800">{selectedOrder.customer_name}</p>
                                <p className="text-sm text-slate-600 flex items-center"><Mail size={14} className="mr-2 opacity-50" /> {selectedOrder.customer_email}</p>
                                {selectedOrder.customer_phone && <p className="text-sm text-slate-600 flex items-center"><Phone size={14} className="mr-2 opacity-50" /> {selectedOrder.customer_phone}</p>}
                                <p className="text-sm text-slate-600 flex items-start mt-4">
                                    <MapPin size={14} className="mr-2 mt-1 opacity-50" />
                                    <span className="whitespace-pre-line">{selectedOrder.customer_address}</span>
                                </p>
                            </div>
                        </div>
                        <div className="space-y-6">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2">Zahlung & Status</h4>
                            <div className="space-y-4">
                                <div className="flex justify-between items-center">
                                    <span className="text-sm text-slate-500 font-medium">Zahlungsmethode:</span>
                                    <span className="font-bold text-slate-800">{selectedOrder.payment_method}</span>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="text-sm text-slate-500 font-medium">Zahlstatus:</span>
                                    <select 
                                        value={selectedOrder.payment_status === 'pending' ? 'open' : (selectedOrder.payment_status || 'open')} 
                                        onChange={(e) => handleUpdateOrderPaymentStatus(selectedOrder.id, e.target.value)}
                                        className={`px-3 py-1 rounded-full text-[10px] font-black uppercase outline-none cursor-pointer ${
                                            selectedOrder.payment_status === 'paid' ? 'bg-green-100 text-green-700' : 
                                            'bg-yellow-100 text-yellow-700'
                                        }`}
                                    >
                                        <option value="open">Offen</option>
                                        <option value="paid">Komplett bezahlt</option>
                                    </select>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="text-sm text-slate-500 font-medium">Status:</span>
                                    <select 
                                        value={selectedOrder.status} 
                                        onChange={(e) => handleUpdateOrderStatus(selectedOrder.id, e.target.value)}
                                        className={`px-3 py-1 rounded-full text-[10px] font-black uppercase outline-none cursor-pointer ${
                                            selectedOrder.status === 'active' ? 'bg-blue-100 text-blue-700' : 
                                            selectedOrder.status === 'pending_payment' ? 'bg-yellow-100 text-yellow-700' :
                                            selectedOrder.status === 'shipped' ? 'bg-green-100 text-green-700' :
                                            'bg-slate-100 text-slate-700'
                                        }`}
                                    >
                                        <option value="active">In Bearbeitung</option>
                                        <option value="pending_payment">Zahlung ausstehend</option>
                                        <option value="shipped">Versendet</option>
                                        <option value="cancelled">Storniert</option>
                                    </select>
                                </div>

                                {/* --- VERSAND & ABHOLUNG SEKTION (IMMER SICHTBAR) --- */}
                                <div className="pt-4 border-t border-slate-100 space-y-4">
                                    <h5 className="text-[10px] font-black uppercase tracking-widest text-slate-400">Versand & Abholung</h5>
                                    {(() => {
                                        const isPickup = String(selectedOrder.shipping_method || 'dhl').toLowerCase() === 'pickup';
                                        const isPickupReady = selectedOrder.pickup_status === 'ready';
                                        if (isPickup) {
                                            // ===== PICKUP / ABHOLUNG ANSICHT =====
                                            return (
                                                <div className={`rounded-xl border-2 p-4 space-y-3 ${isPickupReady ? 'bg-green-50 border-green-200' : 'bg-orange-50 border-orange-200'}`}>
                                                    <div className="flex items-center justify-between">
                                                        <span className={`inline-flex items-center px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider ${
                                                            isPickupReady ? 'bg-green-600 text-white' : 'bg-orange-500 text-white'
                                                        }`}>
                                                            <MapPin size={10} className="mr-1.5" />
                                                            {isPickupReady ? 'Abholbereit' : 'Warte auf Bearbeitung'}
                                                        </span>
                                                        <button
                                                            onClick={() => handleOpenPickupReadyModal(selectedOrder)}
                                                            disabled={isProcessingPickupReady}
                                                            className={`px-3 py-1.5 rounded-lg transition-all text-[10px] font-black uppercase tracking-wider flex items-center ml-3 shadow-sm ${
                                                                isPickupReady 
                                                                ? 'bg-green-600 text-white hover:bg-green-700' 
                                                                : 'bg-orange-600 text-white hover:bg-orange-700'
                                                            } disabled:opacity-50 disabled:cursor-not-allowed`}
                                                        >
                                                            <MapPin size={12} className="mr-1.5" />
                                                            {isPickupReady ? 'Erneut senden' : 'Abholung bereit + Mail senden'}
                                                        </button>
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-3">
                                                        <div>
                                                            <div className="text-[9px] font-black uppercase tracking-wider text-slate-400 mb-1">Abholcode</div>
                                                            <div className={`rounded-lg px-3 py-2 text-center font-black font-mono text-lg border-2 ${
                                                                selectedOrder.pickup_code ? 'bg-white border-slate-200 text-slate-800' : 'bg-slate-100 border-dashed border-slate-300 text-slate-400 italic text-xs font-normal py-3'
                                                            }`}>
                                                                {selectedOrder.pickup_code || '— Noch nicht generiert —'}
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <div className="text-[9px] font-black uppercase tracking-wider text-slate-400 mb-1">Fachnummer</div>
                                                            <div className={`rounded-lg px-3 py-2 text-center font-black text-lg border-2 ${
                                                                selectedOrder.pickup_compartment ? 'bg-white border-slate-200 text-slate-800' : 'bg-slate-100 border-dashed border-slate-300 text-slate-400 italic text-xs font-normal py-3'
                                                            }`}>
                                                                {selectedOrder.pickup_compartment || '— Noch nicht zugewiesen —'}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        } else {
                                            // ===== DHL VERSAND ANSICHT =====
                                            return (
                                                <div className={`rounded-xl border-2 p-4 space-y-3 ${
                                                    selectedOrder.tracking_number ? 'bg-blue-50 border-blue-200' : 'bg-slate-50 border-slate-200'
                                                }`}>
                                                    <div className="flex items-center justify-between">
                                                        <span className={`inline-flex items-center px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider ${
                                                            selectedOrder.tracking_number ? 'bg-blue-600 text-white' : 'bg-slate-500 text-white'
                                                        }`}>
                                                            <Truck size={10} className="mr-1.5" />
                                                            DHL Versand {selectedOrder.tracking_number ? '· Label erstellt' : '· Kein Label'}
                                                        </span>
                                                        <div className="flex space-x-2">
                                                            <button
                                                                onClick={() => handleCreateShippingLabel(selectedOrder)}
                                                                disabled={isCreatingLabel}
                                                                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-[10px] font-black uppercase tracking-wider flex items-center transition-all disabled:opacity-50 shadow-sm"
                                                            >
                                                                <Truck size={12} className={`mr-1.5 ${isCreatingLabel ? 'animate-pulse' : ''}`} />
                                                                {selectedOrder.tracking_number ? 'Label neu erstellen' : 'DHL Label erstellen'}
                                                            </button>
                                                            {selectedOrder.label_url && (
                                                                <a
                                                                    href={selectedOrder.label_url}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    className="px-3 py-1.5 rounded-lg bg-white border border-blue-200 text-blue-600 text-[10px] font-black uppercase tracking-wider flex items-center hover:bg-blue-50 transition-all"
                                                                >
                                                                    <FileText size={12} className="mr-1.5" />
                                                                    Label PDF
                                                                </a>
                                                            )}
                                                        </div>
                                                    </div>
                                                    {selectedOrder.tracking_number && (
                                                        <div className="flex items-center justify-between bg-white rounded-lg border border-blue-100 px-4 py-2.5">
                                                            <div>
                                                                <div className="text-[9px] font-black uppercase tracking-wider text-slate-400 mb-0.5">Sendungsnummer</div>
                                                                <div className="font-mono font-bold text-sm text-slate-800">{selectedOrder.tracking_number}</div>
                                                            </div>
                                                            <a
                                                                href={`https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${selectedOrder.tracking_number}`}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="flex items-center px-3 py-1.5 bg-slate-800 text-white rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-slate-900 transition-colors"
                                                            >
                                                                <ExternalLink size={11} className="mr-1.5" />
                                                                Verfolgen
                                                            </a>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        }
                                    })()}
                                </div>
                                {/* --- ENDE VERSAND & ABHOLUNG --- */}
                                <div className="pt-4 border-t border-slate-50 space-y-2">
                                    <div className="flex justify-between text-sm text-slate-500">
                                        <span>Zwischensumme:</span>
                                        <span>{(selectedOrder.total_amount - selectedOrder.shipping_costs).toFixed(2).replace('.', ',')} €</span>
                                    </div>
                                    <div className="flex justify-between text-sm text-slate-500">
                                        <span>Versandkosten:</span>
                                        <span>{selectedOrder.shipping_costs?.toFixed(2).replace('.', ',')} €</span>
                                    </div>
                                    <div className="flex justify-between text-xl font-black text-slate-900 pt-2">
                                        <span>Gesamtsumme:</span>
                                        <span>{selectedOrder.total_amount?.toFixed(2).replace('.', ',')} €</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2 mb-6">Bestellte Artikel</h4>
                    <div className="bg-slate-50 rounded-2xl overflow-hidden border border-slate-100">
                        <table className="w-full text-left">
                            <thead>
                                <tr className="text-[10px] font-black uppercase tracking-widest text-slate-400 border-b border-slate-200/50">
                                    <th className="px-6 py-4">Artikel</th>
                                    <th className="px-6 py-4 text-center">Anzahl</th>
                                    <th className="px-6 py-4 text-right">Einzelpreis</th>
                                    <th className="px-6 py-4 text-right">Summe</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/50">
                                {selectedOrder.items?.map((item: any) => (
                                    <tr key={item.id} className={Number(item.cancelled_quantity || 0) >= Number(item.quantity || 0) ? 'bg-red-50/60' : ''}>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-12 h-12 bg-slate-50 rounded-lg border border-slate-100 flex items-center justify-center overflow-hidden shrink-0 text-slate-300">
                                                    {item.image ? (
                                                        <img src={item.image} alt={item.item_name} className="w-full h-full object-contain" loading="lazy" decoding="async" />
                                                    ) : (
                                                        <ImageIcon size={18} />
                                                    )}
                                                </div>
                                                <div>
                                                    <div className="font-bold text-slate-800">{item.item_name}</div>
                                                    <div className="flex gap-2 mt-1 flex-wrap">
                                                        {item.size && <span className="text-[9px] bg-white border border-slate-200 px-1.5 py-0.5 rounded font-bold uppercase text-slate-500">Größe: {item.size}</span>}
                                                        {/* Only show color if it's different from size */}
                                                        {item.color && item.color !== item.size && <span className="text-[9px] bg-white border border-slate-200 px-1.5 py-0.5 rounded font-bold uppercase text-slate-500">Farbe: {item.color}</span>}
                                                        {Number(item.cancelled_quantity || 0) > 0 && (
                                                            <span className="text-[9px] bg-red-100 border border-red-200 px-1.5 py-0.5 rounded font-bold uppercase text-red-600">
                                                                Storniert: {item.cancelled_quantity}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {item.notes && <div className="text-[10px] text-blue-600 font-medium mt-1 italic">Personalisierung: {formatPersonalization(item.notes)}</div>}
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-center font-bold text-slate-700">{item.quantity}</td>
                                        <td className="px-6 py-4 text-right text-slate-600">{item.price?.toFixed(2).replace('.', ',')} €</td>
                                        <td className="px-6 py-4 text-right font-black text-slate-900">{(item.quantity * item.price).toFixed(2).replace('.', ',')} €</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {!!selectedOrder.cancellations?.length && (
                        <div className="mt-8">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2 mb-4">Stornorechnungen</h4>
                            <div className="space-y-2">
                                {selectedOrder.cancellations.map((cancellation: any) => (
                                    <div key={cancellation.id} className="flex items-center justify-between bg-red-50 border border-red-100 rounded-xl px-4 py-3">
                                        <div>
                                            <div className="font-bold text-red-800">{cancellation.cancellation_number}</div>
                                            <div className="text-xs text-red-600">
                                                {new Date(cancellation.cancellation_date || cancellation.created_at).toLocaleString('de-DE')}
                                                {cancellation.created_by ? ` · ${cancellation.created_by}` : ''}
                                                {Number(cancellation.total_amount || 0) > 0 ? ` · ${Number(cancellation.total_amount).toFixed(2).replace('.', ',')} €` : ''}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => window.open(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/cancellations/${cancellation.id}/pdf`, '_blank')}
                                            className="px-4 py-2 bg-white border border-red-200 text-red-700 rounded-lg font-bold text-xs uppercase tracking-widest hover:bg-red-50 transition-colors flex items-center"
                                        >
                                            <FileText size={14} className="mr-2" />
                                            PDF
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {!!selectedOrder.corrections?.length && (
                        <div className="mt-8">
                            <h4 className="text-sm font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 pb-2 mb-4">Rechnungskorrekturen</h4>
                            <div className="space-y-3">
                                {selectedOrder.corrections.map((correction: any) => {
                                    const nameChanged = !!correction.old_customer_name && !!correction.new_customer_name && correction.old_customer_name !== correction.new_customer_name;
                                    return (
                                    <div key={correction.id} className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                                        <div className="flex items-center justify-between mb-3">
                                            <div>
                                                <div className="font-black text-amber-900">{correction.correction_number}</div>
                                                <div className="text-xs text-amber-700 mt-1">
                                                    {new Date(correction.created_at).toLocaleString('de-DE')}
                                                    {correction.created_by ? ` · Erstellt von ${correction.created_by}` : ''}
                                                </div>
                                                <div className="text-xs text-amber-700 mt-1">
                                                    {correction.original_invoice_number && correction.new_invoice_number 
                                                        ? `Aus ${correction.original_invoice_number} → ${correction.new_invoice_number}` 
                                                        : correction.new_invoice_number ? `Neue Rechnung: ${correction.new_invoice_number}` : ''}
                                                </div>
                                            </div>
                                            <button
                                                onClick={() => window.open(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/corrections/${correction.id}/pdf`, '_blank')}
                                                className="px-4 py-2 bg-white border border-amber-300 text-amber-800 rounded-lg font-bold text-xs uppercase tracking-widest hover:bg-amber-100 transition-colors flex items-center shrink-0"
                                            >
                                                <FileText size={14} className="mr-2" />
                                                PDF
                                            </button>
                                        </div>
                                        {nameChanged && (
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
                                                <div className="bg-white border border-amber-200 rounded-lg p-3">
                                                    <div className="text-[10px] uppercase tracking-widest font-black text-amber-600 mb-1">Alter Name</div>
                                                    <div className="text-sm text-slate-700 whitespace-pre-line">{correction.old_customer_name || '—'}</div>
                                                </div>
                                                <div className="bg-white border-2 border-emerald-300 rounded-lg p-3">
                                                    <div className="text-[10px] uppercase tracking-widest font-black text-emerald-600 mb-1">Neuer Name</div>
                                                    <div className="text-sm text-slate-800 whitespace-pre-line font-semibold">{correction.new_customer_name || '—'}</div>
                                                </div>
                                            </div>
                                        )}
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-2">
                                            <div className="bg-white border border-amber-200 rounded-lg p-3">
                                                <div className="text-[10px] uppercase tracking-widest font-black text-amber-600 mb-1">Alte Adresse</div>
                                                <div className="text-sm text-slate-700 whitespace-pre-line">{correction.old_customer_address || '—'}</div>
                                            </div>
                                            <div className="bg-white border-2 border-emerald-300 rounded-lg p-3">
                                                <div className="text-[10px] uppercase tracking-widest font-black text-emerald-600 mb-1">Neue Adresse</div>
                                                <div className="text-sm text-slate-800 whitespace-pre-line font-semibold">{correction.new_customer_address || '—'}</div>
                                            </div>
                                        </div>
                                        {correction.note && (
                                            <div className="mt-2 bg-white border border-amber-200 rounded-lg p-3">
                                                <div className="text-[10px] uppercase tracking-widest font-black text-amber-600 mb-1">Notiz / Grund</div>
                                                <div className="text-sm text-slate-700">{correction.note}</div>
                                            </div>
                                        )}
                                    </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
                
                <div className="p-6 bg-slate-50 border-t flex justify-end items-center">
                    {currentUser?.role === 'admin' && (
                        <button
                            onClick={async () => {
                                const ok = window.confirm('Neue Nummer vergeben?\n\nDadurch wird die Bestell-/Rechnungsnummer neu vergeben und die Rechnung (PDF) neu erzeugt.');
                                if (!ok) return;
                                try {
                                    const res = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/regenerate-order-number`, { method: 'POST' });
                                    const data = await res.json();
                                    if (!data.success) {
                                        alert(data.error || 'Fehler beim Neuvergeben der Nummer.');
                                        return;
                                    }
                                    await fetchShopOrders();
                                    const res2 = await fetch(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}`);
                                    const data2 = await res2.json();
                                    if (data2.success) setSelectedOrder(data2.data);
                                } catch (e) {
                                    console.error(e);
                                    alert('Fehler beim Neuvergeben der Nummer.');
                                }
                            }}
                            className="mr-2 px-6 py-3 bg-white border border-slate-300 text-slate-700 rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-slate-50 transition-all flex items-center"
                        >
                            <RefreshCw size={16} className="mr-2" />
                            Nummer neu
                        </button>
                    )}
                    {isVorkasseUnpaid(selectedOrder) && (
                      <button
                        onClick={() => handleSendPaymentReminder(selectedOrder.id, selectedOrder.customer_email as string)}
                        className="mr-2 px-6 py-3 bg-amber-500 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-amber-600 transition-all flex items-center shadow-sm"
                        title="Zahlungserinnerung mit Bankdaten und Verwendungszweck per E-Mail an den Kunden senden"
                      >
                        <CreditCard size={16} className="mr-2" />
                        Erinnerung
                      </button>
                    )}
                    <button 
                        onClick={() => window.open(`/api/shop-customers/${shopId}/admin/orders/${selectedOrder.id}/invoice`, '_blank')}
                        className="mr-2 px-6 py-3 bg-white border border-slate-300 text-slate-700 rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-slate-50 transition-all flex items-center"
                    >
                        <FileText size={16} className="mr-2" />
                        Rechnung
                    </button>
                    <button
                        onClick={openCorrectionModal}
                        disabled={!selectedOrder.invoice_number}
                        title={!selectedOrder.invoice_number ? 'Noch keine Rechnung vorhanden' : 'Rechnungsadresse korrigieren und neue Rechnung erstellen'}
                        className="mr-2 px-6 py-3 bg-amber-600 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-amber-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center"
                    >
                        <Edit2 size={16} className="mr-2" />
                        Rechnungskorrektur
                    </button>
                    <button
                        onClick={openCancelModal}
                        className="mr-2 px-6 py-3 bg-red-600 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-red-700 transition-all"
                    >
                        Storno
                    </button>
                    <button onClick={() => setSelectedOrder(null)} className="px-8 py-3 bg-slate-800 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-slate-700 transition-all">
                        Schließen
                    </button>
                </div>
            </div>
        </div>
      )}

      {showCancelModal && selectedOrder && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                        <h3 className="font-black text-lg text-slate-900">Artikel stornieren</h3>
                        <p className="text-sm text-slate-500">Wählen Sie die Positionen und Mengen aus, die storniert werden sollen.</p>
                    </div>
                    <button onClick={() => setShowCancelModal(false)} className="p-2 hover:bg-slate-100 rounded-full">
                        <X size={20} className="text-slate-400" />
                    </button>
                </div>
                <div className="p-6 overflow-y-auto space-y-3">
                    {selectedOrder.items?.map((item: any) => {
                        const available = Math.max(0, Number(item.quantity || 0) - Number(item.cancelled_quantity || 0));
                        const selectedQty = Number(cancelSelections[item.id] || 0);
                        const disabled = available <= 0;
                        return (
                            <div key={item.id} className={`border rounded-xl p-4 ${disabled ? 'bg-slate-50 border-slate-100 opacity-70' : 'bg-white border-slate-200'}`}>
                                <div className="flex items-start justify-between gap-4">
                                    <div className="min-w-0">
                                        <div className="font-bold text-slate-800">{item.item_name}</div>
                                        <div className="flex gap-2 mt-1 flex-wrap">
                                            {item.size && <span className="text-[10px] bg-slate-100 px-2 py-1 rounded font-bold uppercase text-slate-600">Größe: {item.size}</span>}
                                            {item.color && item.color !== item.size && <span className="text-[10px] bg-slate-100 px-2 py-1 rounded font-bold uppercase text-slate-600">Farbe: {item.color}</span>}
                                            <span className="text-[10px] bg-slate-100 px-2 py-1 rounded font-bold uppercase text-slate-600">Bestellt: {item.quantity}</span>
                                            {Number(item.cancelled_quantity || 0) > 0 && <span className="text-[10px] bg-red-100 px-2 py-1 rounded font-bold uppercase text-red-600">Schon storniert: {item.cancelled_quantity}</span>}
                                            <span className="text-[10px] bg-emerald-100 px-2 py-1 rounded font-bold uppercase text-emerald-700">Verfügbar: {available}</span>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        <input
                                            type="checkbox"
                                            checked={selectedQty > 0}
                                            disabled={disabled}
                                            onChange={(e) => setCancelQuantity(item.id, e.target.checked ? Math.max(1, Math.min(available, 1)) : 0)}
                                        />
                                        <input
                                            type="number"
                                            min={0}
                                            max={available}
                                            disabled={disabled}
                                            value={selectedQty}
                                            onChange={(e) => setCancelQuantity(item.id, Number(e.target.value))}
                                            className="w-24 border border-slate-300 rounded-lg px-3 py-2 text-sm"
                                        />
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
                <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
                    <button onClick={() => setShowCancelModal(false)} className="px-5 py-3 bg-white border border-slate-300 text-slate-700 rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-slate-50 transition-all">
                        Abbrechen
                    </button>
                    <button
                        onClick={handleCreateCancellation}
                        disabled={isCancellingOrder}
                        className="px-5 py-3 bg-red-600 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-red-700 transition-all disabled:opacity-60"
                    >
                        {isCancellingOrder ? 'Erstelle Storno...' : 'Storno erstellen'}
                    </button>
                </div>
            </div>
        </div>
      )}

      {showCorrectionModal && selectedOrder && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                        <h3 className="font-black text-lg text-slate-900">Rechnungskorrektur erstellen</h3>
                        <p className="text-sm text-slate-500 mt-1">
                            Korrigieren Sie optional den Rechnungsempfänger (Name) UND/ODER die Rechnungsadresse. Es wird automatisch eine neue Rechnung mit dem Betreff „Rechnungskorrektur aus {selectedOrder.invoice_number || 'der bestehenden Rechnung'}“ generiert.
                        </p>
                    </div>
                    <button onClick={() => setShowCorrectionModal(false)} className="p-2 hover:bg-slate-100 rounded-full">
                        <X size={20} className="text-slate-400" />
                    </button>
                </div>
                <div className="p-6 overflow-y-auto space-y-5">
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                        <div className="text-[10px] uppercase tracking-widest font-black text-amber-700 mb-1">Aktueller Rechnungsempfänger</div>
                        <div className="text-sm font-bold text-slate-900 mb-2">{selectedOrder.customer_name || '—'}</div>
                        <div className="text-[10px] uppercase tracking-widest font-black text-amber-700 mb-1">Aktuelle Rechnungsadresse</div>
                        <div className="text-sm text-slate-700">{selectedOrder.customer_address || '—'}</div>
                    </div>

                    <div>
                        <label className="block text-xs font-black uppercase tracking-widest text-slate-500 mb-2">Name / Rechnungsempfänger *</label>
                        <input
                            type="text"
                            value={correctionName}
                            onChange={(e) => setCorrectionName(e.target.value)}
                            placeholder="z.B. Max Mustermann GmbH"
                            className="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-black uppercase tracking-widest text-slate-500 mb-2">Straße + Hausnummer *</label>
                        <input
                            type="text"
                            value={correctionStreet}
                            onChange={(e) => setCorrectionStreet(e.target.value)}
                            placeholder="z.B. Musterstraße 12"
                            className="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-black uppercase tracking-widest text-slate-500 mb-2">PLZ *</label>
                            <input
                                type="text"
                                value={correctionZip}
                                onChange={(e) => setCorrectionZip(e.target.value)}
                                placeholder="z.B. 63179"
                                className="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-black uppercase tracking-widest text-slate-500 mb-2">Ort *</label>
                            <input
                                type="text"
                                value={correctionCity}
                                onChange={(e) => setCorrectionCity(e.target.value)}
                                placeholder="z.B. Obertshausen"
                                className="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                            />
                        </div>
                    </div>

                    {/* ============================================================
                         ADMIN ONLY: Positionen manuell ändern
                        ============================================================ */}
                    {isAdmin && (
                        <div className="border-2 border-indigo-200 rounded-2xl bg-indigo-50/40 overflow-hidden">
                            <label className="flex items-center justify-between gap-3 px-5 py-4 cursor-pointer select-none">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shadow-indigo-900/20">
                                        <Edit2 size={18} />
                                    </div>
                                    <div>
                                        <div className="font-black text-[13px] uppercase tracking-wider text-indigo-900">
                                            Positionen / Preise manuell ändern <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-indigo-600 text-white ml-1">NUR ADMIN</span>
                                        </div>
                                        <div className="text-[11px] text-indigo-700 mt-0.5">
                                            {correctionItemsEnabled
                                                ? `${correctionItems.length} Position(en) werden auf der Korrektur-Rechnung angezeigt`
                                                : 'Deaktiviert → Korrektur nutzt originale Positionen der Bestellung'}
                                        </div>
                                    </div>
                                </div>
                                <input
                                    type="checkbox"
                                    className="w-5 h-5 text-indigo-600 rounded border-indigo-300 focus:ring-indigo-500"
                                    checked={correctionItemsEnabled}
                                    onChange={(e) => {
                                        setCorrectionItemsEnabled(e.target.checked);
                                        if (e.target.checked && correctionItems.length === 0) {
                                            const total = Number(selectedOrder?.total_amount ?? 0);
                                            const shipping = Number(selectedOrder?.shipping_costs ?? 0);
                                            const netto = +(Math.max(0, total - shipping)).toFixed(2);
                                            setCorrectionItems([{
                                                _id: `man-${Date.now()}`,
                                                item_name: 'Position 1',
                                                quantity: 1,
                                                price: netto,
                                                color: null,
                                                size: null,
                                                item_number: null,
                                                notes: null
                                            }]);
                                        }
                                    }}
                                />
                            </label>

                            {correctionItemsEnabled && (
                                <div className="border-t border-indigo-200 bg-white p-5 space-y-4">
                                    {/* Spalten-Header */}
                                    <div className="grid grid-cols-12 gap-3 px-1 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                        <div className="col-span-5">Artikelname *</div>
                                        <div className="col-span-2 text-center">Menge</div>
                                        <div className="col-span-2 text-right">Einzelpreis</div>
                                        <div className="col-span-2 text-right">Summe</div>
                                        <div className="col-span-1"></div>
                                    </div>

                                    {correctionItems.map((it, idx) => {
                                        const qty = Math.max(1, Number(it.quantity) || 1);
                                        const price = Number(it.price) >= 0 ? Number(it.price) : 0;
                                        const sum = +(qty * price).toFixed(2);
                                        return (
                                            <div key={it._id} className="grid grid-cols-12 gap-3 items-center bg-slate-50 hover:bg-slate-100 transition-colors rounded-xl px-3 py-3 border border-slate-200">
                                                <div className="col-span-5">
                                                    <input
                                                        type="text"
                                                        value={it.item_name}
                                                        onChange={(e) => setCorrectionItems(prev => prev.map(x => x._id === it._id ? { ...x, item_name: e.target.value } : x))}
                                                        placeholder="z.B. Trainerset Home"
                                                        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                                                    />
                                                </div>
                                                <div className="col-span-2 text-center">
                                                    <input
                                                        type="number"
                                                        min={1}
                                                        step={1}
                                                        value={it.quantity}
                                                        onChange={(e) => setCorrectionItems(prev => prev.map(x => x._id === it._id ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x))}
                                                        className="w-full text-center border border-slate-300 rounded-lg px-3 py-2 text-sm font-bold bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                                                    />
                                                </div>
                                                <div className="col-span-2">
                                                    <div className="relative">
                                                        <input
                                                            type="number"
                                                            min={0}
                                                            step="0.01"
                                                            value={it.price}
                                                            onChange={(e) => setCorrectionItems(prev => prev.map(x => x._id === it._id ? { ...x, price: +(Number(e.target.value || 0).toFixed(2)) } : x))}
                                                            className="w-full text-right border border-slate-300 rounded-lg px-3 py-2 pl-6 text-sm font-bold bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                                                        />
                                                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">€</span>
                                                    </div>
                                                </div>
                                                <div className="col-span-2 text-right text-sm font-black text-indigo-900 pr-1">
                                                    {sum.toFixed(2).replace('.', ',')} €
                                                </div>
                                                <div className="col-span-1 flex justify-end">
                                                    <button
                                                        type="button"
                                                        onClick={() => setCorrectionItems(prev => prev.length > 1 ? prev.filter(x => x._id !== it._id) : prev)}
                                                        disabled={correctionItems.length <= 1}
                                                        className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                                        title={correctionItems.length <= 1 ? 'Mindestens 1 Position erforderlich' : 'Position entfernen'}
                                                    >
                                                        <Trash2 size={16} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}

                                    {/* Add Row + Summary */}
                                    <div className="flex items-center justify-between gap-4 pt-2">
                                        <button
                                            type="button"
                                            onClick={() => setCorrectionItems(prev => [...prev, {
                                                _id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                                                item_name: '',
                                                quantity: 1,
                                                price: 0,
                                                color: null,
                                                size: null,
                                                item_number: null,
                                                notes: null
                                            }])}
                                            className="px-4 py-2 rounded-xl bg-white border border-indigo-300 text-indigo-700 font-bold uppercase tracking-widest text-[10px] hover:bg-indigo-50 transition-colors flex items-center"
                                        >
                                            <Plus size={14} className="mr-1.5" />
                                            Position hinzufügen
                                        </button>
                                        <div className="text-right">
                                            <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">Summe Positionen (Netto)</div>
                                            <div className="text-xl font-black text-indigo-900 mt-1">
                                                {correctionItems.reduce((acc, it) => acc + (Math.max(1, Number(it.quantity) || 1) * (Number(it.price) >= 0 ? Number(it.price) : 0)), 0).toFixed(2).replace('.', ',')} €
                                            </div>
                                            <div className="text-[10px] text-slate-500 mt-0.5">
                                                Versandkosten + MwSt werden automatisch aus Original-Bestellung übernommen
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <div>
                        <label className="block text-xs font-black uppercase tracking-widest text-slate-500 mb-2">Notiz / Grund der Korrektur (optional)</label>
                        <textarea
                            value={correctionNote}
                            onChange={(e) => setCorrectionNote(e.target.value)}
                            placeholder="z.B. Falscher Name / Adresse vom Kunden übermittelt"
                            rows={3}
                            className="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500 resize-none"
                        />
                    </div>
                </div>
                <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
                    <button onClick={() => setShowCorrectionModal(false)} className="px-5 py-3 bg-white border border-slate-300 text-slate-700 rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-slate-50 transition-all">
                        Abbrechen
                    </button>
                    <button
                        onClick={handleSaveCorrection}
                        disabled={isSavingCorrection || !correctionName.trim() || !correctionStreet.trim() || !correctionZip.trim() || !correctionCity.trim()}
                        className="px-5 py-3 bg-amber-600 text-white rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-amber-700 transition-all disabled:opacity-60 disabled:cursor-not-allowed flex items-center"
                    >
                        {isSavingCorrection ? (
                            <>
                                <RefreshCw size={16} className="mr-2 animate-spin" />
                                Erstelle Korrektur...
                            </>
                        ) : (
                            <>
                                <Save size={16} className="mr-2" />
                                Korrektur speichern
                            </>
                        )}
                    </button>
                </div>
            </div>
        </div>
      )}

      {/* Product Assign Modal */}
      {showProductModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[80vh] flex flex-col">
                <div className="p-4 border-b flex justify-between items-center">
                    <h3 className="font-bold text-lg">Produkt hinzufügen</h3>
                    <button onClick={() => setShowProductModal(false)}><X size={20} className="text-slate-400" /></button>
                </div>
                <div className="p-4 border-b bg-gray-50">
                    {/* Create New Button */}
                    <button 
                        onClick={() => {
                            setShowProductModal(false);
                            setIsCreateMode(true);
                            setEditorAssignment({}); // Empty object triggers create mode logic
                        }}
                        className="w-full bg-white border-2 border-dashed border-blue-300 text-blue-600 p-3 rounded-lg flex items-center justify-center hover:bg-blue-50 transition-colors mb-4 font-bold"
                    >
                        <Plus size={20} className="mr-2" />
                        Neues manuelles Produkt erstellen
                    </button>

                    <div className="relative">
                        <Search size={18} className="absolute left-3 top-2.5 text-slate-400" />
                        <input 
                            type="text" 
                            placeholder="Vorhandenes Produkt suchen..."
                            className="w-full pl-10 border border-slate-300 rounded-lg p-2"
                            value={assignProductSearch}
                            onChange={(e) => setAssignProductSearch(e.target.value)}
                        />
                    </div>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-2">
                    {availableProducts.map(p => (
                        <div key={p.id} className="flex items-center justify-between p-3 hover:bg-slate-50 rounded-lg border border-transparent hover:border-slate-200 transition-all">
                            <div className="flex items-center space-x-3">
                                <div className="h-10 w-10 bg-slate-100 rounded flex items-center justify-center">
                                    {p.files && p.files[0] && (p.files[0].thumbnail_url || p.files[0].file_url) ? (
                                        <img src={p.files[0].thumbnail_url || p.files[0].file_url} className="h-full w-full object-contain" loading="lazy" decoding="async" />
                                    ) : <ImageIcon size={16} className="text-slate-400" />}
                                </div>
                                <div>
                                    <p className="font-medium text-sm">{p.name}</p>
                                    <p className="text-xs text-slate-500">{p.product_number}</p>
                                </div>
                            </div>
                            <button onClick={() => handleAssignProduct(p)} className="text-green-600 hover:bg-green-50 p-2 rounded-full">
                                <Plus size={20} />
                            </button>
                        </div>
                    ))}
                    {availableProducts.length === 0 && <p className="text-center text-slate-500 py-4">Keine passenden Produkte gefunden.</p>}
                </div>
            </div>
        </div>
      )}

      {/* Weight Confirmation Modal */}
      {showWeightModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden transform transition-all">
                <div className="bg-slate-800 p-4 flex justify-between items-center">
                    <h3 className="font-bold text-white flex items-center">
                        <Truck size={20} className="mr-2" /> 
                        DHL Label erstellen
                    </h3>
                    <button onClick={() => setShowWeightModal(false)} className="text-slate-400 hover:text-white transition-colors">
                        <X size={20} />
                    </button>
                </div>
                
                <div className="p-6">
                    <div className="mb-6">
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Empfänger</div>
                        <div className="grid grid-cols-1 gap-3">
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">Name</label>
                                <input
                                    type="text"
                                    className="w-full border border-slate-200 rounded-lg p-2 text-sm text-slate-800 focus:border-slate-800 focus:outline-none"
                                    value={recipientName}
                                    onChange={(e) => setRecipientName(e.target.value)}
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">Straße & Hausnummer</label>
                                <input
                                    type="text"
                                    className="w-full border border-slate-200 rounded-lg p-2 text-sm text-slate-800 focus:border-slate-800 focus:outline-none"
                                    value={recipientStreet}
                                    onChange={(e) => setRecipientStreet(e.target.value)}
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-600 mb-1">PLZ</label>
                                    <input
                                        type="text"
                                        className="w-full border border-slate-200 rounded-lg p-2 text-sm text-slate-800 focus:border-slate-800 focus:outline-none"
                                        value={recipientZip}
                                        onChange={(e) => setRecipientZip(e.target.value)}
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-600 mb-1">Ort</label>
                                    <input
                                        type="text"
                                        className="w-full border border-slate-200 rounded-lg p-2 text-sm text-slate-800 focus:border-slate-800 focus:outline-none"
                                        value={recipientCity}
                                        onChange={(e) => setRecipientCity(e.target.value)}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="bg-blue-50 border border-blue-100 rounded-lg p-4 mb-6">
                        <p className="text-sm text-blue-800 font-medium mb-1">Automatische Berechnung:</p>
                        <p className="text-xs text-blue-600">
                            Das System hat basierend auf den Artikeln und der Verpackung ein Gewicht von 
                            <span className="font-bold text-blue-900 mx-1 text-base">{manualWeight.toFixed(3)} kg</span>
                            ermittelt.
                        </p>
                    </div>

                    <label className="block text-sm font-bold text-slate-700 mb-2">
                        Tatsächliches Versandgewicht (kg)
                    </label>
                    <div className="relative">
                        <input 
                            type="number" 
                            step="0.001"
                            className="w-full border-2 border-slate-200 rounded-lg p-3 text-lg font-bold text-slate-800 focus:border-slate-800 focus:outline-none transition-colors"
                            value={manualWeight}
                            onChange={(e) => setManualWeight(parseFloat(e.target.value))}
                        />
                        <span className="absolute right-4 top-3.5 text-slate-400 font-bold">kg</span>
                    </div>
                    <p className="text-xs text-slate-400 mt-2">
                        Bitte korrigieren Sie den Wert, falls er von der Realität abweicht. Dieses Gewicht wird final an DHL übermittelt.
                    </p>
                </div>

                <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end space-x-3">
                    <button 
                        onClick={() => setShowWeightModal(false)}
                        className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-200 rounded-lg transition-colors text-sm"
                    >
                        Abbrechen
                    </button>
                    <button 
                        onClick={handleConfirmWeight}
                        className="px-6 py-2 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 transition-colors shadow-lg shadow-green-200 text-sm flex items-center"
                    >
                        <Truck size={16} className="mr-2" />
                        Label jetzt kaufen
                    </button>
                </div>
            </div>
        </div>
      )}

      {/* Pickup Ready Modal */}
      {showPickupReadyModal && pendingPickupOrder && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden transform transition-all">
                <div className="bg-gradient-to-r from-orange-500 to-orange-600 p-5 flex justify-between items-center">
                    <h3 className="font-bold text-white flex items-center text-lg">
                        <MapPin size={22} className="mr-2" /> 
                        Abholung bereit machen
                    </h3>
                    <button onClick={() => setShowPickupReadyModal(false)} className="text-orange-100 hover:text-white transition-colors">
                        <X size={22} />
                    </button>
                </div>
                
                <div className="p-6 space-y-6">
                    <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                        <div className="text-xs font-black uppercase tracking-wider text-orange-700 mb-1">Bestellung</div>
                        <div className="font-black text-slate-800 text-lg">#{pendingPickupOrder.order_number}</div>
                        <div className="text-sm text-slate-600 mt-1">{pendingPickupOrder.customer_name} · {pendingPickupOrder.customer_email}</div>
                    </div>

                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-800">
                        <strong>Hinweis:</strong> Lässt du die Felder leer, werden automatisch ein zufälliger Abholcode (Format <code className="bg-blue-100 px-1 rounded">MT-1234</code>) und eine Fachnummer (Fach 1–30) generiert und an den Kunden per E-Mail gesendet.
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-black uppercase tracking-wider text-slate-500 mb-2">
                                Abholcode
                            </label>
                            <input
                                type="text"
                                className="w-full border-2 border-slate-200 rounded-lg p-3 text-xl font-black font-mono text-slate-800 focus:border-orange-500 focus:outline-none transition-colors text-center"
                                value={pickupCode}
                                onChange={(e) => setPickupCode(e.target.value)}
                                placeholder="z.B. MT-1234"
                            />
                            <p className="text-[10px] text-slate-400 mt-1 text-center">Leer lassen für Auto-Generierung</p>
                        </div>
                        <div>
                            <label className="block text-xs font-black uppercase tracking-wider text-slate-500 mb-2">
                                Fachnummer
                            </label>
                            <input
                                type="text"
                                className="w-full border-2 border-slate-200 rounded-lg p-3 text-xl font-black text-slate-800 focus:border-orange-500 focus:outline-none transition-colors text-center"
                                value={pickupCompartment}
                                onChange={(e) => setPickupCompartment(e.target.value)}
                                placeholder="z.B. Fach 12"
                            />
                            <p className="text-[10px] text-slate-400 mt-1 text-center">Leer lassen für Auto-Generierung</p>
                        </div>
                    </div>
                </div>

                <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end space-x-3">
                    <button 
                        onClick={() => setShowPickupReadyModal(false)}
                        className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-200 rounded-lg transition-colors text-sm"
                        disabled={isProcessingPickupReady}
                    >
                        Abbrechen
                    </button>
                    <button 
                        onClick={handleMarkPickupReady}
                        disabled={isProcessingPickupReady}
                        className="px-6 py-2 bg-orange-600 text-white font-bold rounded-lg hover:bg-orange-700 transition-colors shadow-lg shadow-orange-200 text-sm flex items-center disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isProcessingPickupReady ? (
                            <>
                                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin mr-2"></div>
                                Wird gesendet...
                            </>
                        ) : (
                            <>
                                <Send size={16} className="mr-2" />
                                Code generieren + Mail senden
                            </>
                        )}
                    </button>
                </div>
            </div>
        </div>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[80vh] flex flex-col overflow-hidden">
                <div className="p-4 border-b flex justify-between items-center bg-slate-50">
                    <div>
                        <h3 className="font-bold text-lg text-slate-800">Produkte aus anderem Shop importieren</h3>
                        <p className="text-xs text-slate-500">Kopieren Sie Produkte als Vorlage. Die Kopie ist eigenständig und nicht verknüpft.</p>
                    </div>
                    <button onClick={() => setShowImportModal(false)} className="p-2 hover:bg-slate-200 rounded-full transition-colors">
                        <X size={20} className="text-slate-500" />
                    </button>
                </div>
                
                <div className="p-4 border-b bg-white">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Quell-Shop auswählen</label>
                    <select 
                        className="w-full border border-slate-300 rounded-lg p-3 text-slate-700 font-medium focus:ring-2 focus:ring-blue-100 outline-none"
                        value={sourceShopId}
                        onChange={(e) => setSourceShopId(e.target.value)}
                    >
                        <option value="">-- Bitte wählen --</option>
                        {shops.filter(s => s.id !== shopId).map(s => (
                            <option key={s.id} value={s.id}>{s.name} (/shop/{s.domain_slug})</option>
                        ))}
                    </select>
                </div>

                <div className="flex-1 overflow-y-auto p-4 bg-slate-50">
                    {sourceShopId ? (
                        <div className="space-y-3">
                            {sourceShopProducts.length === 0 ? (
                                <div className="text-center py-12">
                                    <ShoppingBag size={48} className="mx-auto mb-4 text-slate-300" />
                                    <p className="text-slate-500 font-medium">Dieser Shop hat keine Produkte.</p>
                                </div>
                            ) : (
                                sourceShopProducts.map(p => (
                                    <div key={p.id} className="bg-white p-4 rounded-xl border border-slate-200 flex items-center justify-between hover:shadow-md transition-all group">
                                        <div className="flex items-center space-x-4">
                                            <div className="h-12 w-12 bg-slate-100 rounded-lg flex items-center justify-center overflow-hidden border border-slate-100">
                                                {p.files && p.files[0] ? (
                                                    <img src={p.files[0].thumbnail_url || p.files[0].file_url} className="h-full w-full object-cover" loading="lazy" decoding="async" />
                                                ) : <ImageIcon size={20} className="text-slate-300" />}
                                            </div>
                                            <div>
                                                <p className="font-bold text-slate-800">{p.product_name}</p>
                                                <div className="flex items-center space-x-2 text-xs text-slate-500">
                                                    <span className="bg-slate-100 px-1.5 py-0.5 rounded font-mono">{p.product_number}</span>
                                                    {p.category_name && <span>in {p.category_name}</span>}
                                                </div>
                                            </div>
                                        </div>
                                        <button 
                                            onClick={() => handleImportProduct(p)}
                                            disabled={isImporting === p.id}
                                            className={`px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider transition-all flex items-center shadow-sm ${
                                                isImporting === p.id 
                                                ? 'bg-slate-100 text-slate-400 cursor-wait' 
                                                : 'bg-white border border-slate-200 text-slate-600 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200'
                                            }`}
                                        >
                                            {isImporting === p.id ? (
                                                <RefreshCw size={14} className="animate-spin mr-2" />
                                            ) : (
                                                <Plus size={14} className="mr-2" />
                                            )}
                                            {isImporting === p.id ? 'Import...' : 'Kopieren'}
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center h-full text-slate-400">
                            <Layers size={48} className="mb-4 opacity-20" />
                            <p className="font-medium">Wählen Sie oben einen Shop aus,</p>
                            <p className="text-sm">um dessen Produkte anzuzeigen.</p>
                        </div>
                    )}
                </div>
                
                <div className="p-4 border-t bg-white flex justify-end">
                    <button onClick={() => setShowImportModal(false)} className="px-6 py-2 bg-slate-100 text-slate-600 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm">
                        Schließen
                    </button>
                </div>
            </div>
        </div>
      )}

      {/* Editor Modal */}
      {(editorAssignment || isCreateMode) && (
        <ProductEditorModal 
            isOpen={!!editorAssignment || isCreateMode}
            assignment={isCreateMode ? undefined : editorAssignment}
            shopId={shopId!}
            categories={categories}
            customerId={shop.customer_id} // Pass customer ID for manual product creation
            donationEnabled={!!(shop as any).donations_enabled}
            onClose={() => {
                setEditorAssignment(null);
                setIsCreateMode(false);
            }}
            onSave={handleUpdateProduct}
            onCreate={handleCreateProduct}
        />
      )}
    </div>
  );
};

export default ShopDashboard;
