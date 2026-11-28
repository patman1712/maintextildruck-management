import { useAppStore, Order, OrderItem, OrderSteps } from "@/store";
import { Folder, Search, Filter, Calendar, User, Eye, Printer, MoreHorizontal, Settings, CheckCircle, FileText, Edit, PenTool, Archive, Link2, Clock3, XCircle, Info, RefreshCw, X, DownloadCloud, ShoppingCart, Package, PackageCheck, Truck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

type WareStatus = {
    label: string;
    title: string;
    pillClass: string;
    iconClass: string;
    Icon: any;
    total: number;
    received: number;
    ordered: number;
    pending: number;
};

// Warenstatus eines Auftrags anhand der Artikel-Status ableiten
function getWareStatus(items?: OrderItem[]): WareStatus | null {
    const list = items || [];
    if (list.length === 0) return null;

    const total = list.length;
    const received = list.filter(i => i.status === 'received').length;
    const ordered = list.filter(i => i.status === 'ordered').length;
    const pending = total - received - ordered;

    if (received === total) {
        return {
            label: 'Alle Waren erhalten',
            title: `Alle ${total} Artikel erhalten`,
            pillClass: 'bg-green-50 text-green-700 border-green-200',
            iconClass: 'text-green-600',
            Icon: PackageCheck,
            total, received, ordered, pending
        };
    }
    if (received > 0) {
        return {
            label: `Teilweise erhalten (${received}/${total})`,
            title: `${received} von ${total} Artikeln erhalten – Rest noch offen`,
            pillClass: 'bg-blue-50 text-blue-700 border-blue-200',
            iconClass: 'text-blue-600',
            Icon: Truck,
            total, received, ordered, pending
        };
    }
    if (ordered > 0) {
        return {
            label: `Bestellt (${ordered}/${total})`,
            title: `${ordered} von ${total} Artikeln bestellt – noch nichts erhalten`,
            pillClass: 'bg-amber-50 text-amber-700 border-amber-200',
            iconClass: 'text-amber-600',
            Icon: ShoppingCart,
            total, received, ordered, pending
        };
    }
    return {
        label: 'Noch nicht bestellt',
        title: `Keiner der ${total} Artikel wurde bestellt`,
        pillClass: 'bg-red-50 text-red-700 border-red-200',
        iconClass: 'text-red-600',
        Icon: Package,
        total, received, ordered, pending
    };
}

function WareStatusIndicator({ items }: { items?: OrderItem[] }) {
    const status = getWareStatus(items);
    if (!status) return <span className="text-sm text-gray-300">—</span>;

    const { Icon, total, received, ordered, pending } = status;
    const pct = (n: number) => `${(n / total) * 100}%`;

    return (
        <div className="flex flex-col gap-1" title={status.title}>
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${status.pillClass}`}>
                <Icon size={12} className={status.iconClass} />
                {status.label}
            </span>
            <div className="flex h-1.5 w-24 overflow-hidden rounded-full bg-gray-100">
                {received > 0 && <span className="bg-green-500" style={{ width: pct(received) }} />}
                {ordered > 0 && <span className="bg-amber-400" style={{ width: pct(ordered) }} />}
                {pending > 0 && <span className="bg-red-400" style={{ width: pct(pending) }} />}
            </div>
        </div>
    );
}

export default function OrderList({ filter, source }: { filter?: "active" | "completed", source?: "manual" | "online" }) {
  const navigate = useNavigate();
  const location = useLocation();
  const orders = useAppStore((state) => state.orders);
  const loading = useAppStore((state) => state.loading);
  const fetchData = useAppStore((state) => state.fetchData);
  const toggleOrderStep = useAppStore((state) => state.toggleOrderStep);
  const updateOrder = useAppStore((state) => state.updateOrder);
  const currentUser = useAppStore((state) => state.currentUser);
  const listStateKey = useMemo(() => `ordersListState:${location.pathname}`, [location.pathname]);
  const urlParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [searchTerm, setSearchTerm] = useState(() => {
      try {
          const raw = sessionStorage.getItem(`ordersListState:${window.location.pathname}`);
          if (raw) {
              const parsed = JSON.parse(raw);
              if (typeof parsed?.q === 'string') return parsed.q;
          }
      } catch {}
      return urlParams.get('q') || "";
  });
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "completed">(() => {
      if (filter) return filter;
      try {
          const raw = sessionStorage.getItem(`ordersListState:${window.location.pathname}`);
          if (raw) {
              const parsed = JSON.parse(raw);
              const s = parsed?.status;
              if (s === 'all' || s === 'active' || s === 'completed') return s;
          }
      } catch {}
      const s = urlParams.get('status');
      return s === 'all' || s === 'active' || s === 'completed' ? s : 'active';
  });
  const [printDateSort, setPrintDateSort] = useState<"none" | "asc" | "desc">(() => {
      try {
          const raw = sessionStorage.getItem(`ordersListState:${window.location.pathname}`);
          if (raw) {
              const parsed = JSON.parse(raw);
              const s = parsed?.printSort;
              if (s === 'none' || s === 'asc' || s === 'desc') return s;
          }
      } catch {}
      return 'none';
  });
  const [approvalInfoOrder, setApprovalInfoOrder] = useState<Order | null>(null);

  const [statusUpdateModal, setStatusUpdateModal] = useState<{ order: Order, isOpen: boolean } | null>(null);
  const [importSingleModal, setImportSingleModal] = useState(false);
  const [importOrderNumber, setImportOrderNumber] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [productionModal, setProductionModal] = useState<{ order: Order; selection: 'complete' | 'partial' } | null>(null);
  const [productionSaving, setProductionSaving] = useState(false);
  const [invoiceMetaModal, setInvoiceMetaModal] = useState<{ order: Order; invoiceReference: string; note: string } | null>(null);
  const [invoiceMetaSaving, setInvoiceMetaSaving] = useState(false);

  const handleShopwareSync = async () => {
    if (!confirm('Möchten Sie jetzt Bestellungen aus Shopware abrufen? Nur bezahlte und offene Bestellungen werden importiert.')) return;
    
    try {
        const res = await fetch('/api/shopware/sync-orders', { method: 'POST' });
        const data = await res.json();
        
        if (data.success) {
            let msg = `Synchronisation erfolgreich!\n${data.count} Bestellungen importiert.`;
            if (data.errors?.length > 0) {
                msg += `\nFehler: ${JSON.stringify(data.errors)}`;
            }
            if (data.debug?.length > 0) {
                msg += `\nDebug Info: ${data.debug.join('\n')}`;
            }
            alert(msg);
            fetchData(); // Refresh list
        } else {
            alert('Fehler: ' + data.error);
        }
    } catch (err) {
        alert('Netzwerkfehler beim Synchronisieren');
        console.error(err);
    }
  };

  const scrollKey = useMemo(() => `ordersListScroll:${location.pathname}`, [location.pathname]);

  useEffect(() => {
      try {
          const raw = sessionStorage.getItem(listStateKey);
          if (raw) {
              const parsed = JSON.parse(raw);
              if (typeof parsed?.q === 'string') setSearchTerm(parsed.q);
              if (!filter) {
                  const s = parsed?.status;
                  if (s === 'all' || s === 'active' || s === 'completed') setStatusFilter(s);
              }
              return;
          }
      } catch {}

      const nextSearchTerm = urlParams.get('q') || "";
      setSearchTerm(nextSearchTerm);
      if (!filter) {
          const s = urlParams.get('status');
          const nextStatus: any = s === 'all' || s === 'active' || s === 'completed' ? s : 'active';
          setStatusFilter(nextStatus);
      }
  }, [filter, listStateKey, urlParams]);

  useEffect(() => {
      const payload: any = { q: searchTerm };
      if (!filter) payload.status = statusFilter;
      payload.printSort = printDateSort;
      try {
          sessionStorage.setItem(listStateKey, JSON.stringify(payload));
      } catch {}
  }, [filter, listStateKey, searchTerm, statusFilter, printDateSort]);

  useEffect(() => {
      const restoreKey = sessionStorage.getItem('ordersListRestoreKey');
      if (restoreKey !== scrollKey) return;
      const y = Number(sessionStorage.getItem(scrollKey) || '0');
      sessionStorage.removeItem('ordersListRestoreKey');
      requestAnimationFrame(() => {
          window.scrollTo(0, Math.max(0, y));
      });
  }, [scrollKey]);

  const handleOpenOrder = (orderId: string) => {
      sessionStorage.setItem('ordersListRestoreKey', scrollKey);
      sessionStorage.setItem(scrollKey, String(window.scrollY || 0));
      navigate(`/dashboard/orders/${orderId}`);
  };

  const handleImportSingle = async () => {
      if (!importOrderNumber.trim()) return;
      setImportLoading(true);
      try {
          const res = await fetch('/api/shopware/import-single', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ orderNumber: importOrderNumber })
          });
          const data = await res.json();
          if (data.success) {
              alert(data.message);
              setImportSingleModal(false);
              setImportOrderNumber("");
              fetchData();
          } else {
              alert('Fehler: ' + data.error);
          }
      } catch (e: any) {
          alert('Import Fehler: ' + e.message);
      } finally {
          setImportLoading(false);
      }
  };

  const ImportSingleModal = () => {
      if (!importSingleModal) return null;
      return (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setImportSingleModal(false)}>
            <div className="bg-white rounded-lg shadow-xl max-w-sm w-full p-6 relative" onClick={e => e.stopPropagation()}>
                <button 
                  className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"
                  onClick={() => setImportSingleModal(false)}
                >
                  <X size={20} />
                </button>
                <h3 className="text-lg font-bold text-gray-900 mb-4">Einzelne Bestellung importieren</h3>
                <p className="text-sm text-gray-500 mb-4">
                    Geben Sie die Bestellnummer (z.B. 20005) ein, um sie gezielt aus Shopware zu laden.
                </p>
                <input 
                    type="text" 
                    placeholder="Bestellnummer" 
                    className="w-full border border-gray-300 rounded-md px-3 py-2 mb-4 focus:ring-blue-500 focus:border-blue-500"
                    value={importOrderNumber}
                    onChange={e => setImportOrderNumber(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                    <button onClick={() => setImportSingleModal(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded">Abbrechen</button>
                    <button 
                        onClick={handleImportSingle} 
                        disabled={importLoading}
                        className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 flex items-center"
                    >
                        {importLoading && <RefreshCw className="animate-spin mr-2" size={16} />}
                        Importieren
                    </button>
                </div>
            </div>
          </div>
      );
  };

  const handleUpdateStatus = async (orderId: string, newStatus: string, syncShopware: boolean) => {
    try {
        const payload: any = { orderId, status: newStatus };
        
        if (syncShopware) {
            // Map internal status to Shopware status
            let swStatus = '';
            switch(newStatus) {
                case 'active': swStatus = 'in_progress'; break;
                case 'completed': swStatus = 'completed'; break;
                case 'cancelled': swStatus = 'cancelled'; break;
                default: swStatus = 'open';
            }
            payload.shopwareStatus = swStatus;
        }

        const res = await fetch('/api/shopware/update-order-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        const data = await res.json();
        
        if (data.success) {
            if (data.message && data.message.includes('Shopware update failed')) {
                alert('Warnung: ' + data.message);
            } else {
                // alert('Status aktualisiert');
            }
            fetchData();
            setStatusUpdateModal(null);
        } else {
            alert('Fehler: ' + data.error);
        }
    } catch (err) {
        console.error(err);
        alert('Fehler beim Status-Update');
    }
  };

  const StatusModal = () => {
      if (!statusUpdateModal || !statusUpdateModal.isOpen) return null;
      const { order } = statusUpdateModal;
      const [selectedStatus, setSelectedStatus] = useState(order.status);
      const [syncShopware, setSyncShopware] = useState(!!order.shopwareOrderId);

      return (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setStatusUpdateModal(null)}>
            <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 relative" onClick={e => e.stopPropagation()}>
                <button 
                  className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"
                  onClick={() => setStatusUpdateModal(null)}
                >
                  <X size={20} />
                </button>
                
                <h3 className="text-lg font-bold text-gray-900 mb-4">Status ändern</h3>
                
                <div className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Neuer Status</label>
                        <select 
                            className="w-full border-gray-300 rounded-md shadow-sm focus:ring-red-500 focus:border-red-500"
                            value={selectedStatus}
                            onChange={(e) => setSelectedStatus(e.target.value as any)}
                        >
                            <option value="active">In Bearbeitung</option>
                            <option value="completed">Abgeschlossen</option>
                            <option value="cancelled">Storniert</option>
                        </select>
                    </div>

                    {order.shopwareOrderId && (
                        <div className="flex items-center">
                            <input
                                id="sync-sw"
                                type="checkbox"
                                className="h-4 w-4 text-red-600 focus:ring-red-500 border-gray-300 rounded"
                                checked={syncShopware}
                                onChange={(e) => setSyncShopware(e.target.checked)}
                            />
                            <label htmlFor="sync-sw" className="ml-2 block text-sm text-gray-900">
                                Auch an Shopware senden
                            </label>
                        </div>
                    )}
                    
                    <div className="flex justify-end gap-3 mt-6">
                        <button 
                            onClick={() => setStatusUpdateModal(null)}
                            className="px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                        >
                            Abbrechen
                        </button>
                        <button 
                            onClick={() => handleUpdateStatus(order.id, selectedStatus, syncShopware)}
                            className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
                        >
                            Speichern
                        </button>
                    </div>
                </div>
            </div>
          </div>
      );
  };

  const handleShareProof = async (orderId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await fetch(`/api/orders/${orderId}/generate-token`, { method: 'POST' });
      
      if (!res.ok) {
        const text = await res.text();
        console.error("Share Proof Error:", text);
        alert(`Fehler (${res.status}): ${text.substring(0, 100)}`);
        return;
      }

      const data = await res.json();
      if (data.success) {
        const link = `${window.location.origin}/proof/${data.token}`;
        
        try {
          await navigator.clipboard.writeText(link);
          alert("Link für digitalen Abzug in die Zwischenablage kopiert!");
        } catch (clipboardError) {
          console.warn("Clipboard access denied, falling back to prompt", clipboardError);
          window.prompt("Bitte Link kopieren:", link);
        }

        // Refresh orders to show "pending" status if it changed
        fetchData();
      } else {
        alert("Fehler: " + data.error);
      }
    } catch (err: any) {
      console.error(err);
      alert("Netzwerkfehler: " + err.message);
    }
  };

  const getProductionStatusLabel = (status?: Order['productionStatus'] | null, produced?: boolean) => {
    if (status === 'complete') return 'Vollständig produziert';
    if (status === 'partial') return 'Teilweise produziert';
    if (produced) return 'Produziert';
    return null;
  };

  const getProductionStatusClass = (status?: Order['productionStatus'] | null, produced?: boolean) => {
    if (status === 'complete') return 'bg-purple-100 text-purple-800 border-purple-200';
    if (status === 'partial') return 'bg-amber-100 text-amber-800 border-amber-200';
    if (produced) return 'bg-gray-100 text-gray-700 border-gray-200';
    return '';
  };

  const openProductionModal = (order: Order) => {
    setProductionModal({
      order,
      selection: order.productionStatus === 'partial' ? 'partial' : 'complete'
    });
  };

  const handleProducedStepClick = async (order: Order) => {
    openProductionModal(order);
  };

  const saveProductionStatus = async () => {
    if (!productionModal) return;

    const order = productionModal.order;
    const nextSteps = order.steps?.produced ? order.steps : { ...order.steps, produced: true };

    let nextStatus = order.status;
    if (!order.steps?.produced) {
      if (nextSteps.processing && nextSteps.produced && nextSteps.invoiced) {
        nextStatus = 'completed';
      } else if (order.status === 'completed') {
        nextStatus = 'active';
      }
    }

    setProductionSaving(true);
    try {
      await updateOrder(order.id, {
        steps: nextSteps,
        status: nextStatus,
        productionStatus: productionModal.selection
      });
      await fetchData();
      setProductionModal(null);
    } catch (error: any) {
      alert(error?.message || 'Produktionsstatus konnte nicht gespeichert werden.');
    } finally {
      setProductionSaving(false);
    }
  };

  const clearProductionStatus = async () => {
    if (!productionModal) return;

    const order = productionModal.order;
    const nextSteps = { ...order.steps, produced: false };
    let nextStatus = order.status;
    if (nextSteps.processing && nextSteps.produced && nextSteps.invoiced) {
      nextStatus = 'completed';
    } else if (order.status === 'completed') {
      nextStatus = 'active';
    }

    setProductionSaving(true);
    try {
      await updateOrder(order.id, {
        steps: nextSteps,
        status: nextStatus,
        productionStatus: null
      });
      await fetchData();
      setProductionModal(null);
    } catch (error: any) {
      alert(error?.message || 'Produktionsstatus konnte nicht zurückgesetzt werden.');
    } finally {
      setProductionSaving(false);
    }
  };

  const openInvoiceMetaModal = (order: Order) => {
    setInvoiceMetaModal({
      order,
      invoiceReference: order.manualInvoiceReference || "",
      note: order.manualInvoiceNote || ""
    });
  };

  const handleInvoiceStepClick = async (order: Order) => {
    if (order.steps?.invoiced) {
      await toggleOrderStep(order.id, 'invoiced');
      return;
    }
    openInvoiceMetaModal(order);
  };

  const saveInvoiceMeta = async () => {
    if (!invoiceMetaModal) return;
    const reference = invoiceMetaModal.invoiceReference.trim();
    const note = invoiceMetaModal.note.trim();
    if (!reference && !note) {
      alert('Bitte Rechnungsnummer oder Notiz eintragen.');
      return;
    }

    const order = invoiceMetaModal.order;
    const nowIso = order.invoicedAt || new Date().toISOString();
    const who = order.invoicedBy || currentUser?.name || currentUser?.username || 'Unbekannt';
    const nextSteps = order.steps?.invoiced ? order.steps : { ...order.steps, invoiced: true };

    let nextStatus = order.status;
    if (!order.steps?.invoiced) {
      if (nextSteps.processing && nextSteps.produced && nextSteps.invoiced) {
        nextStatus = 'completed';
      } else if (order.status === 'completed') {
        nextStatus = 'active';
      }
    }

    setInvoiceMetaSaving(true);
    try {
      await updateOrder(order.id, {
        steps: nextSteps,
        status: nextStatus,
        invoicedAt: nowIso,
        invoicedBy: who,
        manualInvoiceReference: reference,
        manualInvoiceNote: note
      });
      await fetchData();
      setInvoiceMetaModal(null);
    } catch (error: any) {
      alert(error?.message || 'Rechnungsinfo konnte nicht gespeichert werden.');
    } finally {
      setInvoiceMetaSaving(false);
    }
  };

  if (loading) return <div className="p-8 text-center text-gray-500">Lade Aufträge...</div>;

  const effectiveStatusFilter = filter || statusFilter;
  const showInvoiceMeta = effectiveStatusFilter === 'completed';

  const filteredOrders = orders.filter((order) => {
    const q = searchTerm.trim().toLowerCase();
    const title = String(order.title || '').toLowerCase();
    const customer = String((order as any).customerName || (order as any).customer_name || '').toLowerCase();
    const number = String((order as any).orderNumber || (order as any).order_number || '').toLowerCase();
    const matchesSearch = !q || title.includes(q) || customer.includes(q) || number.includes(q);
    
    const matchesStatus = effectiveStatusFilter === "all" || order.status === effectiveStatusFilter;
    
    // Hide archived orders from normal lists unless specifically requested (though we don't have a UI for archived yet)
    // Archived orders are "hidden" storage orders for direct uploads
    if (order.status === 'archived') return false;
    
    // Source Filter (Manual vs Online)
    // We do strict checking on shopwareOrderId.
    // However, sometimes undefined/null/empty string might be tricky if data structure varies.
    // Let's make it very explicit.
    
    const hasShopwareId = order.shopwareOrderId && typeof order.shopwareOrderId === 'string' && order.shopwareOrderId.trim().length > 0;

    // Filter by Source first to avoid cross-contamination
    if (source === 'online') {
        if (!hasShopwareId) return false;
    } else if (source === 'manual') {
        if (hasShopwareId) return false;
    }
    // If no source specified (legacy view?), maybe show all? But we usually pass source prop now.
    
    // In "active" filter (which is default view), hide completed/archived orders
    if (effectiveStatusFilter === 'active' && (order.status === 'completed' || (order.status as any) === 'archived' || (order.status as any) === 'pending_payment')) return false;
    
    // In "completed" filter, hide active/cancelled
    if (effectiveStatusFilter === 'completed' && order.status !== 'completed' && (order.status as any) !== 'archived') return false;

    // Hide the special "Manual Inventory" order from the list
    if (order.id === 'inventory-manual') return false;
    
    // Hide the special "DTF Manual Queue" order from the list
    if (order.id === 'dtf-manual-queue') return false;

    // Hide manual invoices from Order List (they appear in Invoice List)
    if (order.status === 'manual_invoice') return false;

    return matchesSearch && matchesStatus;
  });

  const visibleOrders = (() => {
    let result = [...filteredOrders];
    // 1. Druckdatum Sortierung (immer vor invoiceMeta anwenden!)
    if (printDateSort !== 'none') {
        const withTs = (o: any) => {
            const v = o?.dtf_printed_at;
            const t = v ? new Date(v).getTime() : NaN;
            // Ohne Druckdatum: bei desc hinten, bei asc vorne
            if (!Number.isFinite(t)) {
                return printDateSort === 'desc' ? -Infinity : Infinity;
            }
            return t;
        };
        if (printDateSort === 'desc') {
            result.sort((a, b) => withTs(b) - withTs(a));
        } else {
            result.sort((a, b) => withTs(a) - withTs(b));
        }
    }
    // 2. InvoiceMeta Sortierung (Fertige Aufträge)
    if (showInvoiceMeta) {
        const withTs = (o: any) => {
            const v = o?.invoicedAt || o?.invoiced_at;
            const t = v ? new Date(v).getTime() : NaN;
            return Number.isFinite(t) ? t : -Infinity;
        };
        result.sort((a, b) => withTs(b) - withTs(a));
    }
    return result;
  })();

  const StepButton = ({ active, onClick, icon: Icon, label, colorClass }: { active: boolean, onClick: () => void, icon: any, label: string, colorClass: string }) => (
    <button
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`flex items-center space-x-1 px-2 py-1 rounded border transition-all ${
        active 
          ? `${colorClass} border-transparent text-white shadow-sm` 
          : "bg-gray-50 border-gray-200 text-gray-400 hover:bg-gray-100"
      }`}
      title={label}
    >
      <Icon size={14} />
      <span className="text-xs font-medium hidden xl:inline">{label}</span>
    </button>
  );

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
        <h1 className="text-2xl font-bold text-slate-800 flex items-center">
          {source === 'online' ? (
              <ShoppingCart className="mr-2 text-blue-600" />
          ) : filter === "completed" ? (
              <Archive className="mr-2 text-red-600" />
          ) : (
              <Folder className="mr-2 text-red-600" />
          )}
          
          {source === 'online' 
            ? (filter === "completed" ? "Fertige Online Aufträge" : "Aktuelle Online Aufträge")
            : (filter === "completed" ? "Fertige Aufträge" : "Aktuelle Aufträge")
          }
        </h1>
        
        <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto items-center">
          {/* Only show Sync button in Online Orders or if no source specified (legacy) */}
          {(source === 'online' || !source) && (
              <>
                  <button 
                    onClick={() => setImportSingleModal(true)}
                    className="p-2 border border-gray-300 rounded-lg hover:bg-blue-50 text-blue-600 transition-colors"
                    title="Einzelne Bestellung importieren"
                  >
                    <Search size={20} />
                  </button>

                  <button 
                    onClick={handleShopwareSync}
                    className="p-2 border border-gray-300 rounded-lg hover:bg-blue-50 text-blue-600 transition-colors"
                    title="Shopware Bestellungen synchronisieren"
                  >
                    <DownloadCloud size={20} />
                  </button>
              </>
          )}

          <button 
            onClick={() => fetchData()}
            className="p-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-600 transition-colors"
            title="Liste aktualisieren"
          >
            <RefreshCw size={20} />
          </button>

          <div className="relative">
            <input 
              type="text" 
              placeholder="Suchen..." 
              className="pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-red-500 focus:border-red-500 w-full sm:w-64"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            <Search className="absolute left-3 top-2.5 h-5 w-5 text-gray-400" />
          </div>
          
          {!filter && (
            <select 
              className="border border-gray-300 rounded-lg px-4 py-2 focus:ring-red-500 focus:border-red-500 bg-white"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
            >
              <option value="all">Alle Status</option>
              <option value="active">Aktiv</option>
              <option value="completed">Abgeschlossen</option>
            </select>
          )}
          <select 
            className="border border-gray-300 rounded-lg px-4 py-2 focus:ring-red-500 focus:border-red-500 bg-white"
            value={printDateSort}
            onChange={(e) => setPrintDateSort(e.target.value as any)}
            title="Nach DTF Druck-Datum sortieren"
          >
            <option value="none">Sortierung: Standard</option>
            <option value="desc">Druck-Datum: Neueste zuerst</option>
            <option value="asc">Druck-Datum: Älteste zuerst</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Auftrag / Kunde</th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Eingang</th>
                {showInvoiceMeta && (
                  <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Rechnung</th>
                )}
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Deadline</th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider flex items-center gap-1">
                  <Printer size={12} /> DTF Druck
                </th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Mitarbeiter</th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Waren</th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Fortschritt</th>
                <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">AB</th>
                <th scope="col" className="relative px-6 py-3">
                  <span className="sr-only">Aktionen</span>
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {visibleOrders.length > 0 ? (
                visibleOrders.map((order) => (
                  <tr 
                    key={order.id} 
                    className="hover:bg-gray-50 transition-colors cursor-pointer"
                    onClick={() => handleOpenOrder(order.id)}
                  >
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="text-sm font-medium text-gray-900">
                            {order.orderNumber && <span className="text-gray-400 mr-2 text-xs font-mono">{order.orderNumber}</span>}
                            {order.title}
                        </span>
                        <span className="text-sm text-gray-500 flex items-center mt-1">
                          <User size={14} className="mr-1" /> {order.customerName}
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-500">
                        {new Date(order.createdAt).toLocaleDateString('de-DE')}
                      </div>
                    </td>
                    {showInvoiceMeta && (
                      <td className="px-6 py-4">
                        {order.invoicedAt ? (
                          <div className="flex flex-col">
                            <div className="text-sm text-gray-700">
                              {new Date(order.invoicedAt).toLocaleString('de-DE')}
                            </div>
                            <div className="text-xs text-gray-500">
                              {order.invoicedBy || '—'}
                            </div>
                            {order.manualInvoiceReference && (
                              <div className="text-xs text-gray-700 mt-1">
                                Re-Nr.: {order.manualInvoiceReference}
                              </div>
                            )}
                            {order.manualInvoiceNote && (
                              <div className="text-xs text-gray-500 mt-1 whitespace-pre-wrap break-words max-w-xs">
                                {order.manualInvoiceNote}
                              </div>
                            )}
                          </div>
                        ) : order.steps?.invoiced ? (
                          <div className="flex flex-col gap-1">
                            <div className="text-sm text-gray-400">Nicht erfasst</div>
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                openInvoiceMetaModal(order);
                              }}
                              className="text-xs text-blue-600 hover:text-blue-800"
                            >
                              Jetzt nachtragen
                            </button>
                          </div>
                        ) : (
                          <div className="text-sm text-gray-400">—</div>
                        )}
                      </td>
                    )}
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center text-sm text-gray-700">
                        <Calendar size={16} className="mr-2 text-gray-400" />
                        {new Date(order.deadline).toLocaleDateString('de-DE')}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {order.dtf_printed_at ? (
                        <div title={`Gedruckt am ${new Date(order.dtf_printed_at).toLocaleString('de-DE')}`} className="flex items-center text-sm text-green-700 font-medium">
                          <Printer size={16} className="mr-2 text-green-600" />
                          <div className="flex flex-col">
                            <span className="text-[10px] text-green-800 font-black uppercase tracking-wider">GEDRUCKT</span>
                            <span className="font-mono font-bold text-green-900 text-xs">
                              {new Date(order.dtf_printed_at).toLocaleDateString('de-DE')}
                            </span>
                            <span className="font-mono text-[10px] text-green-700">
                              {new Date(order.dtf_printed_at).toLocaleTimeString('de-DE', {hour: '2-digit', minute: '2-digit'})}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center text-sm text-gray-400 italic">
                          <span className="w-3 h-3 mr-2 rounded-full bg-slate-300 border border-slate-200 inline-block" />
                          Noch nicht gedruckt
                        </div>
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex -space-x-2 overflow-hidden">
                        {order.employees.map((emp, i) => (
                          <div key={i} className="inline-block h-8 w-8 rounded-full ring-2 ring-white bg-gray-200 flex items-center justify-center text-xs font-bold text-gray-600" title={emp}>
                            {emp.charAt(0)}
                          </div>
                        ))}
                        {order.employees.length === 0 && <span className="text-sm text-gray-400 italic">Keine</span>}
                      </div>
                      <div className="flex space-x-1 mt-1">
                        {order.files.some(f => f.type === 'preview') && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600" title="Vorschauen">
                            <Eye size={10} className="mr-1" /> {order.files.filter(f => f.type === 'preview').length}
                          </span>
                        )}
                        {order.files.some(f => f.type === 'print') && (
                          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium ${order.printStatus === 'ordered' ? 'bg-green-100 text-green-700' : 'bg-red-50 text-red-600'}`} title={order.printStatus === 'ordered' ? "Druckdaten bestellt" : "Druckdaten offen"}>
                            {order.printStatus === 'ordered' ? <CheckCircle size={10} className="mr-1" /> : <Printer size={10} className="mr-1" />} {order.files.filter(f => f.type === 'print').length}
                          </span>
                        )}
                        {order.files.some(f => f.type === 'vector') && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-600" title="Rohdaten">
                            <PenTool size={10} className="mr-1" /> {order.files.filter(f => f.type === 'vector').length}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <WareStatusIndicator items={order.orderItems} />
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-2">
                        <div className="flex space-x-2">
                         <StepButton 
                           active={order.steps?.processing} 
                           onClick={() => toggleOrderStep(order.id, 'processing')} 
                           icon={Settings} 
                           label="Bearb." 
                           colorClass="bg-blue-500 hover:bg-blue-600"
                         />
                         <StepButton 
                           active={order.steps?.produced} 
                           onClick={() => handleProducedStepClick(order)} 
                           icon={CheckCircle} 
                           label="Prod." 
                           colorClass="bg-purple-500 hover:bg-purple-600"
                         />
                         <StepButton 
                           active={order.steps?.invoiced} 
                           onClick={() => handleInvoiceStepClick(order)} 
                           icon={FileText} 
                           label="Rech." 
                           colorClass="bg-green-500 hover:bg-green-600"
                         />
                        </div>
                        {getProductionStatusLabel(order.productionStatus, order.steps?.produced) && (
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${getProductionStatusClass(order.productionStatus, order.steps?.produced)}`}
                          >
                            {getProductionStatusLabel(order.productionStatus, order.steps?.produced)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1.5">
                        {order.approvalToken ? (
                          order.approvalStatus === 'approved' ? (
                            <div className="flex flex-col items-start">
                              <button
                                onClick={(e) => { e.stopPropagation(); setApprovalInfoOrder(order); }}
                                className="inline-flex items-center gap-1.5 text-green-700 hover:text-green-800 font-medium"
                                title="Auftragsbestätigung freigegeben – Details anzeigen"
                              >
                                <CheckCircle size={18} /> <span className="text-xs">Freigabe erteilt</span>
                              </button>
                              {order.approvedBy && (
                                <span className="ml-6 mt-0.5 text-[10px] text-gray-500">
                                  von {order.approvedBy}
                                </span>
                              )}
                            </div>
                          ) : order.approvalStatus === 'rejected' ? (
                            <button
                              onClick={(e) => { e.stopPropagation(); setApprovalInfoOrder(order); }}
                              className="inline-flex items-center gap-1.5 text-red-600 hover:text-red-700 font-medium"
                              title="Auftragsbestätigung abgelehnt – Details anzeigen"
                            >
                              <XCircle size={18} /> <span className="text-xs">Abgelehnt</span>
                            </button>
                          ) : (
                            <button
                              onClick={(e) => handleShareProof(order.id, e)}
                              className="inline-flex items-center gap-1.5 text-amber-600 hover:text-amber-700 font-medium"
                              title="Auftragsbestätigung wartet auf Freigabe – Link kopieren"
                            >
                              <Clock3 size={18} /> <span className="text-xs">Wartet</span>
                            </button>
                          )
                        ) : (
                          <button
                            onClick={(e) => handleShareProof(order.id, e)}
                            className="inline-flex items-center gap-1.5 text-slate-500 hover:text-blue-600 font-medium"
                            title="Freigabe-Link erstellen"
                          >
                            <Link2 size={18} /> <span className="text-xs">Link erstellen</span>
                          </button>
                        )}

                        {(order.status === 'completed' || order.status === 'cancelled') && (
                          <span className={`px-2 inline-flex text-[10px] leading-4 font-medium rounded-full ${
                            order.status === 'completed' ? 'bg-gray-100 text-gray-700' : 'bg-red-50 text-red-700'
                          }`}>
                            {order.status === 'completed' ? 'Abgeschlossen' : 'Storniert'}
                          </span>
                        )}

                    {order.shopwareOrderId && (
                        <button
                            onClick={(e) => { e.stopPropagation(); setStatusUpdateModal({ order, isOpen: true }); }}
                            className="mt-1 flex items-center text-xs text-blue-600 hover:text-blue-800"
                        >
                            <RefreshCw size={10} className="mr-1" /> Status Sync
                        </button>
                    )}
                  </div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                  <div className="flex flex-nowrap justify-end items-center gap-1 min-w-0 overflow-visible">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/dashboard/orders/${order.id}/view`);
                          }}
                          className="shrink-0 text-gray-400 hover:text-purple-600 transition-colors p-2 hover:bg-purple-50 rounded-full"
                          title="Digitale Laufzettel-Ansicht"
                        >
                          <Eye size={18} />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/dashboard/orders/${order.id}/edit`);
                          }}
                          className="shrink-0 text-gray-400 hover:text-red-600 transition-colors p-2 hover:bg-red-50 rounded-full"
                          title="Auftrag bearbeiten"
                        >
                          <Edit size={18} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={showInvoiceMeta ? 10 : 9} className="px-6 py-12 text-center text-gray-500">
                    Keine Aufträge gefunden
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {approvalInfoOrder && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setApprovalInfoOrder(null)}>
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 relative" onClick={e => e.stopPropagation()}>
            <button 
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"
              onClick={() => setApprovalInfoOrder(null)}
            >
              <X size={20} />
            </button>
            
            <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
              {approvalInfoOrder.approvalStatus === 'approved' ? (
                <><CheckCircle className="text-green-500 mr-2" /> Freigabe Details</>
              ) : (
                <><XCircle className="text-red-500 mr-2" /> Ablehnung Details</>
              )}
            </h3>
            
            <div className="space-y-4">
              <div>
                <label className="text-xs font-bold text-gray-500 uppercase">Auftrag</label>
                <p className="font-medium">{approvalInfoOrder.title}</p>
              </div>
              
              {approvalInfoOrder.approvalStatus === 'approved' ? (
                <>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Freigegeben durch</label>
                    <p className="font-medium text-lg">{approvalInfoOrder.approvedBy || '-'}</p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Zeitpunkt</label>
                    <p>{approvalInfoOrder.approvedAt ? new Date(approvalInfoOrder.approvedAt).toLocaleString('de-DE') : '-'}</p>
                  </div>
                  {approvalInfoOrder.approvalComment && (
                    <div className="bg-gray-50 p-3 rounded border border-gray-100">
                      <label className="text-xs font-bold text-gray-500 uppercase block mb-1">Kommentar</label>
                      <p className="text-sm whitespace-pre-wrap text-gray-700">{approvalInfoOrder.approvalComment}</p>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="bg-red-50 p-3 rounded border border-red-100">
                    <label className="text-xs font-bold text-red-800 uppercase block mb-1">Grund der Ablehnung</label>
                    <p className="text-sm text-red-900">{approvalInfoOrder.rejectionReason || '-'}</p>
                  </div>
                </>
              )}
            </div>
            
            <div className="mt-6 flex justify-end">
              <button 
                onClick={() => setApprovalInfoOrder(null)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 rounded text-gray-800 font-medium"
              >
                Schließen
              </button>
            </div>
          </div>
        </div>
      )}

      {statusUpdateModal && <StatusModal />}
      {importSingleModal && <ImportSingleModal />}
      {productionModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => !productionSaving && setProductionModal(null)}>
          <div className="bg-white rounded-lg shadow-xl max-w-lg w-full p-6 relative" onClick={e => e.stopPropagation()}>
            <button
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"
              onClick={() => !productionSaving && setProductionModal(null)}
            >
              <X size={20} />
            </button>
            <h3 className="text-lg font-bold text-gray-900 mb-2">Produktionsstatus festlegen</h3>
            <p className="text-sm text-gray-500 mb-5">
              Bitte angeben, ob der Auftrag bereits vollst&auml;ndig produziert ist oder nur teilweise.
            </p>

            <div className="space-y-3">
              <button
                onClick={() => setProductionModal((prev) => prev ? { ...prev, selection: 'complete' } : prev)}
                className={`w-full text-left border rounded-lg p-4 transition-colors ${
                  productionModal.selection === 'complete'
                    ? 'border-purple-500 bg-purple-50 text-purple-900'
                    : 'border-gray-200 hover:border-purple-300 hover:bg-gray-50'
                }`}
              >
                <div className="font-semibold">Vollst&auml;ndig produziert</div>
                <div className="text-sm text-gray-500">Der Auftrag ist komplett produziert und kann so gekennzeichnet werden.</div>
              </button>

              <button
                onClick={() => setProductionModal((prev) => prev ? { ...prev, selection: 'partial' } : prev)}
                className={`w-full text-left border rounded-lg p-4 transition-colors ${
                  productionModal.selection === 'partial'
                    ? 'border-amber-500 bg-amber-50 text-amber-900'
                    : 'border-gray-200 hover:border-amber-300 hover:bg-gray-50'
                }`}
              >
                <div className="font-semibold">Teilweise produziert</div>
                <div className="text-sm text-gray-500">Es wurde nur ein Teil produziert. Der Unterschied wird separat in der Liste angezeigt.</div>
              </button>
            </div>

            <div className="flex justify-between gap-3 mt-6">
              <button
                onClick={clearProductionStatus}
                disabled={productionSaving || !productionModal.order.steps?.produced}
                className="px-4 py-2 border border-red-200 text-red-600 rounded hover:bg-red-50 disabled:opacity-50"
              >
                Produktion zur&uuml;cksetzen
              </button>
              <div className="flex gap-3">
                <button
                  onClick={() => setProductionModal(null)}
                  disabled={productionSaving}
                  className="px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Abbrechen
                </button>
                <button
                  onClick={saveProductionStatus}
                  disabled={productionSaving}
                  className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-50"
                >
                  {productionSaving ? 'Speichert...' : (productionModal.order.steps?.produced ? 'Aktualisieren' : 'Speichern')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {invoiceMetaModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => !invoiceMetaSaving && setInvoiceMetaModal(null)}>
          <div className="bg-white rounded-lg shadow-xl max-w-lg w-full p-6 relative" onClick={e => e.stopPropagation()}>
            <button
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-600"
              onClick={() => !invoiceMetaSaving && setInvoiceMetaModal(null)}
            >
              <X size={20} />
            </button>
            <h3 className="text-lg font-bold text-gray-900 mb-2">Rechnungsinfo erfassen</h3>
            <p className="text-sm text-gray-500 mb-5">
              Bitte Rechnungsnummer oder Notiz eintragen. Ohne diese Angabe kann der Auftrag nicht auf Rechnung abgeschlossen werden.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Rechnungsnummer</label>
                <input
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={invoiceMetaModal.invoiceReference}
                  onChange={(e) => setInvoiceMetaModal((prev) => prev ? { ...prev, invoiceReference: e.target.value } : prev)}
                  placeholder="z.B. RE-2026-00123"
                  className="w-full border border-gray-300 rounded-md px-3 py-2 focus:ring-red-500 focus:border-red-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Notiz</label>
                <textarea
                  value={invoiceMetaModal.note}
                  onChange={(e) => setInvoiceMetaModal((prev) => prev ? { ...prev, note: e.target.value } : prev)}
                  placeholder="z.B. manuell verrechnet, Sammelrechnung, externes System..."
                  rows={4}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 focus:ring-red-500 focus:border-red-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => setInvoiceMetaModal(null)}
                disabled={invoiceMetaSaving}
                className="px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Abbrechen
              </button>
              <button
                onClick={saveInvoiceMeta}
                disabled={invoiceMetaSaving}
                className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-50"
              >
                {invoiceMetaSaving ? 'Speichert...' : (invoiceMetaModal.order.steps?.invoiced ? 'Speichern' : 'Auftrag abschließen')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
