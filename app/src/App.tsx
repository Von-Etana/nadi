import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import ErrorBoundary from '@/components/ErrorBoundary';
import ProtectedRoute from '@/components/ProtectedRoute';
import { Toaster } from '@/components/ui/sonner';

// Lazy loaded page components for optimal bundle splitting
const LandingPage = lazy(() => import('@/pages/LandingPage'));
const Login = lazy(() => import('@/pages/Login'));
const AdminLogin = lazy(() => import('@/pages/AdminLogin'));
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'));
const ResetPassword = lazy(() => import('@/pages/ResetPassword'));
const Register = lazy(() => import('@/pages/Register'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const AdminDashboard = lazy(() => import('@/pages/AdminDashboard'));
const DriverPortal = lazy(() => import('@/pages/DriverPortal'));
const DriverLogin = lazy(() => import('@/pages/DriverLogin'));
const DriverRegister = lazy(() => import('@/pages/DriverRegister'));
const AuthCallback = lazy(() => import('@/pages/AuthCallback'));

const PageLoader = () => (
  <div className="min-h-screen flex items-center justify-center bg-[#fafafa]">
    <div className="flex flex-col items-center gap-3">
      <div className="w-10 h-10 border-4 border-[#ea580c]/20 border-t-[#ea580c] rounded-full animate-spin" />
      <p className="text-xs font-semibold text-[#666]">Loading Kerma...</p>
    </div>
  </div>
);

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<Login />} />
              <Route path="/admin/login" element={<AdminLogin />} />
              <Route path="/driver/login" element={<DriverLogin />} />
              <Route path="/driver/register" element={<DriverRegister />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/register" element={<Register />} />

              {/* Protected Routes */}
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <Dashboard />
                  </ProtectedRoute>
                }
              />

              {/* Driver / Dispatcher Route */}
              <Route
                path="/driver"
                element={
                  <ProtectedRoute allowedRoles={['driver', 'admin', 'super_admin']}>
                    <DriverPortal />
                  </ProtectedRoute>
                }
              />

              {/* Admin Routes */}
              <Route
                path="/admin"
                element={
                  <ProtectedRoute requireAdmin>
                    <AdminDashboard />
                  </ProtectedRoute>
                }
              />

              {/* Catch-all redirect */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
      <Toaster position="top-right" richColors closeButton />
    </ErrorBoundary>
  );
}

export default App;
