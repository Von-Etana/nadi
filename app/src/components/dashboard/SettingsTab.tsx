import { useState, useEffect } from 'react';
import { 
  User as UserIcon, 
  Lock, 
  Shield, 
  ChevronRight, 
  Check, 
  AlertCircle, 
  RefreshCw,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authApi, notificationsApi, walletApi } from '@/services/api';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';

interface SettingsTabProps {
  user: any;
}

export const SettingsTab = ({ user }: SettingsTabProps) => {
  const { updateUser, logout } = useAuth();
  // Profile settings
  const [firstName, setFirstName] = useState(user?.firstName || '');
  const [lastName, setLastName] = useState(user?.lastName || '');
  const [email, setEmail] = useState(user?.email || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Security password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [pinPanelOpen, setPinPanelOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinLoading, setPinLoading] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);

  // Two-factor authentication state
  const [twoFactorMode, setTwoFactorMode] = useState<'idle' | 'setup' | 'disable'>('idle');
  const [twoFactorLoading, setTwoFactorLoading] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorPassword, setTwoFactorPassword] = useState('');
  const [twoFactorSecret, setTwoFactorSecret] = useState('');
  const [twoFactorQrCode, setTwoFactorQrCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);

  // Notification Preferences
  const [preferences, setPreferences] = useState({
    transactionAlerts: true,
    promotionalEmails: false,
    securityAlerts: true,
    priceAlerts: true
  });
  const [prefsLoading, setPrefsLoading] = useState(false);

  // KYC & BVN state
  const [bvnInput, setBvnInput] = useState('');
  const [bvnLoading, setBvnLoading] = useState(false);
  const [kycIdType, setKycIdType] = useState('nin');
  const [kycIdNumber, setKycIdNumber] = useState('');
  const [kycFile, setKycFile] = useState<File | null>(null);
  const [kycLoading, setKycLoading] = useState(false);
  const [emailVerifyLoading, setEmailVerifyLoading] = useState(false);

  // Load profile details & notification preferences
  const fetchPreferences = async () => {
    try {
      setPrefsLoading(true);
      const res = await notificationsApi.getPreferences();
      if (res.data && res.data.success) {
        setPreferences(res.data.preferences || {
          transactionAlerts: true,
          promotionalEmails: false,
          securityAlerts: true,
          priceAlerts: true
        });
      }
    } catch (err) {
      console.error('Error fetching notification preferences:', err);
    } finally {
      setPrefsLoading(false);
    }
  };

  useEffect(() => {
    if (user) {
      setFirstName(user.firstName || '');
      setLastName(user.lastName || '');
      setEmail(user.email || '');
      setPhone(user.phone || '');
    }
    fetchPreferences();
  }, [user]);

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setProfileLoading(true);
      setProfileError(null);
      setProfileSuccess(null);

      const res = await authApi.updateProfile({
        firstName,
        lastName,
        phone
      });

      if (res.data && res.data.success) {
        setProfileSuccess('Profile changes saved successfully!');
        if (res.data.user) {
          updateUser(res.data.user);
        } else {
          updateUser({ firstName, lastName, phone });
        }
      } else {
        setProfileError(res.error || 'Failed to update profile info.');
      }
    } catch (err: any) {
      console.error(err);
      setProfileError(err.message || 'Profile save error');
    } finally {
      setProfileLoading(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match');
      return;
    }
    if (
      newPassword.length < 8
      || !/[A-Z]/.test(newPassword)
      || !/[a-z]/.test(newPassword)
      || !/[0-9]/.test(newPassword)
      || !/[!@#$%^&*(),.?":{}|<>]/.test(newPassword)
    ) {
      setPasswordError('Password must include uppercase, lowercase, number, special character, and at least 8 characters');
      return;
    }

    try {
      setPasswordLoading(true);
      setPasswordError(null);
      setPasswordSuccess(null);

      const res = await authApi.changePassword({
        currentPassword,
        newPassword
      });

      if (res.data && res.data.success) {
        setPasswordSuccess('Password updated! Redirecting to sign in...');
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        toast.success('Password updated. Please sign in with your new password.');
        setTimeout(() => {
          void logout().finally(() => {
            window.location.href = '/login';
          });
        }, 1200);
      } else {
        setPasswordError(res.error || 'Failed to change password.');
      }
    } catch (err: any) {
      console.error(err);
      setPasswordError(err.message || 'Password update failed');
    } finally {
      setPasswordLoading(false);
    }
  };

  const handleTogglePreference = async (key: keyof typeof preferences) => {
    const previous = preferences;
    const updated = {
      ...preferences,
      [key]: !preferences[key]
    };
    setPreferences(updated);

    try {
      const res = await notificationsApi.updatePreferences(updated);
      if (res.error || !res.data?.success) {
        setPreferences(previous);
      }
    } catch (err) {
      console.error('Failed to sync notification updates:', err);
      setPreferences(previous);
    }
  };

  const resetTwoFactorPanel = () => {
    setTwoFactorMode('idle');
    setTwoFactorCode('');
    setTwoFactorPassword('');
    setTwoFactorSecret('');
    setTwoFactorQrCode('');
    setTwoFactorError(null);
  };

  const handleUpdateTransactionPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setPinSuccess(null);

    if (!/^\d{4}$/.test(newPin)) {
      setPinError('Transaction PIN must be exactly 4 digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('PIN confirmation does not match.');
      return;
    }

    try {
      setPinLoading(true);
      const res = await authApi.updateTransactionPin({
        currentPin: currentPin || undefined,
        newPin
      });

      if (res.error || !res.data?.success) {
        setPinError(res.error || 'Failed to update transaction PIN.');
        return;
      }

      setPinSuccess(res.data.message || 'Transaction PIN updated successfully.');
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Failed to update transaction PIN.');
    } finally {
      setPinLoading(false);
    }
  };

  const handleStart2FASetup = async () => {
    try {
      setTwoFactorLoading(true);
      setTwoFactorError(null);
      setBackupCodes([]);
      const res = await authApi.setup2FA();

      if (res.error || !res.data?.success) {
        setTwoFactorError(res.error || 'Failed to start two-factor setup.');
        return;
      }

      setTwoFactorSecret(res.data.secret || '');
      setTwoFactorQrCode(res.data.qrCode || '');
      setTwoFactorCode('');
      setTwoFactorMode('setup');
    } catch (err) {
      setTwoFactorError(err instanceof Error ? err.message : 'Failed to start two-factor setup.');
    } finally {
      setTwoFactorLoading(false);
    }
  };

  const handleVerify2FA = async () => {
    if (!twoFactorCode.trim()) {
      setTwoFactorError('Enter the 6-digit code from your authenticator app.');
      return;
    }

    try {
      setTwoFactorLoading(true);
      setTwoFactorError(null);
      const res = await authApi.verify2FA(twoFactorCode.trim());

      if (res.error || !res.data?.success) {
        setTwoFactorError(res.error || 'Invalid verification code.');
        return;
      }

      setBackupCodes(Array.isArray(res.data.backupCodes) ? res.data.backupCodes : []);
      updateUser({ twoFactorEnabled: true });
      resetTwoFactorPanel();
      toast.success('Two-factor authentication enabled.');
    } catch (err) {
      setTwoFactorError(err instanceof Error ? err.message : 'Failed to enable two-factor authentication.');
    } finally {
      setTwoFactorLoading(false);
    }
  };

  const handleDisable2FA = async () => {
    if (!twoFactorPassword) {
      setTwoFactorError('Enter your account password to disable 2FA.');
      return;
    }
    if (!twoFactorCode.trim()) {
      setTwoFactorError('Enter your authenticator code to disable 2FA.');
      return;
    }

    try {
      setTwoFactorLoading(true);
      setTwoFactorError(null);
      const res = await authApi.disable2FA(twoFactorCode.trim(), twoFactorPassword);

      if (res.error || !res.data?.success) {
        setTwoFactorError(res.error || 'Invalid verification code.');
        return;
      }

      setBackupCodes([]);
      updateUser({ twoFactorEnabled: false });
      resetTwoFactorPanel();
      toast.success('Two-factor authentication disabled.');
    } catch (err) {
      setTwoFactorError(err instanceof Error ? err.message : 'Failed to disable two-factor authentication.');
    } finally {
      setTwoFactorLoading(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <h1 className="text-2xl font-bold text-[#1a1a1a]">Settings</h1>

      <div className="grid md:grid-cols-2 gap-6">
        {/* Left Column: Profile Form */}
        <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-6 h-fit">
          <div>
            <h3 className="text-lg font-bold text-[#1a1a1a]">Profile Details</h3>
            <p className="text-xs text-[#999]">Update your personal contact details</p>
          </div>

          <div className="flex items-center gap-4 py-2">
            <div className="w-16 h-16 rounded-full bg-gradient-primary flex items-center justify-center text-white shadow-sm">
              <UserIcon className="w-8 h-8" />
            </div>
            <div>
              <p className="text-lg font-bold text-[#1a1a1a]">{firstName} {lastName}</p>
              <p className="text-xs text-[#666]">{email}</p>
            </div>
          </div>

          {profileSuccess && (
            <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3.5 rounded-xl flex gap-2">
              <Check className="w-4 h-4 text-green-600 flex-shrink-0" />
              <p>{profileSuccess}</p>
            </div>
          )}

          {profileError && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3.5 rounded-xl flex gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
              <p>{profileError}</p>
            </div>
          )}

          <form onSubmit={handleUpdateProfile} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">First Name</label>
                <Input
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Last Name</label>
                <Input
                  type="text"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                  required
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1a1a1a]">Email Address (Cannot change)</label>
              <Input
                type="email"
                value={email}
                disabled
                className="h-12 rounded-xl border-[#e2e2e2] bg-[#f5f5f5] cursor-not-allowed"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-[#1a1a1a]">Phone Number</label>
              <Input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="h-12 rounded-xl border-[#e2e2e2]"
                required
              />
            </div>

            <Button
              type="submit"
              disabled={profileLoading}
              className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
            >
              {profileLoading ? 'Saving Changes...' : 'Save Profile Changes'}
            </Button>
          </form>
        </div>

        {/* Right Column: Security and Password */}
        <div className="space-y-6">
          {/* Security / Password updates */}
          <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#1a1a1a]">Update Security Password</h3>
              <p className="text-xs text-[#999]">Ensure a strong password to protect assets</p>
            </div>

            {passwordSuccess && (
              <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3.5 rounded-xl flex gap-2">
                <Check className="w-4 h-4 text-green-600 flex-shrink-0" />
                <p>{passwordSuccess}</p>
              </div>
            )}

            {passwordError && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3.5 rounded-xl flex gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <p>{passwordError}</p>
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Current Password</label>
                <Input
                  type="password"
                  placeholder="••••••••"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#1a1a1a]">New Password</label>
                  <Input
                    type="password"
                    placeholder="Min 8 chars"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="h-12 rounded-xl border-[#e2e2e2]"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#1a1a1a]">Confirm Password</label>
                  <Input
                    type="password"
                    placeholder="••••••••"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="h-12 rounded-xl border-[#e2e2e2]"
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={passwordLoading}
                className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {passwordLoading ? 'Updating Password...' : 'Save New Password'}
              </Button>
            </form>
          </div>

          {/* Quick Actions / Two-Factor Settings */}
          <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-3">
            <h3 className="text-base font-bold text-[#1a1a1a] mb-1">Security Standards</h3>
            
            <button
              type="button"
              onClick={() => {
                setPinPanelOpen(!pinPanelOpen);
                setPinError(null);
                setPinSuccess(null);
              }}
              className="w-full flex items-center justify-between p-3.5 rounded-xl border border-[#e2e2e2]/60 hover:border-[#ea580c] transition-all bg-[#fcfcfc] text-left"
            >
              <div className="flex items-center gap-3">
                <Lock className="w-5 h-5 text-[#ea580c]" />
                <div>
                  <span className="font-bold text-xs text-[#1a1a1a] block">Transaction PIN</span>
                  <span className="text-[10px] text-[#999]">Requires 4-digit code to authorize transfers/withdrawals</span>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#999]" />
            </button>

            {pinPanelOpen && (
              <form onSubmit={handleUpdateTransactionPin} className="rounded-2xl border border-[#e2e2e2]/70 bg-[#fcfcfc] p-4 space-y-3">
                {pinSuccess && (
                  <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3 rounded-xl flex gap-2">
                    <Check className="w-4 h-4 flex-shrink-0" />
                    <p>{pinSuccess}</p>
                  </div>
                )}
                {pinError && (
                  <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3 rounded-xl flex gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <p>{pinError}</p>
                  </div>
                )}
                <div className="grid sm:grid-cols-3 gap-2">
                  <Input
                    value={currentPin}
                    onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="Current"
                    inputMode="numeric"
                    maxLength={4}
                    className="h-11 rounded-xl text-center tracking-[0.4em] font-mono"
                  />
                  <Input
                    value={newPin}
                    onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="New"
                    inputMode="numeric"
                    maxLength={4}
                    className="h-11 rounded-xl text-center tracking-[0.4em] font-mono"
                    required
                  />
                  <Input
                    value={confirmPin}
                    onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="Confirm"
                    inputMode="numeric"
                    maxLength={4}
                    className="h-11 rounded-xl text-center tracking-[0.4em] font-mono"
                    required
                  />
                </div>
                <Button
                  type="submit"
                  disabled={pinLoading}
                  className="w-full h-11 rounded-xl bg-gradient-primary text-white"
                >
                  {pinLoading ? 'Saving PIN...' : 'Save Transaction PIN'}
                </Button>
              </form>
            )}

            <button
              type="button"
              onClick={() => {
                if (user?.twoFactorEnabled) {
                  setBackupCodes([]);
                  setTwoFactorCode('');
                  setTwoFactorError(null);
                  setTwoFactorMode(twoFactorMode === 'disable' ? 'idle' : 'disable');
                } else {
                  handleStart2FASetup();
                }
              }}
              disabled={twoFactorLoading}
              className="w-full flex items-center justify-between p-3.5 rounded-xl border border-[#e2e2e2]/60 hover:border-[#ea580c] transition-all bg-[#fcfcfc] text-left"
            >
              <div className="flex items-center gap-3">
                <Shield className="w-5 h-5 text-[#ea580c]" />
                <div>
                  <span className="font-bold text-xs text-[#1a1a1a] block">Two-Factor Authentication (2FA)</span>
                  <span className="text-[10px] text-[#999]">Adds extra protection on logins</span>
                </div>
              </div>
              <span className={`px-2.5 py-0.5 border text-[10px] font-bold rounded-full ${
                user?.twoFactorEnabled
                  ? 'bg-green-50 border-green-200 text-green-600'
                  : 'bg-slate-50 border-slate-200 text-slate-500'
              }`}>
                {user?.twoFactorEnabled ? 'Active' : 'Off'}
              </span>
            </button>

            {twoFactorError && (
              <div className="bg-red-50 border border-red-200 text-red-600 text-xs p-3.5 rounded-xl flex gap-2">
                <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                <p>{twoFactorError}</p>
              </div>
            )}

            {twoFactorMode === 'setup' && (
              <div className="rounded-2xl border border-[#e2e2e2]/70 bg-[#fcfcfc] p-4 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[#1a1a1a]">Set up authenticator app</p>
                    <p className="text-xs text-[#666] mt-1">Scan the QR code, then enter the 6-digit code.</p>
                  </div>
                  <button
                    type="button"
                    onClick={resetTwoFactorPanel}
                    className="p-1 rounded-lg hover:bg-[#eeeeee] text-[#999]"
                    aria-label="Close 2FA setup"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {twoFactorQrCode && (
                  <div className="flex justify-center">
                    <img src={twoFactorQrCode} alt="Two-factor authentication QR code" className="w-40 h-40 rounded-xl border border-[#e2e2e2] bg-white p-2" />
                  </div>
                )}

                {twoFactorSecret && (
                  <div className="rounded-xl bg-white border border-[#e2e2e2] p-3">
                    <p className="text-[10px] uppercase font-bold text-[#999]">Manual key</p>
                    <p className="text-xs font-mono text-[#1a1a1a] break-all mt-1">{twoFactorSecret}</p>
                  </div>
                )}

                <div className="flex gap-2">
                  <Input
                    value={twoFactorCode}
                    onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    className="h-11 rounded-xl text-center tracking-[0.4em] font-mono"
                    maxLength={6}
                    disabled={twoFactorLoading}
                  />
                  <Button
                    type="button"
                    onClick={handleVerify2FA}
                    disabled={twoFactorLoading}
                    className="h-11 rounded-xl bg-gradient-primary text-white"
                  >
                    Verify
                  </Button>
                </div>
              </div>
            )}

            {twoFactorMode === 'disable' && (
              <div className="rounded-2xl border border-[#e2e2e2]/70 bg-[#fcfcfc] p-4 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[#1a1a1a]">Disable two-factor authentication</p>
                    <p className="text-xs text-[#666] mt-1">Enter your password and a current authenticator code to confirm.</p>
                  </div>
                  <button
                    type="button"
                    onClick={resetTwoFactorPanel}
                    className="p-1 rounded-lg hover:bg-[#eeeeee] text-[#999]"
                    aria-label="Close 2FA disable"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <Input
                  type="password"
                  value={twoFactorPassword}
                  onChange={(event) => setTwoFactorPassword(event.target.value)}
                  placeholder="Current account password"
                  className="h-11 rounded-xl"
                  disabled={twoFactorLoading}
                  autoComplete="current-password"
                />
                <div className="flex gap-2">
                  <Input
                    value={twoFactorCode}
                    onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    className="h-11 rounded-xl text-center tracking-[0.4em] font-mono"
                    maxLength={6}
                    disabled={twoFactorLoading}
                  />
                  <Button
                    type="button"
                    onClick={handleDisable2FA}
                    disabled={twoFactorLoading}
                    className="h-11 rounded-xl bg-red-600 hover:bg-red-700 text-white"
                  >
                    Disable
                  </Button>
                </div>
              </div>
            )}

            {backupCodes.length > 0 && (
              <div className="rounded-2xl border border-green-200 bg-green-50 p-4 space-y-3">
                <div>
                  <p className="text-sm font-bold text-green-800">Save your backup codes</p>
                  <p className="text-xs text-green-700 mt-1">Each code can be used once if your authenticator app is unavailable.</p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {backupCodes.map((code) => (
                    <span key={code} className="rounded-lg bg-white border border-green-200 p-2 text-center text-xs font-mono text-green-800">
                      {code}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Notifications Preferences */}
          <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#1a1a1a]">Notification Settings</h3>
              <p className="text-xs text-[#999]">Configure notification toggle defaults</p>
            </div>

            {prefsLoading ? (
              <div className="text-center py-4">
                <RefreshCw className="w-5 h-5 text-[#ea580c] animate-spin mx-auto" />
              </div>
            ) : (
              <div className="space-y-3">
                {[
                  { key: 'transactionAlerts', label: 'Transaction Live Alerts' },
                  { key: 'promotionalEmails', label: 'Promotional Offers & News' },
                  { key: 'securityAlerts', label: 'Critical Security Warnings' },
                  { key: 'priceAlerts', label: 'Crypto & Forex Price Alerts' },
                ].map((item) => {
                  const val = preferences[item.key as keyof typeof preferences];
                  return (
                    <div key={item.key} className="flex items-center justify-between p-3.5 rounded-xl border border-[#e2e2e2]/60 bg-[#fcfcfc]">
                      <span className="font-semibold text-xs text-[#1a1a1a]">{item.label}</span>
                      <button
                        type="button"
                        onClick={() => handleTogglePreference(item.key as any)}
                        className={`w-12 h-6 rounded-full transition-colors relative ${
                          val ? 'bg-[#ea580c]' : 'bg-[#e2e2e2]'
                        }`}
                      >
                        <div className={`w-5 h-5 bg-white rounded-full absolute top-0.5 transition-all shadow-sm ${
                          val ? 'left-6.5' : 'left-0.5'
                        }`} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* KYC, BVN & Email Verification */}
          <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-[#1a1a1a]">Identity & KYC Verification</h3>
                <p className="text-xs text-[#999]">Verify your BVN and ID to unlock virtual bank accounts</p>
              </div>
              <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase ${
                user?.kycStatus === 'verified'
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : user?.kycStatus === 'in_review'
                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                  : user?.kycStatus === 'rejected'
                  ? 'bg-red-50 text-red-700 border border-red-200'
                  : 'bg-slate-100 text-slate-600'
              }`}>
                {user?.kycStatus || 'pending'}
              </span>
            </div>

            {/* Email Verification Banner */}
            {user && user.isEmailVerified === false && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3">
                <div className="text-xs text-amber-800">
                  <p className="font-bold">Email not verified</p>
                  <p>Verify {user.email} to secure account recovery.</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={emailVerifyLoading}
                  onClick={async () => {
                    try {
                      setEmailVerifyLoading(true);
                      const res = await authApi.sendEmailVerification();
                      if (res.data?.success) {
                        toast.success(res.data.message || 'Verification email sent');
                      } else {
                        toast.error(res.error || 'Failed to send verification email');
                      }
                    } catch (err: any) {
                      toast.error(err.message || 'Failed to send verification email');
                    } finally {
                      setEmailVerifyLoading(false);
                    }
                  }}
                  className="bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs shrink-0"
                >
                  {emailVerifyLoading ? 'Sending...' : 'Send Link'}
                </Button>
              </div>
            )}

            {/* BVN Verification Form */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!/^\d{11}$/.test(bvnInput.trim())) {
                  toast.error('Please enter a valid 11-digit BVN');
                  return;
                }
                try {
                  setBvnLoading(true);
                  const res = await authApi.submitBvn(bvnInput.trim());
                  if (res.data?.success) {
                    updateUser({ kycStatus: res.data.kycStatus, bvnVerified: res.data.bvnVerified, hasBvn: true });
                    setBvnInput('');
                    // Immediately generate dedicated virtual account using the submitted BVN
                    const vaRes = await walletApi.getVirtualAccount().catch(() => null);
                    if (vaRes?.data?.success && vaRes.data.virtualAccount?.accountNumber) {
                      updateUser({ bvnVerified: true, hasBvn: true });
                      toast.success('BVN verified and your dedicated bank account is ready in My Wallet!');
                    } else {
                      toast.success(res.data.message || 'BVN saved! Open My Wallet to generate your bank account.');
                    }
                  } else {
                    toast.error(res.error || 'Failed to submit BVN');
                  }
                } catch (err: any) {
                  toast.error(err.message || 'Failed to submit BVN');
                } finally {
                  setBvnLoading(false);
                }
              }}
              className="space-y-2.5 p-4 rounded-2xl bg-[#fcfcfc] border border-[#e2e2e2]/60"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#1a1a1a]">Bank Verification Number (BVN)</span>
                {user?.bvnVerified && (
                  <span className="text-[11px] font-semibold text-emerald-600 flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> Verified
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  type="text"
                  maxLength={11}
                  placeholder={user?.hasBvn ? 'BVN on file (enter to update)' : 'Enter 11-digit BVN'}
                  value={bvnInput}
                  onChange={(e) => setBvnInput(e.target.value.replace(/\D/g, '').slice(0, 11))}
                  className="h-10 rounded-xl border-[#e2e2e2] text-xs font-mono"
                />
                <Button
                  type="submit"
                  disabled={bvnLoading || bvnInput.length !== 11}
                  className="h-10 rounded-xl bg-[#ea580c] hover:bg-[#c2410c] text-white text-xs px-4 shrink-0"
                >
                  {bvnLoading ? 'Saving...' : 'Submit BVN'}
                </Button>
              </div>
            </form>

            {/* ID Document Form */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!kycIdNumber.trim()) {
                  toast.error('Enter your ID number');
                  return;
                }
                try {
                  setKycLoading(true);
                  if (!kycFile) { toast.error('Select a PDF or image of your ID'); return; }
                  if (kycFile.size > 5 * 1024 * 1024) { toast.error('Document must be under 5 MB'); return; }
                  const content = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
                    reader.onerror = reject;
                    reader.readAsDataURL(kycFile);
                  });
                  const upload = await authApi.uploadKycDocument({ fileName: kycFile.name, mimeType: kycFile.type, content });
                  if (!upload.data?.success || !upload.data.documentPath) {
                    toast.error(upload.error || 'Document upload failed'); return;
                  }
                  const res = await authApi.submitKyc({
                    idType: kycIdType,
                    idNumber: kycIdNumber.trim(),
                    documentPath: upload.data.documentPath
                  });
                  if (res.data?.success) {
                    toast.success(res.data.message || 'KYC submitted for review');
                    updateUser({ kycStatus: res.data.kycStatus });
                    setKycIdNumber('');
                    setKycFile(null);
                  } else {
                    toast.error(res.error || 'Failed to submit KYC');
                  }
                } catch (err: any) {
                  toast.error(err.message || 'Failed to submit KYC');
                } finally {
                  setKycLoading(false);
                }
              }}
              className="space-y-3 p-4 rounded-2xl bg-[#fcfcfc] border border-[#e2e2e2]/60"
            >
              <span className="text-xs font-bold text-[#1a1a1a] block">Government ID Submission</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={kycIdType}
                  onChange={(e) => setKycIdType(e.target.value)}
                  className="h-10 rounded-xl border border-[#e2e2e2] bg-white px-3 text-xs text-[#1a1a1a]"
                >
                  <option value="nin">NIN (National ID)</option>
                  <option value="passport">International Passport</option>
                  <option value="drivers_license">Driver&apos;s License</option>
                  <option value="voters_card">Voter&apos;s Card</option>
                </select>
                <Input
                  type="text"
                  placeholder="ID Number"
                  value={kycIdNumber}
                  onChange={(e) => setKycIdNumber(e.target.value)}
                  className="h-10 rounded-xl border-[#e2e2e2] text-xs"
                />
              </div>
              <Input
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => setKycFile(e.target.files?.[0] || null)}
                className="h-10 rounded-xl border-[#e2e2e2] text-xs"
              />
              <Button
                type="submit"
                disabled={kycLoading || !kycIdNumber.trim() || !kycFile}
                variant="outline"
                className="w-full h-10 rounded-xl border-[#ea580c] text-[#ea580c] hover:bg-orange-50 text-xs font-semibold"
              >
                {kycLoading ? 'Submitting...' : 'Submit ID for KYC Review'}
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
