import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Building2,
  CheckCircle2,
  Coins,
  Copy,
  ExternalLink,
  FileText,
  KeyRound,
  Landmark,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  User as UserIcon,
  Wallet
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { adminApi } from '@/services/api';

interface AdminCustomerDetailViewProps {
  userId: string;
  isSuperAdmin: boolean;
  onBack: () => void;
  onUpdated: () => void;
}

const formatNgn = (value?: number | string) =>
  `₦${Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDate = (value?: string | null) => {
  if (!value) return 'N/A';
  return new Intl.DateTimeFormat('en-NG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
};

const statusBadge = (status?: string) => {
  switch (status) {
    case 'verified':
    case 'completed':
    case 'repaid':
    case 'active':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'in_review':
    case 'pending':
    case 'pending_approval':
    case 'processing':
      return 'border-amber-200 bg-amber-50 text-amber-700';
    case 'rejected':
    case 'failed':
    case 'liquidated':
    case 'cancelled':
      return 'border-red-200 bg-red-50 text-red-700';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700';
  }
};

export const AdminCustomerDetailView = ({
  userId,
  isSuperAdmin,
  onBack,
  onUpdated
}: AdminCustomerDetailViewProps) => {
  const [loading, setLoading] = useState(true);
  const [syncingCrypto, setSyncingCrypto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<any>(null);

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    role: 'user',
    accountType: 'individual',
    kycStatus: 'pending',
    isActive: true,
    isEmailVerified: false,
    isPhoneVerified: false,
    walletFrozen: false,
    freezeReason: '',
    dailyTransfer: 500000,
    dailyWithdrawal: 1000000,
    singleTransfer: 200000
  });

  const [walletAdj, setWalletAdj] = useState<{ type: 'credit' | 'debit'; amount: string; reason: string }>({
    type: 'credit',
    amount: '',
    reason: ''
  });
  const [adjLoading, setAdjLoading] = useState(false);

  const [notifyForm, setNotifyForm] = useState({ title: '', message: '' });
  const [notifyLoading, setNotifyLoading] = useState(false);
  const [pinResetLoading, setPinResetLoading] = useState(false);

  const fetchDetail = useCallback(async () => {
    try {
      setLoading(true);
      const res = await adminApi.getUser(userId);
      if (!res.data?.success || !res.data.user) {
        toast.error(res.error || 'Failed to load customer profile');
        return;
      }
      setDetail(res.data);
      const u = res.data.user;
      const w = res.data.wallet || {};
      const lim = w.limits || {};
      setForm({
        firstName: u.first_name || '',
        lastName: u.last_name || '',
        phone: u.phone || '',
        role: u.role || 'user',
        accountType: u.account_type || 'individual',
        kycStatus: u.kyc_status || 'pending',
        isActive: u.is_active !== false,
        isEmailVerified: Boolean(u.is_email_verified),
        isPhoneVerified: Boolean(u.is_phone_verified),
        walletFrozen: Boolean(w.is_frozen),
        freezeReason: w.freeze_reason || '',
        dailyTransfer: Number(lim.dailyTransfer ?? 500000),
        dailyWithdrawal: Number(lim.dailyWithdrawal ?? 1000000),
        singleTransfer: Number(lim.singleTransfer ?? 200000)
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load customer profile');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const res = await adminApi.updateUser(userId, {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        phone: form.phone.trim(),
        role: form.role,
        accountType: form.accountType,
        kycStatus: form.kycStatus,
        isActive: form.isActive,
        isEmailVerified: form.isEmailVerified,
        isPhoneVerified: form.isPhoneVerified,
        walletFrozen: form.walletFrozen,
        freezeReason: form.walletFrozen ? form.freezeReason.trim() : '',
        limits: {
          ...(detail?.wallet?.limits || {}),
          dailyTransfer: Number(form.dailyTransfer) || 500000,
          dailyWithdrawal: Number(form.dailyWithdrawal) || 1000000,
          singleTransfer: Number(form.singleTransfer) || 200000
        }
      });
      if (res.data?.success) {
        toast.success('Customer profile & wallet controls updated');
        await fetchDetail();
        onUpdated();
      } else {
        toast.error(res.error || 'Failed to update customer');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update customer');
    } finally {
      setSaving(false);
    }
  };

  const handleWalletAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(walletAdj.amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      toast.error('Enter a valid positive NGN amount');
      return;
    }
    if (!walletAdj.reason.trim()) {
      toast.error('Enter a reason for the audit trail');
      return;
    }
    try {
      setAdjLoading(true);
      const res = await adminApi.adjustUserWallet(userId, {
        type: walletAdj.type,
        amount: numeric,
        reason: walletAdj.reason.trim()
      });
      if (res.data?.success) {
        toast.success(res.data.message || 'Wallet adjusted');
        setWalletAdj({ type: 'credit', amount: '', reason: '' });
        await fetchDetail();
        onUpdated();
      } else {
        toast.error(res.error || 'Wallet adjustment failed');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Wallet adjustment failed');
    } finally {
      setAdjLoading(false);
    }
  };

  const handleResetPin = async () => {
    try {
      setPinResetLoading(true);
      const res = await adminApi.resetUserPin(userId);
      if (res.data?.success) {
        toast.success(res.data.message || 'Transaction PIN reset');
        await fetchDetail();
      } else {
        toast.error(res.error || 'Failed to reset PIN');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reset PIN');
    } finally {
      setPinResetLoading(false);
    }
  };

  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notifyForm.title.trim() || !notifyForm.message.trim()) {
      toast.error('Enter both title and message');
      return;
    }
    try {
      setNotifyLoading(true);
      const res = await adminApi.sendUserNotification(userId, {
        title: notifyForm.title.trim(),
        message: notifyForm.message.trim()
      });
      if (res.data?.success) {
        toast.success('Notification sent to customer');
        setNotifyForm({ title: '', message: '' });
      } else {
        toast.error(res.error || 'Failed to send notification');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send notification');
    } finally {
      setNotifyLoading(false);
    }
  };

  if (loading && !detail) {
    return (
      <div className="flex min-h-[420px] items-center justify-center rounded-2xl border border-slate-200 bg-white">
        <Loader2 className="h-7 w-7 animate-spin text-[#ea580c]" />
      </div>
    );
  }

  const u = detail?.user;
  const w = detail?.wallet;
  const transactions = detail?.recentTransactions || [];
  const loans = detail?.loans || [];
  const kycDocs = Array.isArray(u?.kyc_documents) ? u.kyc_documents : [];
  const cryptoBalances = Array.isArray(w?.crypto_balances) ? w.crypto_balances : [];
  const lockedCrypto = Array.isArray(w?.locked_crypto_balances) ? w.locked_crypto_balances : [];
  const va = w?.virtual_account || null;

  return (
    <div className="space-y-5 max-w-full min-w-0 overflow-x-hidden">
      {/* Top Action Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 sm:flex-row sm:items-center sm:justify-between min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 min-w-0">
          <Button variant="outline" size="sm" onClick={onBack} className="w-fit shrink-0">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Back to Users
          </Button>
          <div className="flex items-center gap-3 min-w-0">
          <div className="h-11 w-11 sm:h-12 sm:w-12 rounded-full bg-gradient-primary overflow-hidden flex items-center justify-center text-white shrink-0 border-2 border-orange-100">
            {u?.avatar ? (
              <img src={u.avatar} alt={u.first_name || 'Customer'} className="h-full w-full object-cover" />
            ) : (
              <UserIcon className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="text-base sm:text-lg font-black text-slate-900 truncate">
                {`${u?.first_name || ''} ${u?.last_name || ''}`.trim() || u?.email}
              </h3>
              <Badge variant="outline" className={u?.is_active ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}>
                {u?.is_active ? 'Active' : 'Suspended'}
              </Badge>
              <Badge variant="outline" className={statusBadge(u?.kyc_status)}>
                KYC: {String(u?.kyc_status || 'pending').toUpperCase()}
              </Badge>
              <Badge variant="outline" className={u?.bvn_verified ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'}>
                BVN: {u?.bvn_verified ? `Verified ••••${u?.bvn_last4 || ''}` : u?.has_bvn ? `On file ••••${u?.bvn_last4 || ''}` : 'Not submitted'}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 break-all sm:truncate">
              {u?.email} · {u?.phone || 'No phone'} · Ref: <span className="font-mono">{u?.referral_code || 'N/A'}</span> · Joined {formatDate(u?.created_at)}
            </p>
          </div>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => void fetchDetail()} disabled={loading} className="shrink-0">
          <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* 4 Financial & Wallet KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Naira Wallet Balance</span>
              <Wallet className="h-4 w-4 text-[#ea580c]" />
            </div>
            <p className="mt-2 text-2xl font-black text-slate-900">{formatNgn(w?.naira_balance)}</p>
            <div className="mt-1.5 flex items-center justify-between text-xs">
              <span className="text-slate-500">Ledger: {formatNgn(w?.naira_ledger_balance)}</span>
              {w?.is_frozen && <Badge variant="destructive" className="text-[10px]">FROZEN</Badge>}
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Dedicated Virtual Account</span>
              <Building2 className="h-4 w-4 text-blue-600" />
            </div>
            {va?.accountNumber ? (
              <div className="mt-2 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-lg font-black font-mono text-slate-900">{va.accountNumber}</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(va.accountNumber);
                      toast.success('Account number copied');
                    }}
                    className="text-slate-400 hover:text-[#ea580c]"
                    title="Copy account number"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600 font-medium">{va.bankName}</p>
                <p className="text-[11px] text-slate-400 truncate">{va.accountName}</p>
              </div>
            ) : (
              <div className="mt-2">
                <p className="text-sm font-bold text-slate-400">Not generated yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  {u?.has_bvn ? 'BVN on file — ready to generate' : 'Waiting for customer BVN'}
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-5">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <Coins className="h-4 w-4 text-amber-600" />
                Crypto Holdings
              </span>
              <button
                type="button"
                disabled={syncingCrypto}
                onClick={async () => {
                  try {
                    setSyncingCrypto(true);
                    const res = await adminApi.syncUserCryptoDeposits(userId);
                    if (res.data?.success) {
                      if (res.data.creditedCount > 0) {
                        toast.success(res.data.message || `Credited ${res.data.creditedCount} deposit(s)!`);
                        await fetchDetail();
                        onUpdated();
                      } else if (Array.isArray(res.data.warnings) && res.data.warnings.length > 0) {
                        toast.error(res.data.message || res.data.warnings[0]?.message || 'Sync warning');
                      } else {
                        toast.info(res.data.message || 'Crypto balances are up to date.');
                      }
                    } else {
                      toast.error(res.error || 'Could not sync crypto deposits');
                    }
                  } catch {
                    toast.error('Could not sync crypto deposits');
                  } finally {
                    setSyncingCrypto(false);
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-orange-50 hover:bg-orange-100 text-[#ea580c] text-[10px] font-bold transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`h-3 w-3 ${syncingCrypto ? 'animate-spin' : ''}`} />
                {syncingCrypto ? 'Syncing...' : 'Sync Crypto'}
              </button>
            </div>
            <div className="mt-2 space-y-1 text-xs">
              {['btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb'].map((sym) => {
                const avail = Number(cryptoBalances.find((c: any) => String(c.symbol).toLowerCase() === sym)?.balance || 0);
                const locked = Number(lockedCrypto.find((c: any) => String(c.symbol).toLowerCase() === sym)?.balance || 0);
                const dec = sym === 'usdt' || sym === 'usdc' ? 2 : 6;
                return (
                  <div key={sym} className="flex items-center justify-between">
                    <span className="font-bold uppercase text-slate-600">{sym}</span>
                    <span className="font-mono text-slate-900">
                      {avail.toFixed(dec)}
                      {locked > 0 && <span className="text-amber-700 ml-1">(+{locked.toFixed(4)} locked)</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Security &amp; Loans</span>
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-2 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Transaction PIN</span>
                <span className="font-bold">{u?.has_transaction_pin ? 'Configured' : 'Not set'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">2FA Status</span>
                <span className="font-bold">{u?.two_factor_enabled ? 'Enabled' : 'Disabled'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Crypto Loans</span>
                <span className="font-bold">{loans.filter((l: any) => l.status === 'active').length} active / {loans.length} total</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left Column: Profile, Controls, KYC Docs & Security */}
        <div className="space-y-6 xl:col-span-5">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base">Profile, KYC &amp; Wallet Controls</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">First Name</Label>
                    <Input value={form.firstName} onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Last Name</Label>
                    <Input value={form.lastName} onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))} />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Phone Number</Label>
                    <Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Role</Label>
                    <Select value={form.role} onValueChange={(role) => setForm((f) => ({ ...f, role }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="user">User</SelectItem>
                        <SelectItem value="driver">Driver</SelectItem>
                        <SelectItem value="admin">Admin</SelectItem>
                        {isSuperAdmin && <SelectItem value="super_admin">Super Admin</SelectItem>}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">KYC Status</Label>
                    <Select value={form.kycStatus} onValueChange={(kycStatus) => setForm((f) => ({ ...f, kycStatus }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pending">Pending</SelectItem>
                        <SelectItem value="in_review">In Review</SelectItem>
                        <SelectItem value="verified">Verified</SelectItem>
                        <SelectItem value="rejected">Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Account Type</Label>
                    <Select value={form.accountType} onValueChange={(accountType) => setForm((f) => ({ ...f, accountType }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="individual">Individual</SelectItem>
                        <SelectItem value="business">Business</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px]">Single Transfer</Label>
                    <Input type="number" value={form.singleTransfer} onChange={(e) => setForm((f) => ({ ...f, singleTransfer: Number(e.target.value) }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">Daily Transfer</Label>
                    <Input type="number" value={form.dailyTransfer} onChange={(e) => setForm((f) => ({ ...f, dailyTransfer: Number(e.target.value) }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">Daily Withdraw</Label>
                    <Input type="number" value={form.dailyWithdrawal} onChange={(e) => setForm((f) => ({ ...f, dailyWithdrawal: Number(e.target.value) }))} />
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3 bg-slate-50/50">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Account Active</span>
                    <Switch checked={form.isActive} onCheckedChange={(isActive) => setForm((f) => ({ ...f, isActive }))} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Email Verified</span>
                    <Switch checked={form.isEmailVerified} onCheckedChange={(isEmailVerified) => setForm((f) => ({ ...f, isEmailVerified }))} />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-red-700 flex items-center gap-1">
                      <Lock className="h-3.5 w-3.5" /> Freeze Wallet
                    </span>
                    <Switch checked={form.walletFrozen} onCheckedChange={(walletFrozen) => setForm((f) => ({ ...f, walletFrozen }))} />
                  </div>
                  {form.walletFrozen && (
                    <Input
                      placeholder="Freeze reason (shown in audit log)"
                      value={form.freezeReason}
                      onChange={(e) => setForm((f) => ({ ...f, freezeReason: e.target.value }))}
                      className="mt-2 bg-white text-xs"
                    />
                  )}
                </div>

                <Button type="submit" disabled={saving} className="w-full bg-[#ea580c] hover:bg-[#c2410c] text-white">
                  {saving ? 'Saving Changes...' : 'Save Profile & Wallet Controls'}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* KYC Documents */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#ea580c]" />
                KYC Documents ({kycDocs.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {kycDocs.length === 0 ? (
                <p className="text-xs text-slate-500">No KYC documents uploaded yet.</p>
              ) : (
                kycDocs.map((doc: any, idx: number) => (
                  <div key={idx} className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-xs">
                    <div>
                      <p className="font-bold uppercase text-slate-800">{doc.type || doc.idType || 'Document'}</p>
                      <p className="text-slate-500 font-mono">{doc.number || doc.idNumber || 'No ID number'}</p>
                    </div>
                    {doc.documentUrl ? (
                      <a
                        href={doc.documentUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[#ea580c] hover:underline"
                      >
                        View <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    ) : (
                      <span className="text-slate-400">No file URL</span>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {/* Security & Direct Notification */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Bell className="h-4 w-4 text-[#ea580c]" />
                Quick Actions &amp; Direct Notification
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Button
                type="button"
                variant="outline"
                disabled={pinResetLoading}
                onClick={handleResetPin}
                className="w-full justify-start text-amber-700 border-amber-200 hover:bg-amber-50"
              >
                <KeyRound className="h-4 w-4 mr-2" />
                {pinResetLoading ? 'Resetting PIN...' : 'Reset Customer Transaction PIN'}
              </Button>

              <form onSubmit={handleSendNotification} className="space-y-2.5 pt-2 border-t border-slate-100">
                <Label className="text-xs font-bold">Send In-App / Email Notification</Label>
                <Input
                  placeholder="Notification title"
                  value={notifyForm.title}
                  onChange={(e) => setNotifyForm((n) => ({ ...n, title: e.target.value }))}
                />
                <Textarea
                  rows={3}
                  placeholder="Write message to customer..."
                  value={notifyForm.message}
                  onChange={(e) => setNotifyForm((n) => ({ ...n, message: e.target.value }))}
                />
                <Button type="submit" variant="outline" disabled={notifyLoading} className="w-full">
                  {notifyLoading ? 'Sending...' : 'Send Notification'}
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Wallet Credit/Debit, Crypto Loans, Transactions */}
        <div className="space-y-6 xl:col-span-7">
          {/* Super Admin Wallet Credit / Debit */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-[#ea580c]" />
                  Manual Wallet Adjustment (NGN)
                </span>
                {!isSuperAdmin && <Badge variant="outline">Super Admin Only</Badge>}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleWalletAdjust} className="grid gap-3 sm:grid-cols-12">
                <div className="sm:col-span-3">
                  <Select
                    value={walletAdj.type}
                    onValueChange={(type: 'credit' | 'debit') => setWalletAdj((a) => ({ ...a, type }))}
                    disabled={!isSuperAdmin}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="credit">Credit (+)</SelectItem>
                      <SelectItem value="debit">Debit (-)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="sm:col-span-4">
                  <Input
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="Amount (NGN)"
                    value={walletAdj.amount}
                    onChange={(e) => setWalletAdj((a) => ({ ...a, amount: e.target.value }))}
                    disabled={!isSuperAdmin}
                  />
                </div>
                <div className="sm:col-span-5">
                  <Input
                    placeholder="Reason (required for audit)"
                    value={walletAdj.reason}
                    onChange={(e) => setWalletAdj((a) => ({ ...a, reason: e.target.value }))}
                    disabled={!isSuperAdmin}
                  />
                </div>
                <div className="sm:col-span-12 flex justify-end">
                  <Button
                    type="submit"
                    disabled={!isSuperAdmin || adjLoading}
                    variant={walletAdj.type === 'debit' ? 'destructive' : 'default'}
                    className={walletAdj.type === 'credit' ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : ''}
                  >
                    <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    {adjLoading ? 'Applying...' : walletAdj.type === 'credit' ? 'Credit Wallet' : 'Debit Wallet'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Customer Crypto Loans */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Landmark className="h-4 w-4 text-[#ea580c]" />
                Crypto Loans ({loans.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loans.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No crypto loans for this customer.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Ref</TableHead>
                        <TableHead>Collateral</TableHead>
                        <TableHead>Principal</TableHead>
                        <TableHead>Repaid / Total</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {loans.map((loan: any) => (
                        <TableRow key={loan.id}>
                          <TableCell className="font-mono text-xs">{loan.reference}</TableCell>
                          <TableCell className="text-xs font-semibold">
                            {loan.collateral_amount} {String(loan.collateral_symbol || '').toUpperCase()}
                          </TableCell>
                          <TableCell className="text-xs font-bold">{formatNgn(loan.principal_ngn)}</TableCell>
                          <TableCell className="text-xs">
                            {formatNgn(loan.amount_repaid_ngn)} / {formatNgn(loan.total_repayable_ngn)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`capitalize text-[10px] ${statusBadge(loan.status)}`}>
                              {String(loan.status || '').replace('_', ' ')}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Recent Transactions */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base">Recent Transactions ({transactions.length})</CardTitle>
            </CardHeader>
            <CardContent>
              {transactions.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No transactions recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Reference</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Amount</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Date</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {transactions.map((tx: any) => (
                        <TableRow key={tx.id}>
                          <TableCell className="font-mono text-xs">
                            <div>{tx.reference}</div>
                            <div className="font-sans text-[11px] text-slate-500 truncate max-w-[200px]">{tx.description}</div>
                          </TableCell>
                          <TableCell className="text-xs capitalize">{tx.type || tx.category}</TableCell>
                          <TableCell className={`text-xs font-bold ${tx.direction === 'credit' ? 'text-emerald-700' : 'text-slate-900'}`}>
                            {tx.direction === 'credit' ? '+' : '-'}{formatNgn(tx.amount)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`capitalize text-[10px] ${statusBadge(tx.status)}`}>
                              {tx.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-slate-500 whitespace-nowrap">{formatDate(tx.created_at)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
