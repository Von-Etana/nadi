import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, AlertCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { httpClient } from '@/services/api';
import { Button } from '@/components/ui/button';

const AuthCallback = () => {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const completeOAuth = async () => {
      try {
        // Check for OAuth error in URL query/hash
        const params = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const oauthError = params.get('error_description') || hashParams.get('error_description') || params.get('error');
        if (oauthError) {
          throw new Error(decodeURIComponent(oauthError));
        }

        // Wait briefly for Supabase to finalize PKCE/hash session exchange
        let session = (await supabase.auth.getSession()).data.session;
        if (!session) {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(() => {
              sub.unsubscribe();
              resolve();
            }, 5000);
            const { data: { subscription: sub } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
              if (nextSession) {
                session = nextSession;
                clearTimeout(timeout);
                sub.unsubscribe();
                resolve();
              }
            });
          });
        }

        if (!session?.access_token) {
          throw new Error('Could not complete Google sign-in. Please try again.');
        }

        httpClient.setToken(session.access_token);

        // Sync Google profile & ensure wallet exists on Kerma backend
        const syncRes = await httpClient.post<{ success?: boolean; user?: { role?: string } }>(
          '/auth/oauth/sync',
          {}
        );

        if (syncRes.error || !syncRes.data?.success) {
          throw new Error(syncRes.error || 'Account sync failed. Please try signing in again.');
        }

        if (!active) return;
        const role = syncRes.data.user?.role || 'user';
        if (role === 'driver') {
          navigate('/driver', { replace: true });
        } else if (role === 'admin' || role === 'super_admin') {
          navigate('/admin', { replace: true });
        } else {
          navigate('/dashboard', { replace: true });
        }
      } catch (err: any) {
        if (active) {
          setError(err?.message || 'Google sign-in failed. Please try again.');
        }
      }
    };

    void completeOAuth();
    return () => {
      active = false;
    };
  }, [navigate]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#fafafa] p-4">
        <div className="max-w-md w-full bg-white rounded-3xl shadow-xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">Google Sign-In Failed</h1>
          <p className="text-xs text-slate-600">{error}</p>
          <Button
            onClick={() => navigate('/login', { replace: true })}
            className="w-full h-11 rounded-xl bg-[#ea580c] hover:bg-[#c2410c] text-white font-bold"
          >
            Back to Login
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#fafafa] p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <Loader2 className="w-9 h-9 text-[#ea580c] animate-spin" />
        <p className="text-sm font-bold text-slate-800">Completing Google Sign-In...</p>
        <p className="text-xs text-slate-500">Setting up your Kerma session</p>
      </div>
    </div>
  );
};

export default AuthCallback;
