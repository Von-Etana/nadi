import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Landmark,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wallet
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { BitcoinIcon, EthereumIcon, TetherIcon } from '@/components/icons';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { loansApi } from '@/services/api';

type LoanConfig = {
  enabled: boolean;
  approvalMode: 'automatic' | 'manual';
  autoApprovalMaxNgn?: number;
  monthlyInterestRatePercent: number;
  maxLtvPercent: number;
  marginCallLtvPercent: number;
  liquidationLtvPercent: number;
  liquidationFeePercent?: number;
  gracePeriodDays?: number;
  latePenaltyPercentPerDay?: number;
  allowedTenuresDays: number[];
  minLoanNgn: number;
  maxLoanNgn: number;
  maxActiveLoansPerUser: number;
  requireKyc: boolean;
};

type LoanRow = {
  id: string;
  reference: string;
  collateral_symbol: 'btc' | 'eth' | 'usdt';
  collateral_amount: number;
  collateral_price_ngn: number;
  collateral_value_ngn: number;
  principal_ngn: number;
  interest_rate_monthly: number;
  tenure_days: number;
  interest_ngn: number;
  total_repayable_ngn: number;
  amount_repaid_ngn: number;
  initial_ltv_percent: number;
  approval_mode: 'automatic' | 'manual';
  status: 'pending_approval' | 'active' | 'repaid' | 'rejected' | 'cancelled' | 'liquidated';
  due_date?: string | null;
  created_at: string;
  review_note?: string | null;
  currentCollateralPriceNgn: number;
  currentCollateralValueNgn: number;
  remainingBalanceNgn: number;
  currentLtvPercent: number;
  healthFactor: number | null;
  isOverdue: boolean;
  overdueDays?: number;
  inGracePeriod?: boolean;
  estimatedLatePenaltyNgn?: number;
  healthStatus: 'healthy' | 'margin_call' | 'liquidatable' | 'liquidated';
  marginCallLtvPercent: number;
  liquidationLtvPercent: number;
};

const ASSET_META = [
  { id: 'btc' as const, name: 'Bitcoin', symbol: 'BTC', icon: BitcoinIcon },
  { id: 'eth' as const, name: 'Ethereum', symbol: 'ETH', icon: EthereumIcon },
  { id: 'usdt' as const, name: 'Tether', symbol: 'USDT', icon: TetherIcon }
];

