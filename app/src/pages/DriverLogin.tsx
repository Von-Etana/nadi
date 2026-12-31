import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, Lock, Mail, Shield, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';

const DriverLogin = () => {
  const navigate = useNavigate();
  const { login, resetAuth, isAuthenticated, user } = useAuth();

  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [requires2FA, setRequires2FA] = useState(false);
  const didLoginRef = useRef(false);
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    twoFactorCode: ''
  });

  useEffect(() => {
    didLoginRef.current = false;
    resetAuth().catch(() => undefined);
  }, [resetAuth]);

  useEffect(() => {
    if (isAuthenticated && didLoginRef.current && !requires2FA && user) {
      if (['driver', 'admin', 'super_admin'].includes(user.role || '')) {
        navigate('/driver', { replace: true });
      } else {
        setError('This account is not registered as a Kerma Rider. Contact an administrator to activate your rider role.');
        didLoginRef.current = false;
        resetAuth().catch(() => undefined);
      }
    }
  }, [isAuthenticated, requires2FA, user, navigate, resetAuth]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');

    try {
      const result = await login(
        formData.email,
        formData.password,
        requires2FA ? formData.twoFactorCode : undefined
      );

      if (result.requires2FA) {
        setRequires2FA(true);
        setIsLoading(false);
        return;
      }

      if (result.authenticated === true) {
        didLoginRef.current = true;
        setRequires2FA(false);
        return;
      }

      throw new Error('Invalid rider credentials. Please try again.');
    } catch (err: any) {
      setError(err.message || 'Sign in failed. Please check your credentials.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-orange-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-slate-300 hover:text-orange-400 transition-colors text-sm font-medium"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Kerma Home
        </Link>

        <div className="bg-white rounded-3xl shadow-2xl p-6 sm:p-8 space-y-6">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#ea580c] text-white shadow-lg shadow-orange-500/25 mx-auto">
              <Truck className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900">Kerma Rider Portal</h1>
            <p className="text-xs text-slate-500">
              Sign in with your rider account to receive dispatch runs and submit proof of delivery.
            </p>
          </div>

          {error && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {!requires2FA ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-800">Rider Email</label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      type="email"
                      required
                      value={formData.email}
                      onChange={(e) => setFormData((prev) => ({ ...prev, email: e.target.value }))}
                      placeholder="rider@kerma.cash"
                      className="pl-10 h-12 rounded-xl"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-800">Password</label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={formData.password}
                      onChange={(e) => setFormData((prev) => ({ ...prev, password: e.target.value }))}
                      placeholder="Enter your password"
                      className="pl-10 pr-10 h-12 rounded-xl"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-[#ea580c]" />
                  2FA Verification Code
                </label>
                <Input
                  type="text"
                  required
                  maxLength={6}
                  value={formData.twoFactorCode}
                  onChange={(e) => setFormData((prev) => ({ ...prev, twoFactorCode: e.target.value }))}
                  placeholder="Enter 6-digit code"
                  className="h-12 rounded-xl text-center tracking-widest font-mono text-base"
                />
              </div>
            )}

            <Button
              type="submit"
              disabled={isLoading}
              className="w-full h-12 rounded-xl bg-[#ea580c] hover:bg-[#c2410c] text-white font-bold text-sm"
            >
              {isLoading ? 'Signing in...' : requires2FA ? 'Verify & Open Rider Portal' : 'Sign In to Dispatch'}
            </Button>
          </form>

          <div className="pt-2 border-t border-slate-100 space-y-2.5 text-xs text-slate-500">
            <p className="text-center">
              New delivery rider?{' '}
              <Link to="/driver/register" className="text-[#ea580c] font-bold hover:underline">
                Register as a Rider
              </Link>
            </p>
            <div className="flex items-center justify-between">
              <Link to="/login" className="hover:text-[#ea580c] font-medium">
                Customer Login
              </Link>
              <Link to="/forgot-password" className="hover:text-[#ea580c] font-medium">
                Forgot Password?
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DriverLogin;
