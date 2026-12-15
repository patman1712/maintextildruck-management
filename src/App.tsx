import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import Home from "@/pages/Home";
import Login from "@/pages/Login";
import DashboardLayout from "@/pages/Dashboard";
import DashboardHome from "@/pages/DashboardHome";
import NewOrder from "@/pages/NewOrder";
import OrderList from "@/pages/OrderList";
import InvoiceList from "@/pages/InvoiceList";
import EditOrder from "@/pages/EditOrder";
import OrderDetails from "@/pages/OrderDetails";
import CustomerList from "@/pages/CustomerList";
import CustomerDetails from "@/pages/CustomerDetails";
import Employees from "@/pages/Employees";
import Profile from "@/pages/Profile";
import Inventory from "@/pages/Inventory";
import DTFOrdering from "@/pages/DTFOrdering";
import DTFPdfs from "@/pages/DTFPdfs";
import FileArchive from "@/pages/FileArchive";
import BackgroundRemover from "@/pages/BackgroundRemover";
import PreviewGenerator from "@/pages/PreviewGenerator";
import AdminSettings from "@/pages/AdminSettings";
import PublicOrderProof from "@/pages/PublicOrderProof";
import ImageVector from "@/pages/ImageVector";
import InternalOrderView from "@/pages/InternalOrderView";
import ColorCodes from "@/pages/ColorCodes";
import FAQ from "@/pages/FAQ";
import OnlineShops from "@/pages/OnlineShops/OnlineShops";
import ShopDashboard from "@/pages/OnlineShops/Management/ShopDashboard";
import ShopLayout from "@/pages/OnlineShops/ShopLayout";
import ShopHome from "@/pages/OnlineShops/ShopHome";
import ShopCategoryPage from "@/pages/OnlineShops/ShopCategoryPage";
import ShopProductPage from "@/pages/OnlineShops/ShopProductPage";
import ShopLogin from "@/pages/OnlineShops/ShopLogin";
import ShopRegister from "@/pages/OnlineShops/ShopRegister";
import ShopProfile from "@/pages/OnlineShops/ShopProfile";
import ShopCartPage from "@/pages/OnlineShops/ShopCartPage";
import ShopCheckoutPage from "@/pages/OnlineShops/ShopCheckoutPage";
import ShopOrderSuccessPage from "@/pages/OnlineShops/ShopOrderSuccessPage";
import ShopOrdersPage from "@/pages/OnlineShops/ShopOrdersPage";
import ShopOrderDetailPage from "@/pages/OnlineShops/ShopOrderDetailPage";
import ShopContentPage from "@/pages/OnlineShops/ShopContentPage";
import Donations from "@/pages/Donations";
import Vouchers from "@/pages/Vouchers";
import PublicDonations from "@/pages/PublicDonations";
import ProtectedRoute from "@/components/ProtectedRoute";
import AdminRoute from "@/components/AdminRoute";
import { useAppStore } from "@/store";
import { useEffect, useRef, useState } from "react";
import UpdateNotification from "@/components/UpdateNotification";
import OrdersTrash from "@/pages/OrdersTrash";
import SampleOrders from "@/pages/SampleOrders";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import ShopOperatorLogin from "@/pages/ShopOperatorLogin";
import ShopOperatorPanel from "@/pages/ShopOperatorPanel";

// 🔐 Fetch-Interceptor für Shop-Betreiber: fügt automatisch x-user-id Header hinzu
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: any, init?: RequestInit) => {
  const userRaw = localStorage.getItem('currentUser');
  if (userRaw) {
    try {
      const user = JSON.parse(userRaw);
      if (user.role === 'shop_operator') {
        init = init || {};
        init.headers = {
          ...(init.headers as Record<string, string>),
          'x-user-id': user.id,
        };
      }
    } catch { /* ignore */ }
  }
  return originalFetch(input, init);
};

// Öffentliche Inhaltsseiten-Slugs (Impressum, Datenschutz, …). Diese Seiten sind
// bewusst OHNE das Präfix "/page/" direkt erreichbar – auf Custom-Domains (z. B.
// https://gamer.oldschoolhockey.de/impressum) und unter /shop/<id>/impressum –
// damit Footer-Links aus Custom-Templates, die saubere URLs verwenden, nicht mehr
// auf die Startseite umgeleitet werden. Die alten /page/<slug>-URLs bleiben gültig.
const CONTENT_PAGE_SLUGS = [
  'impressum',
  'datenschutz',
  'ueber-uns',
  'kontakt',
  'widerrufsrecht',
  'versand',
  'agb',
] as const;

