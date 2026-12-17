import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "@/hooks/useAuth";
import ProtectedRoute from "@/components/ProtectedRoute";
import AdminRoute from "@/components/AdminRoute";
import Index from "./pages/Index";
import Codes from "./pages/Codes";
import GoStart from "./pages/GoStart";
import BuyWash from "./pages/BuyWash";
import BuyDone from "./pages/BuyDone";
import Kiosk from "./pages/Kiosk";

import Reports from "./pages/Reports";
import UserManagement from "./pages/UserManagement";
import WashPricing from "./pages/WashPricing";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import MyCodes from "./pages/MyCodes";
import Packages from "./pages/Packages";
import Install from "./pages/Install";
import PosProducts from "./pages/PosProducts";
import Pos from "./pages/Pos";
import Sites from "./pages/Sites";
import Payments from "./pages/Payments";
import { lazy, Suspense } from "react";
// Loaded only when opened (contains the USB flashing library)
const DeviceSetup = lazy(() => import("./pages/DeviceSetup"));
import SiteWashes from "./pages/SiteWashes";
import Wiring from "./pages/Wiring";
import HpWashers from "./pages/HpWashers";
import HpWasherSetup from "./pages/HpWasherSetup";
import BuyPackage from "./pages/BuyPackage";
import PackageOrders from "./pages/PackageOrders";

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/kiosk" element={<Kiosk />} />
            <Route path="/go/:bay" element={<GoStart />} />
            <Route path="/buy/done" element={<BuyDone />} />
            <Route path="/buy/:bay" element={<BuyWash />} />
            <Route path="/buy-package" element={<BuyPackage />} />
            <Route path="/my-codes" element={<MyCodes />} />
            <Route path="/" element={<ProtectedRoute><Index /></ProtectedRoute>} />
            
            <Route path="/codes" element={<ProtectedRoute><Codes /></ProtectedRoute>} />
            <Route path="/reports" element={<ProtectedRoute><Reports /></ProtectedRoute>} />
            <Route path="/users" element={<AdminRoute><UserManagement /></AdminRoute>} />
            <Route path="/payments" element={<AdminRoute><Payments /></AdminRoute>} />
            <Route path="/device-setup" element={<AdminRoute><Suspense fallback={null}><DeviceSetup /></Suspense></AdminRoute>} />
            <Route path="/pricing" element={<AdminRoute><WashPricing /></AdminRoute>} />
            <Route path="/packages" element={<ProtectedRoute><Packages /></ProtectedRoute>} />
            <Route path="/pos" element={<ProtectedRoute><Pos /></ProtectedRoute>} />
            <Route path="/pos-products" element={<AdminRoute><PosProducts /></AdminRoute>} />
            <Route path="/sites" element={<ProtectedRoute><Sites /></ProtectedRoute>} />
            <Route path="/hp-washers" element={<ProtectedRoute><HpWashers /></ProtectedRoute>} />
            <Route path="/hp-washer" element={<ProtectedRoute><HpWasherSetup /></ProtectedRoute>} />
            <Route path="/wiring" element={<ProtectedRoute><Wiring /></ProtectedRoute>} />
            <Route path="/site-washes" element={<ProtectedRoute><SiteWashes /></ProtectedRoute>} />
            <Route path="/package-orders" element={<AdminRoute><PackageOrders /></AdminRoute>} />
            <Route path="/install" element={<Install />} />
            {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