const formatNgn = (value?: number) =>
  `₦${Number(value || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatCrypto = (amount?: number, symbol = 'btc') => {
  const decimals = symbol.toLowerCase() === 'usdt' ? 2 : 6;
  return Number(amount || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: decimals });
};

const statusBadgeStyle = (status: LoanRow['status']) => {
  switch (status) {
    case 'active':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'pending_approval':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'repaid':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'rejected':
    case 'liquidated':
      return 'bg-red-50 text-red-700 border-red-200';
    default:
      return 'bg-gray-50 text-gray-600 border-gray-200';
  }
};

export const LoansTab = () => {
  const {
    pinModalOpen,
    pinModalTitle,
    pinModalDescription,
    requestPin,
    handlePinSuccess,
    closePinModal
  } = usePinConfirmation();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [config, setConfig] = useState<LoanConfig | null>(null);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [availableCrypto, setAvailableCrypto] = useState<Record<string, number>>({});
  const [lockedCrypto, setLockedCrypto] = useState<Record<string, number>>({});
  const [nairaBalance, setNairaBalance] = useState(0);
  const [loans, setLoans] = useState<LoanRow[]>([]);
  const [summary, setSummary] = useState({
    activeCount: 0,
    pendingCount: 0,
    totalOutstandingNgn: 0,
    totalLockedCollateralValueNgn: 0,
    marginCallCount: 0
  });

  // Borrow calculator state
  const [collateralSymbol, setCollateralSymbol] = useState<'btc' | 'eth' | 'usdt'>('usdt');
  const [collateralAmount, setCollateralAmount] = useState('');
  const [targetLtv, setTargetLtv] = useState<number>(50);
  const [tenureDays, setTenureDays] = useState<number>(30);
  const [termsAccepted, setTermsAccepted] = useState(false);

  // Repayment & Top-up modal state
  const [repayLoan, setRepayLoan] = useState<LoanRow | null>(null);
  const [repayAmount, setRepayAmount] = useState('');
  const [topUpLoan, setTopUpLoan] = useState<LoanRow | null>(null);
  const [topUpAmount, setTopUpAmount] = useState('');
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [cfgRes, loansRes] = await Promise.all([loansApi.getConfig(), loansApi.getMyLoans()]);
      if (cfgRes.data?.success) {
        const nextCfg: LoanConfig = cfgRes.data.config;
        setConfig(nextCfg);
        setPrices(cfgRes.data.prices || {});
        setAvailableCrypto(cfgRes.data.wallet?.availableCrypto || {});
        setLockedCrypto(cfgRes.data.wallet?.lockedCrypto || {});
        setNairaBalance(Number(cfgRes.data.wallet?.nairaBalance || 0));
        if (nextCfg.allowedTenuresDays?.length) {
          setTenureDays((prev) => (nextCfg.allowedTenuresDays.includes(prev) ? prev : nextCfg.allowedTenuresDays[0]));
        }
        setTargetLtv((prev) => (prev > nextCfg.maxLtvPercent ? nextCfg.maxLtvPercent : prev));
      } else if (cfgRes.error) {
        toast.error(cfgRes.error);
      }

      if (loansRes.data?.success) {
        setLoans(loansRes.data.loans || []);
        if (loansRes.data.summary) setSummary(loansRes.data.summary);
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to load crypto loan data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const availableSelected = Number(availableCrypto[collateralSymbol] || 0);
  const selectedPrice = Number(prices[collateralSymbol] || 0);
  const numericCollateral = Number(collateralAmount || 0);

  const preview = useMemo(() => {
    if (!config || !Number.isFinite(numericCollateral) || numericCollateral <= 0 || selectedPrice <= 0) {
      return null;
    }
    const collateralValueNgn = numericCollateral * selectedPrice;
    const maxBorrowableNgn = collateralValueNgn * (config.maxLtvPercent / 100);
    const principalNgn = Math.round(collateralValueNgn * (targetLtv / 100) * 100) / 100;
    const interestNgn = Math.round(principalNgn * (config.monthlyInterestRatePercent / 100) * (tenureDays / 30) * 100) / 100;
    const totalRepayableNgn = Math.round((principalNgn + interestNgn) * 100) / 100;
    const dueDate = new Date(Date.now() + tenureDays * 24 * 60 * 60 * 1000);
    return {
      collateralValueNgn,
      maxBorrowableNgn,
      principalNgn,
      interestNgn,
      totalRepayableNgn,
      dueDate
    };
  }, [config, numericCollateral, selectedPrice, targetLtv, tenureDays]);

  const totalAvailableCryptoValue = useMemo(() => {
    return ASSET_META.reduce((sum, a) => sum + Number(availableCrypto[a.id] || 0) * Number(prices[a.id] || 0), 0);
  }, [availableCrypto, prices]);

  const handleQuickFill = (fraction: number) => {
    if (availableSelected <= 0) return;
    const decimals = collateralSymbol === 'usdt' ? 4 : 8;
    const val = Math.floor(availableSelected * fraction * Math.pow(10, decimals)) / Math.pow(10, decimals);
    setCollateralAmount(val > 0 ? String(val) : '');
  };

  const handleApplyLoan = () => {
    if (!config?.enabled) {
      toast.error('Crypto loans are currently paused.');
      return;
    }
    if (!preview || numericCollateral <= 0) {
      toast.error('Enter a valid collateral amount.');
      return;
    }
    if (numericCollateral > availableSelected) {
      toast.error(`Insufficient available ${collateralSymbol.toUpperCase()} balance.`);
      return;
    }
    if (preview.principalNgn < config.minLoanNgn) {
      toast.error(`Minimum loan amount is ${formatNgn(config.minLoanNgn)}.`);
      return;
    }
    if (preview.principalNgn > config.maxLoanNgn) {
      toast.error(`Maximum loan amount is ${formatNgn(config.maxLoanNgn)}.`);
      return;
    }

    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await loansApi.apply({
            collateralSymbol,
            collateralAmount: numericCollateral,
            principalNgn: preview.principalNgn,
            tenureDays,
            transactionPin
          });
          if (res.data?.success) {
            toast.success(res.data.message || 'Loan request submitted!');
            setCollateralAmount('');
            await loadData();
          } else {
            toast.error(res.error || 'Loan request failed');
          }
        } catch (err: any) {
          toast.error(err.message || 'Loan request failed');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: 'Confirm Crypto Loan',
        description: `Lock ${formatCrypto(numericCollateral, collateralSymbol)} ${collateralSymbol.toUpperCase()} as collateral to borrow ${formatNgn(preview.principalNgn)}.`
      }
    );
  };

  const handleCancelLoan = async (loan: LoanRow) => {
    try {
      setCancellingId(loan.id);
      const res = await loansApi.cancel(loan.id, 'Cancelled by user');
      if (res.data?.success) {
        toast.success('Loan cancelled and collateral unlocked.');
        await loadData();
      } else {
        toast.error(res.error || 'Failed to cancel loan');
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to cancel loan');
    } finally {
      setCancellingId(null);
    }
  };

  const handleConfirmRepay = () => {
    if (!repayLoan) return;
    const amt = Number(repayAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid repayment amount.');
      return;
    }
    if (amt > nairaBalance) {
      toast.error(`Insufficient Naira wallet balance (${formatNgn(nairaBalance)}).`);
      return;
    }

    const loanTarget = repayLoan;
    setRepayLoan(null);

    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await loansApi.repay(loanTarget.id, {
            amountNgn: amt,
            transactionPin
          });
          if (res.data?.success) {
            toast.success(res.data.message || 'Repayment processed!');
            setRepayAmount('');
            await loadData();
          } else {
            toast.error(res.error || 'Repayment failed');
          }
        } catch (err: any) {
          toast.error(err.message || 'Repayment failed');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: 'Confirm Loan Repayment',
        description: `Pay ${formatNgn(Math.min(amt, loanTarget.remainingBalanceNgn))} toward loan ${loanTarget.reference}.`
      }
    );
  };

  const handleConfirmTopUp = () => {
    if (!topUpLoan) return;
    const amt = Number(topUpAmount);
    const avail = Number(availableCrypto[topUpLoan.collateral_symbol] || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid collateral top-up amount.');
      return;
    }
    if (amt > avail) {
      toast.error(`Insufficient available ${topUpLoan.collateral_symbol.toUpperCase()} balance.`);
      return;
    }

    const loanTarget = topUpLoan;
    setTopUpLoan(null);

    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await loansApi.topUpCollateral(loanTarget.id, {
            amount: amt,
            transactionPin
          });
          if (res.data?.success) {
            toast.success(res.data.message || 'Collateral topped up!');
            setTopUpAmount('');
            await loadData();
          } else {
            toast.error(res.error || 'Collateral top-up failed');
          }
        } catch (err: any) {
          toast.error(err.message || 'Collateral top-up failed');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: 'Confirm Collateral Top-Up',
        description: `Lock an extra ${formatCrypto(amt, loanTarget.collateral_symbol)} ${loanTarget.collateral_symbol.toUpperCase()} on loan ${loanTarget.reference}.`
      }
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3 text-[#666]">
        <RefreshCw className="w-7 h-7 animate-spin text-[#ea580c]" />
        <p className="text-sm font-medium">Loading crypto loan desk...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#1a1a1a]">Crypto-Backed Loans</h2>
          <p className="text-sm text-[#666]">
            Lock your crypto collateral to borrow up to{' '}
            <span className="font-semibold text-[#ea580c]">{config?.maxLtvPercent ?? 80}% LTV</span> in Naira instantly.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {config && (
            <Badge
              variant="outline"
              className={
                config.approvalMode === 'automatic'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 px-3 py-1'
                  : 'border-amber-200 bg-amber-50 text-amber-700 px-3 py-1'
              }
            >
              {config.approvalMode === 'automatic' ? 'Instant Auto-Approval' : 'Manual Admin Approval'}
            </Badge>
          )}
          <Button variant="outline" size="sm" onClick={() => void loadData()} className="gap-1.5 rounded-xl">
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Margin call alert banner */}
      {summary.marginCallCount > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-sm text-amber-900">
            <p className="font-bold">Margin Call Warning ({summary.marginCallCount} loan{summary.marginCallCount > 1 ? 's' : ''})</p>
            <p className="text-xs mt-0.5 text-amber-800">
              One or more active loans have reached the {config?.marginCallLtvPercent ?? 85}% LTV margin call threshold. Repay part or all of your loan to avoid liquidation at {config?.liquidationLtvPercent ?? 92}% LTV.
            </p>
          </div>
        </div>
      )}

      {/* Portfolio Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl p-5 border border-[#e2e2e2]/70 shadow-xs">
          <div className="flex items-center justify-between text-[#666] text-xs font-medium mb-2">
            <span>Available Crypto Value</span>
            <Wallet className="w-4 h-4 text-[#ea580c]" />
          </div>
          <p className="text-xl font-bold text-[#1a1a1a]">{formatNgn(totalAvailableCryptoValue)}</p>
          <p className="text-[11px] text-[#888] mt-1">Eligible for collateral</p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-[#e2e2e2]/70 shadow-xs">
          <div className="flex items-center justify-between text-[#666] text-xs font-medium mb-2">
            <span>Locked Collateral</span>
            <Lock className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-xl font-bold text-[#1a1a1a]">{formatNgn(summary.totalLockedCollateralValueNgn)}</p>
          <p className="text-[11px] text-[#888] mt-1">Secured across {summary.activeCount + summary.pendingCount} loan(s)</p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-[#e2e2e2]/70 shadow-xs">
          <div className="flex items-center justify-between text-[#666] text-xs font-medium mb-2">
            <span>Outstanding Debt</span>
            <Landmark className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-xl font-bold text-[#1a1a1a]">{formatNgn(summary.totalOutstandingNgn)}</p>
          <p className="text-[11px] text-[#888] mt-1">{summary.activeCount} active / {summary.pendingCount} pending</p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-[#e2e2e2]/70 shadow-xs">
          <div className="flex items-center justify-between text-[#666] text-xs font-medium mb-2">
            <span>Interest Rate</span>
            {summary.marginCallCount > 0 ? (
              <ShieldAlert className="w-4 h-4 text-red-500" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
            )}
          </div>
          <p className="text-xl font-bold text-[#1a1a1a]">{config?.monthlyInterestRatePercent ?? 5}% / mo</p>
          <p className="text-[11px] text-[#888] mt-1">
            Naira wallet: {formatNgn(nairaBalance)}
          </p>
        </div>
      </div>

      {/* Main Grid: Borrow Calculator + Active Loans */}
      <div className="grid lg:grid-cols-5 gap-6">
        {/* Borrow Form */}
        <div className="lg:col-span-2 bg-white rounded-3xl p-6 border border-[#e2e2e2]/70 shadow-sm space-y-5 h-fit">
          <div>
            <h3 className="text-lg font-bold text-[#1a1a1a]">Borrow NGN</h3>
            <p className="text-xs text-[#666]">Your pledged crypto is locked immediately as collateral until repaid.</p>
          </div>

          {!config?.enabled && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700 font-medium">
              New crypto loan applications are temporarily paused by the administrator. Repayments remain open.
            </div>
          )}

          {/* Collateral Asset Selector */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-[#555]">Collateral Asset</Label>
            <div className="grid grid-cols-3 gap-2">
              {ASSET_META.map((asset) => {
                const Icon = asset.icon;
                const active = collateralSymbol === asset.id;
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => {
                      setCollateralSymbol(asset.id);
                      setCollateralAmount('');
                    }}
                    className={`flex flex-col items-center gap-1 p-3 rounded-xl border text-xs font-semibold transition-all ${
                      active
                        ? 'border-[#ea580c] bg-orange-50 text-[#ea580c]'
                        : 'border-[#e2e2e2] hover:border-[#ccc] text-[#555]'
                    }`}
                  >
                    <Icon className="w-6 h-6" />
                    <span>{asset.symbol}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between text-[11px] text-[#666] px-1">
              <span>Available: <strong>{formatCrypto(availableSelected, collateralSymbol)} {collateralSymbol.toUpperCase()}</strong></span>
              {(lockedCrypto[collateralSymbol] || 0) > 0 && (
                <span className="text-amber-700">Locked: {formatCrypto(lockedCrypto[collateralSymbol], collateralSymbol)}</span>
              )}
            </div>
          </div>

          {/* Collateral Amount */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-[#555]">Collateral Amount ({collateralSymbol.toUpperCase()})</Label>
              <div className="flex gap-1">
                {[0.25, 0.5, 0.75, 1].map((frac) => (
                  <button
                    key={frac}
                    type="button"
                    onClick={() => handleQuickFill(frac)}
                    className="px-2 py-0.5 text-[10px] font-bold rounded-md bg-[#f5f5f5] hover:bg-orange-100 hover:text-[#ea580c] text-[#555]"
                  >
                    {frac === 1 ? 'MAX' : `${frac * 100}%`}
                  </button>
                ))}
              </div>
            </div>
            <Input
              type="number"
              min="0"
              step="any"
              value={collateralAmount}
              onChange={(e) => setCollateralAmount(e.target.value)}
              placeholder={`0.00 ${collateralSymbol.toUpperCase()}`}
              className="h-11 rounded-xl"
            />
            {selectedPrice > 0 && (
              <p className="text-[11px] text-[#888]">
                Rate: 1 {collateralSymbol.toUpperCase()} ≈ {formatNgn(selectedPrice)}
              </p>
            )}
          </div>

          {/* LTV Slider */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-[#555]">Loan-to-Value (LTV)</Label>
              <span className={`text-xs font-bold ${targetLtv >= 70 ? 'text-amber-600' : 'text-emerald-600'}`}>
                {targetLtv}% (Max {config?.maxLtvPercent ?? 80}%)
              </span>
            </div>
            <Slider
              value={[targetLtv]}
              min={10}
              max={config?.maxLtvPercent ?? 80}
              step={5}
              onValueChange={(vals) => setTargetLtv(vals[0] ?? 50)}
            />
          </div>

          {/* Tenure Selector */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-[#555]">Repayment Tenure</Label>
            <div className="flex flex-wrap gap-2">
              {(config?.allowedTenuresDays || [7, 14, 30, 60, 90]).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setTenureDays(days)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                    tenureDays === days
                      ? 'bg-[#ea580c] text-white border-[#ea580c]'
                      : 'bg-white text-[#555] border-[#e2e2e2] hover:border-[#ea580c]'
                  }`}
                >
                  {days} Days
                </button>
              ))}
            </div>
          </div>

          {/* Summary Box */}
          <div className="bg-[#f9f9f9] border border-[#e2e2e2] rounded-2xl p-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-[#666]">Collateral Value</span>
              <span className="font-semibold text-[#1a1a1a]">{preview ? formatNgn(preview.collateralValueNgn) : '--'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#666]">You Receive (Principal)</span>
              <span className="font-bold text-[#ea580c] text-sm">{preview ? formatNgn(preview.principalNgn) : '--'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#666]">Interest ({config?.monthlyInterestRatePercent ?? 5}% / mo × {tenureDays}d)</span>
              <span className="font-semibold text-[#1a1a1a]">{preview ? formatNgn(preview.interestNgn) : '--'}</span>
            </div>
            <div className="border-t border-[#e2e2e2] pt-2 flex justify-between">
              <span className="font-semibold text-[#1a1a1a]">Total Repayment</span>
              <span className="font-bold text-[#1a1a1a]">{preview ? formatNgn(preview.totalRepayableNgn) : '--'}</span>
            </div>
            <div className="flex justify-between text-[11px] text-[#777]">
              <span>Margin Call / Liquidation</span>
              <span>{config?.marginCallLtvPercent ?? 85}% / {config?.liquidationLtvPercent ?? 92}% LTV</span>
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-[11px] text-[#555] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="mt-0.5 rounded border-[#ccc] accent-[#ea580c]"
            />
            <span>
              I understand my pledged crypto will be locked until repaid, and collateral may be liquidated if LTV reaches{' '}
              <strong>{config?.liquidationLtvPercent ?? 92}%</strong> or after the{' '}
              <strong>{config?.gracePeriodDays ?? 3}-day</strong> overdue grace period.
            </span>
          </label>

          <Button
            onClick={handleApplyLoan}
            disabled={!config?.enabled || submitting || !preview || !termsAccepted}
            className="w-full h-11 rounded-xl bg-gradient-primary text-white font-semibold"
          >
            {submitting
              ? 'Processing...'
              : config?.approvalMode === 'automatic'
                ? 'Lock Collateral & Borrow Now'
                : 'Lock Collateral & Request Loan'}
          </Button>
        </div>

        {/* My Loans List */}
        <div className="lg:col-span-3 bg-white rounded-3xl p-6 border border-[#e2e2e2]/70 shadow-sm space-y-4">
          <h3 className="text-lg font-bold text-[#1a1a1a]">My Loans</h3>

          {loans.length === 0 ? (
            <div className="text-center py-14 text-[#888] space-y-2">
              <Landmark className="w-10 h-10 mx-auto text-[#ccc]" />
              <p className="text-sm font-medium text-[#555]">No loans yet</p>
              <p className="text-xs">Use the calculator on the left to borrow NGN against your crypto balance.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {loans.map((loan) => {
                const repaidPct = loan.total_repayable_ngn > 0
                  ? Math.min(100, Math.round((loan.amount_repaid_ngn / loan.total_repayable_ngn) * 100))
                  : 0;
                const ltvColor = loan.healthStatus === 'liquidatable'
                  ? 'text-red-600'
                  : loan.healthStatus === 'margin_call'
                    ? 'text-amber-600'
                    : 'text-emerald-600';

                return (
                  <div key={loan.id} className="border border-[#e2e2e2] rounded-2xl p-4 space-y-3 hover:border-[#d0d0d0] transition-colors">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-[#1a1a1a]">{loan.reference}</span>
                          <Badge variant="outline" className={`capitalize text-[10px] ${statusBadgeStyle(loan.status)}`}>
                            {loan.status.replace('_', ' ')}
                          </Badge>
                        </div>
                        <p className="text-xs text-[#777] mt-0.5">
                          Locked: <strong className="text-[#1a1a1a]">{formatCrypto(loan.collateral_amount, loan.collateral_symbol)} {loan.collateral_symbol.toUpperCase()}</strong>
                          {' '}({formatNgn(loan.currentCollateralValueNgn)})
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-[#1a1a1a]">{formatNgn(loan.principal_ngn)}</p>
                        <p className="text-[11px] text-[#777]">
                          {loan.interest_rate_monthly}%/mo · {loan.tenure_days}d
                        </p>
                      </div>
                    </div>

                    {loan.status === 'active' && (
                      <div className="bg-[#f9f9f9] rounded-xl p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#666]">Remaining Balance</span>
                          <span className="font-bold text-[#1a1a1a]">{formatNgn(loan.remainingBalanceNgn)}</span>
                        </div>
                        <Progress value={repaidPct} className="h-2" />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className={`font-semibold flex items-center gap-1 ${ltvColor}`}>
                            {loan.healthStatus === 'healthy' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                            Live LTV: {loan.currentLtvPercent}%
                            {loan.healthFactor ? ` (HF ${loan.healthFactor})` : ''}
                            {loan.isOverdue ? ' · OVERDUE' : ''}
                          </span>
                          <span className="text-[#666] flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            Due: {loan.due_date ? new Date(loan.due_date).toLocaleDateString() : 'N/A'}
                          </span>
                        </div>
                      </div>
                    )}

                    {loan.review_note && ['rejected', 'cancelled', 'liquidated'].includes(loan.status) && (
                      <p className="text-[11px] text-[#666] bg-[#f9f9f9] rounded-lg px-3 py-2">
                        Note: {loan.review_note}
                      </p>
                    )}

                    <div className="flex justify-end gap-2">
                      {loan.status === 'pending_approval' && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={cancellingId === loan.id}
                          onClick={() => handleCancelLoan(loan)}
                          className="rounded-xl text-xs text-red-600 border-red-200 hover:bg-red-50"
                        >
                          {cancellingId === loan.id ? 'Cancelling...' : 'Cancel & Unlock Collateral'}
                        </Button>
                      )}
                      {loan.status === 'active' && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setTopUpLoan(loan);
                              setTopUpAmount('');
                            }}
                            className="rounded-xl text-xs"
                          >
                            + Top Up Collateral
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setRepayLoan(loan);
                              setRepayAmount(String(loan.remainingBalanceNgn));
                            }}
                            className="rounded-xl text-xs bg-gradient-primary text-white"
                          >
                            Repay Loan
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Repayment Modal */}
      <Dialog open={Boolean(repayLoan)} onOpenChange={(open) => !open && setRepayLoan(null)}>
        <DialogContent className="rounded-2xl">
          <DialogHeader>
            <DialogTitle>Repay Loan {repayLoan?.reference}</DialogTitle>
            <DialogDescription>
              Pay from your Naira wallet ({formatNgn(nairaBalance)} available). Full repayment unlocks your{' '}
              {repayLoan ? `${formatCrypto(repayLoan.collateral_amount, repayLoan.collateral_symbol)} ${repayLoan.collateral_symbol.toUpperCase()}` : ''} collateral immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="flex justify-between text-xs text-[#666]">
              <span>Remaining Balance</span>
              <span className="font-bold text-[#1a1a1a]">{formatNgn(repayLoan?.remainingBalanceNgn)}</span>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Repayment Amount (NGN)</Label>
              <Input
                type="number"
                min="1"
                step="0.01"
                value={repayAmount}
                onChange={(e) => setRepayAmount(e.target.value)}
                className="rounded-xl"
              />
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs rounded-lg"
                onClick={() => repayLoan && setRepayAmount(String(Math.round(repayLoan.remainingBalanceNgn * 0.5 * 100) / 100))}
              >
                50%
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs rounded-lg"
                onClick={() => repayLoan && setRepayAmount(String(repayLoan.remainingBalanceNgn))}
              >
                Full Balance
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRepayLoan(null)} className="rounded-xl">
              Cancel
            </Button>
            <Button onClick={handleConfirmRepay} className="rounded-xl bg-gradient-primary text-white">
              Continue to PIN
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Top-Up Collateral Modal */}
      <Dialog open={Boolean(topUpLoan)} onOpenChange={(open) => !open && setTopUpLoan(null)}>
        <DialogContent className="rounded-2xl">
          <DialogHeader>
            <DialogTitle>Top Up Collateral — {topUpLoan?.reference}</DialogTitle>
            <DialogDescription>
              Lock additional {topUpLoan?.collateral_symbol.toUpperCase()} to lower your live LTV and avoid margin calls or liquidation.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="flex justify-between text-xs text-[#666]">
              <span>Available {topUpLoan?.collateral_symbol.toUpperCase()}</span>
              <span className="font-bold text-[#1a1a1a]">
                {topUpLoan ? formatCrypto(availableCrypto[topUpLoan.collateral_symbol], topUpLoan.collateral_symbol) : 0}{' '}
                {topUpLoan?.collateral_symbol.toUpperCase()}
              </span>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Amount to Lock ({topUpLoan?.collateral_symbol.toUpperCase()})</Label>
              <Input
                type="number"
                min="0"
                step="any"
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(e.target.value)}
                className="rounded-xl"
                placeholder="0.00"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTopUpLoan(null)} className="rounded-xl">
              Cancel
            </Button>
            <Button onClick={handleConfirmTopUp} className="rounded-xl bg-gradient-primary text-white">
              Continue to PIN
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TransactionPinModal
        isOpen={pinModalOpen}
        onClose={closePinModal}
        title={pinModalTitle}
        description={pinModalDescription}
        onSuccess={handlePinSuccess}
      />
    </div>
  );
};