export default function App() {
  const fetchData = useAppStore((state) => state.fetchData);
  const initialLoadTime = useRef(Date.now());
  const versionCheckInterval = useRef<any>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  // Domain/Subdomain Routing Logic
  const hostname = window.location.hostname;
  const ADMIN_DOMAINS = [
      'localhost', 
      '127.0.0.1', 
      'maintextildruck-management.railway.app', 
      'www.maintextildruck.com', 
      'maintextildruck.com', 
      'app.team-shop.org',
      'manager.main-textildruck.com',
      'www.manager.main-textildruck.com'
  ];
  
  // If hostname is NOT in ADMIN_DOMAINS, we assume it's a shop
  // For development (localhost), we force admin mode unless a specific query param or env var is set?
  // Or we just assume localhost is always admin.
  // User wants "subs on team-shop.org".
  // So if hostname ends with team-shop.org AND is NOT www/app/admin, it is a shop.
  // But simplistic "not admin" check is usually enough.
  const isShopDomain = !ADMIN_DOMAINS.includes(hostname);

  useEffect(() => {
    fetchData();

    // Version Check Function
    const checkVersion = async () => {
        try {
            const res = await fetch('/api/health');
            const data = await res.json();
            
            if (data.success && data.startTime) {
                const serverStartTime = data.startTime;
                
                // Logic: If the server started significantly later than this page loaded,
                // it means a redeployment happened.
                // We add a 60s buffer to avoid reload loops if client/server times are slightly off or during the deployment window itself.
                if (serverStartTime > (initialLoadTime.current + 60000)) {
                    console.log("New version detected.");
                    setUpdateAvailable(true);
                }
            }
        } catch (e) {
            console.error("Version check failed", e);
        }
    };

    // Check every 2 minutes
    const intervalId = setInterval(checkVersion, 2 * 60 * 1000);
    
    // Also check shortly after load (e.g. 10s) to catch if we loaded a cached old version
    setTimeout(checkVersion, 10000);

    return () => {
        clearInterval(intervalId);
    };
  }, [fetchData]);

  if (isShopDomain) {
      return (
        <ErrorBoundary fallbackTitle="Shop kann nicht angezeigt werden">
         <Router>
            <Routes>
               <Route path="/" element={<ShopLayout />}>
                  <Route index element={<ShopHome />} />
                  <Route path="category/:categorySlug" element={<ShopCategoryPage />} />
                  <Route path="product/:productId" element={<ShopProductPage />} />
                  <Route path="login" element={<ShopLogin />} />
                  <Route path="register" element={<ShopRegister />} />
                  <Route path="profile" element={<ShopProfile />} />
                  <Route path="cart" element={<ShopCartPage />} />
                  <Route path="checkout" element={<ShopCheckoutPage />} />
                  <Route path="order-success/:token" element={<ShopOrderSuccessPage />} />
                  <Route path="orders" element={<ShopOrdersPage />} />
                  <Route path="orders/:orderId" element={<ShopOrderDetailPage />} />
                  <Route path="page/:pageSlug" element={<ShopContentPage />} />
                  {/* Inhaltsseiten ohne /page/-Präfix (Custom-Domain + Footer-Links) */}
                  {CONTENT_PAGE_SLUGS.map((slug) => (
                    <Route key={slug} path={slug} element={<ShopContentPage />} />
                  ))}
                  {/* Fallback for shop routes */}
                  <Route path="*" element={<Navigate to="/" replace />} />
               </Route>
            </Routes>
         </Router>
        </ErrorBoundary>
      );
  }

  return (
    <>
      <UpdateNotification 
        isOpen={updateAvailable} 
        onReload={() => window.location.reload()} 
        onClose={() => setUpdateAvailable(false)} 
      />
      <ErrorBoundary fallbackTitle="Manager kann nicht angezeigt werden">
      <Router>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/login" element={<Login />} />
        <Route path="/shop-login" element={<ShopOperatorLogin />} />
        <Route path="/shop-operator" element={<ShopOperatorPanel />} />
        <Route path="/shop-operator/:shopId" element={<ShopOperatorPanel />} />
        <Route path="/proof/:token" element={<PublicOrderProof />} />
        <Route path="/donations/:token" element={<PublicDonations />} />
        <Route path="/shop/:shopId" element={<ErrorBoundary fallbackTitle="Shop-Bereich kann nicht angezeigt werden"><ShopLayout /></ErrorBoundary>}>
          <Route index element={<ShopHome />} />
          <Route path="category/:categorySlug" element={<ShopCategoryPage />} />
          <Route path="product/:productId" element={<ShopProductPage />} />
          <Route path="login" element={<ShopLogin />} />
          <Route path="register" element={<ShopRegister />} />
          <Route path="profile" element={<ShopProfile />} />
          <Route path="cart" element={<ShopCartPage />} />
          <Route path="checkout" element={<ShopCheckoutPage />} />
          <Route path="order-success/:token" element={<ShopOrderSuccessPage />} />
          <Route path="orders" element={<ShopOrdersPage />} />
          <Route path="orders/:orderId" element={<ShopOrderDetailPage />} />
          <Route path="page/:pageSlug" element={<ShopContentPage />} />
          {/* Inhaltsseiten ohne /page/-Präfix (z. B. Footer-Links) */}
          {CONTENT_PAGE_SLUGS.map((slug) => (
            <Route key={slug} path={slug} element={<ShopContentPage />} />
          ))}
        </Route>
        
        <Route path="/dashboard" element={
          <ProtectedRoute>
            <ErrorBoundary fallbackTitle="Dashboard kann nicht angezeigt werden">
              <DashboardLayout />
            </ErrorBoundary>
          </ProtectedRoute>
        }>
          <Route index element={<DashboardHome />} />
          <Route path="orders/new" element={<NewOrder />} />
          <Route path="orders" element={<OrderList source="manual" />} />
          <Route path="invoices" element={<InvoiceList />} />
          <Route path="orders/finished" element={<OrderList filter="completed" source="manual" />} />
          <Route path="orders/online" element={<OrderList source="online" />} />
          <Route path="orders/online/finished" element={<OrderList filter="completed" source="online" />} />
          <Route path="sample-orders" element={<ErrorBoundary fallbackTitle="Musterbestellungen können nicht angezeigt werden"><SampleOrders /></ErrorBoundary>} />
          <Route path="orders/trash" element={<AdminRoute><ErrorBoundary fallbackTitle="Papierkorb kann nicht angezeigt werden"><OrdersTrash /></ErrorBoundary></AdminRoute>} />
          <Route path="orders/:id" element={<OrderDetails />} />
          <Route path="orders/:id/view" element={<InternalOrderView />} />
          <Route path="orders/:id/edit" element={<EditOrder />} />
          <Route path="customers" element={<CustomerList />} />
          <Route path="customers/:id" element={<CustomerDetails />} />
          <Route path="inventory" element={<Inventory />} />
          <Route path="dtf" element={<DTFOrdering />} />
          <Route path="dtf/pdfs" element={<DTFPdfs />} />
          <Route path="dtf/archive" element={<FileArchive />} />
          <Route path="freisteller" element={<BackgroundRemover />} />
          <Route path="preview-generator" element={<PreviewGenerator />} />
          <Route path="vector" element={<ImageVector />} />
          <Route path="colors" element={<ColorCodes />} />
          <Route path="employees" element={<Employees />} />
          <Route path="shops" element={<OnlineShops />} />
          <Route path="shops/:shopId" element={<ShopDashboard />} />
          <Route path="admin" element={<AdminSettings />} />
          <Route path="profile" element={<Profile />} />
          <Route path="faq" element={<FAQ />} />
          <Route path="donations" element={<Donations />} />
          <Route path="vouchers" element={<AdminRoute><Vouchers /></AdminRoute>} />
          <Route path="donations/payments" element={<Navigate to="/dashboard/donations" replace />} />
          <Route path="*" element={<div className="p-8 text-center text-gray-500">Diese Seite ist noch in Arbeit...</div>} />
        </Route>
      </Routes>
    </Router>
    </ErrorBoundary>
    </>
  );
}
