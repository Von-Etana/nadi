import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { 
  CreditCard, 
  Building2, 
  Smartphone, 
  TrendingUp, 
  Eye, 
  EyeOff, 
  Check, 
  Copy,
  ShieldCheck,
  RefreshCw,
  AlertCircle,
  Search,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { cryptoApi, walletApi } from '@/services/api';
import { paymentService } from '@/services/payment';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { toast } from 'sonner';

interface WalletTabProps {
  balance: number;
  showBalance: boolean;
  setShowBalance: (show: boolean) => void;
  onVerifyBvn: () => void;
}

export const WalletTab = ({ 
  balance: initialBalance, 
  showBalance, 
  setShowBalance,
  onVerifyBvn
}: WalletTabProps) => {
  const { user, updateUser } = useAuth();
  const {
    pinModalOpen,
    pinModalTitle,
    pinModalDescription,
    requestPin,
    handlePinSuccess,
    closePinModal
  } = usePinConfirmation();
  
  // Wallet state
  const [balance, setBalance] = useState(initialBalance);
  const [ledgerBalance, setLedgerBalance] = useState(initialBalance);
  const [virtualAccount, setVirtualAccount] = useState<any>(null);
  const [virtualAccountLoading, setVirtualAccountLoading] = useState(true);
  const [virtualAccountError, setVirtualAccountError] = useState<string | null>(null);
  const [selectedCrypto, setSelectedCrypto] = useState<'btc' | 'eth' | 'usdt'>('btc');
  const [cryptoAddress, setCryptoAddress] = useState<string | null>(null);
  const [cryptoNetwork, setCryptoNetwork] = useState<string | null>(null);
  const [cryptoAddressMessage, setCryptoAddressMessage] = useState<string | null>(null);
  const [cryptoAddressLoading, setCryptoAddressLoading] = useState(false);
  const [cryptoAddressRetry, setCryptoAddressRetry] = useState(0);
  const [loading, setLoading] = useState(true);

  // Form states
  const [fundAmount, setFundAmount] = useState('');
  const [activeMethod, setActiveMethod] = useState<'card' | 'bank' | 'ussd' | 'crypto'>('card');
  const [fundingInProgress, setFundingInProgress] = useState(false);

  // Transfer State
  const [transferRecipient, setTransferRecipient] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferNarration, setTransferNarration] = useState('');
  const [transferLoading, setTransferLoading] = useState(false);
  const [transferSuccess, setTransferSuccess] = useState<string | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);

  // Withdrawal State
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [selectedBank, setSelectedBank] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [resolvingAccount, setResolvingAccount] = useState(false);
  const [withdrawLoading, setWithdrawLoading] = useState(false);
  const [withdrawSuccess, setWithdrawSuccess] = useState<string | null>(null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  
  // Bank List state
  const [banks, setBanks] = useState<any[]>([]);
  const [banksLoading, setBanksLoading] = useState(false);
  const [banksError, setBanksError] = useState<string | null>(null);
  const [bankSearch, setBankSearch] = useState('');
  const [bankDropdownOpen, setBankDropdownOpen] = useState(false);
  const bankPickerRef = useRef<HTMLDivElement>(null);

  const filteredBanks = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    if (!q) return banks.slice(0, 50);
    return banks
      .filter((bank) => String(bank.name || '').toLowerCase().includes(q))
      .slice(0, 50);
  }, [banks, bankSearch]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (bankPickerRef.current && !bankPickerRef.current.contains(event.target as Node)) {
        setBankDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const paymentMethods = [
    { id: 'card', label: 'Debit Card', icon: CreditCard },
    { id: 'bank', label: 'Bank Transfer', icon: Building2 },
    { id: 'ussd', label: 'USSD', icon: Smartphone },
    { id: 'crypto', label: 'Crypto', icon: TrendingUp },
  ];

  const [copiedVirtualAcc, setCopiedVirtualAcc] = useState(false);

  // Fetch balance, virtual accounts, and banks
  const fetchWalletDetails = async (syncPendingTransfers = false) => {
    try {
      setLoading(true);
      if (syncPendingTransfers) {
        const syncRes = await walletApi.syncDeposits().catch(() => null);
        const syncData = syncRes?.data;
        if (syncData && syncData.creditedCount > 0) {
          toast.success(syncData.message || `Credited ₦${Number(syncData.totalCredited || 0).toLocaleString()} from bank transfer!`);
        }
      }
      const res = await walletApi.getBalance();
      if (res.data && res.data.success) {
        setBalance(res.data.balance.naira.balance);
        setLedgerBalance(res.data.balance.naira.ledgerBalance);
      }
    } catch (err: any) {
      console.error('Failed to get balance details:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeMethod !== 'crypto') return;
    let cancelled = false;
    setCryptoAddress(null);
    setCryptoNetwork(null);
    setCryptoAddressMessage(null);
    setCryptoAddressLoading(true);
    cryptoApi.getWalletAddress(selectedCrypto).then((res) => {
      if (cancelled) return;
      const address = res.data?.success && typeof res.data.address === 'string' ? res.data.address : null;
      setCryptoAddress(address);
      setCryptoNetwork(res.data?.network || null);
      setCryptoAddressMessage(address ? null : res.error || res.data?.message || 'Deposit address is unavailable. Please try again.');
    }).catch(() => {
      if (!cancelled) setCryptoAddressMessage('Deposit address is unavailable. Please try again.');
    }).finally(() => {
      if (!cancelled) setCryptoAddressLoading(false);
    });
    return () => { cancelled = true; };
  }, [activeMethod, selectedCrypto, cryptoAddressRetry]);

  const hasBvnReady = Boolean(user?.bvnVerified || user?.hasBvn);

  const fetchVirtualAccount = useCallback(async () => {
    if (!hasBvnReady) {
      setVirtualAccount(null);
      setVirtualAccountLoading(false);
      return;
    }
    try {
      setVirtualAccountLoading(true);
      setVirtualAccountError(null);
      const res = await walletApi.getVirtualAccount();
      if (res.data && res.data.success && res.data.virtualAccount) {
        setVirtualAccount(res.data.virtualAccount);
        if (!user?.bvnVerified) {
          updateUser({ bvnVerified: true });
        }
      } else {
        setVirtualAccount(null);
        setVirtualAccountError(res.error || res.data?.message || 'Unable to generate your dedicated bank account right now.');
      }
    } catch (err: any) {
      console.error('Failed to get virtual account:', err);
      setVirtualAccountError(err?.message || 'Unable to generate your dedicated bank account right now.');
    } finally {
      setVirtualAccountLoading(false);
    }
  }, [hasBvnReady, user?.bvnVerified, updateUser]);

  const loadBanks = async () => {
    setBanksLoading(true);
    setBanksError(null);
    try {
      const res = await walletApi.getBanks();
      if (res.data?.success && Array.isArray(res.data.banks) && res.data.banks.length > 0) {
        setBanks(res.data.banks);
      } else {
        setBanks([]);
        setBanksError(res.error || 'Bank list is temporarily unavailable.');
      }
    } catch {
      setBanks([]);
      setBanksError('Bank list is temporarily unavailable.');
    } finally {
      setBanksLoading(false);
    }
  };

  useEffect(() => {
    fetchWalletDetails(true);
    void fetchVirtualAccount();
    loadBanks();
  }, [user, fetchVirtualAccount]);

  // Resolve account number
  useEffect(() => {
    if (accountNumber.length === 10 && selectedBank) {
      const resolveAccount = async () => {
        try {
          setResolvingAccount(true);
          setAccountName('');
          const res = await walletApi.verifyAccount({
            bankCode: selectedBank,
            accountNumber: accountNumber
          });
          if (res.data && res.data.success) {
            setAccountName(res.data.account.name);
          } else {
            setAccountName('Account Name could not be resolved');
          }
        } catch (err) {
          console.error(err);
          setAccountName('Error resolving account number');
        } finally {
          setResolvingAccount(false);
        }
      };
      resolveAccount();
    }
  }, [accountNumber, selectedBank]);

  // Verify return from hosted Card / USSD checkout (?tx_ref=...&transaction_id=...&status=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const txRef = params.get('tx_ref');
    const transactionId = params.get('transaction_id') || undefined;
    const status = (params.get('status') || '').toLowerCase();
    if (!txRef) return;

    const cleanUrl = () => {
      const next = new URLSearchParams(window.location.search);
      next.delete('tx_ref');
      next.delete('transaction_id');
      next.delete('status');
      const qs = next.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    };

    if (status === 'cancelled' || status === 'canceled') {
      toast.info('Payment was cancelled.');
      cleanUrl();
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await walletApi.verifyFunding({ txRef, transactionId });
        if (cancelled) return;
        if (res.data?.success) {
          toast.success(res.data.message || 'Wallet funded successfully!');
          await fetchWalletDetails();
        } else {
          toast.error(res.error || res.data?.message || 'Payment verification pending. Please refresh shortly.');
        }
      } catch {
        if (!cancelled) toast.error('Could not verify payment right now. Please refresh your balance.');
      } finally {
        cleanUrl();
      }
    })();

    return () => { cancelled = true; };
  }, []);

  // Handle funding via hosted checkout (primary) or inline modal (fallback)
  const handleFundWallet = async () => {
    const parsedAmount = parseFloat(fundAmount);
    if (!fundAmount || isNaN(parsedAmount) || parsedAmount < 100) {
      toast.error('Please enter a valid amount (minimum ₦100)');
      return;
    }

    try {
      setFundingInProgress(true);

      // 1. Initialize fund transaction on the backend
      const fundResponse: any = await walletApi.fundWallet({
        amount: parsedAmount,
        method: activeMethod === 'ussd' ? 'ussd' : 'card',
        provider: 'flutterwave'
      });
      const payload = fundResponse?.data;

      if (!payload || !payload.success || !payload.transaction?.reference) {
        throw new Error(fundResponse?.error || payload?.message || 'Failed to initialize funding');
      }

      const txRef = payload.transaction.reference;
      const paymentLink = payload.payment?.paymentLink;

      // 2. Prefer secure hosted checkout URL (immune to CSP/public-key mismatches)
      if (paymentLink && typeof paymentLink === 'string') {
        window.location.assign(paymentLink);
        return;
      }

      // 3. Fallback to inline checkout modal
      await paymentService.flutterwave.pay({
        txRef,
        amount: parsedAmount,
        email: user?.email || '',
        name: `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || user?.email || 'Kerma User',
        phone: user?.phone,
        publicKey: payload.payment?.publicKey || undefined,
        paymentOptions: activeMethod === 'ussd' ? 'ussd' : 'card',
        onSuccess: async (resp) => {
          setFundAmount('');
          await walletApi.verifyFunding({
            txRef,
            transactionId: resp?.transaction_id ? String(resp.transaction_id) : undefined
          }).catch(() => undefined);
          await fetchWalletDetails();
          toast.success(`Successfully funded wallet with ₦${parsedAmount.toLocaleString()}`);
        },
        onClose: () => {
          fetchWalletDetails();
        }
      });

    } catch (err: any) {
      console.error('Wallet funding error:', err);
      toast.error(err.message || 'Payment initialization failed. Please try again.');
    } finally {
      setFundingInProgress(false);
    }
  };

  // Handle Transfer
  const executeTransfer = async (pin: string) => {
    try {
      setTransferLoading(true);
      setTransferError(null);
      setTransferSuccess(null);

      const fullData = {
        recipient: transferRecipient,
        amount: parseFloat(transferAmount),
        narration: transferNarration || undefined,
        transactionPin: pin
      };

      const response = await walletApi.transfer(fullData);

      if (response.data && response.data.success) {
        setTransferSuccess(`Successfully transferred ₦${parseFloat(transferAmount).toLocaleString()} to recipient.`);
        setTransferRecipient('');
        setTransferAmount('');
        setTransferNarration('');
        fetchWalletDetails();
      } else {
        setTransferError(response.error || 'Transfer failed');
      }
    } catch (err: any) {
      console.error(err);
      setTransferError(err.message || 'Transfer failed');
    } finally {
      setTransferLoading(false);
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferRecipient || !transferAmount) {
      setTransferError('Please fill all required fields');
      return;
    }
    await requestPin(executeTransfer, {
      title: 'Authorize Transfer',
      description: `Enter your 4-digit PIN to send ₦${parseFloat(transferAmount).toLocaleString()}`
    });
  };

  // Handle Withdrawal
  const executeWithdraw = async (pin: string) => {
    try {
      setWithdrawLoading(true);
      setWithdrawError(null);
      setWithdrawSuccess(null);

      const response = await walletApi.withdraw({
        amount: parseFloat(withdrawAmount),
        bankCode: selectedBank,
        accountNumber,
        accountName,
        transactionPin: pin
      });

      if (response.data && response.data.success) {
        setWithdrawSuccess(`Withdrawal of ₦${parseFloat(withdrawAmount).toLocaleString()} initiated successfully.`);
        setWithdrawAmount('');
        setAccountNumber('');
        setAccountName('');
        setSelectedBank('');
        setBankSearch('');
        fetchWalletDetails();
      } else {
        setWithdrawError(response.error || 'Withdrawal failed');
      }
    } catch (err: any) {
      console.error(err);
      setWithdrawError(err.message || 'Withdrawal failed');
    } finally {
      setWithdrawLoading(false);
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawAmount || !selectedBank || !accountNumber || !accountName) {
      setWithdrawError('Please fill all required fields');
      return;
    }
    await requestPin(executeWithdraw, {
      title: 'Authorize Bank Withdrawal',
      description: `Enter your 4-digit PIN to withdraw ₦${parseFloat(withdrawAmount).toLocaleString()}`
    });
  };

  return (
    <div className="space-y-5 sm:space-y-6 animate-in fade-in duration-300 max-w-full overflow-x-hidden">
      <div className="flex justify-between items-center">
        <h1 className="text-xl sm:text-2xl font-bold text-[#1a1a1a]">My Wallet</h1>
        <button 
          onClick={() => fetchWalletDetails(true)}
          disabled={loading}
          className="p-2 rounded-xl hover:bg-[#e2e2e2]/60 text-[#666] transition-colors"
          title="Refresh Balance"
        >
          <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Balance Card */}
      <div className="bg-gradient-primary rounded-2xl sm:rounded-3xl p-5 sm:p-8 text-white relative overflow-hidden shadow-md">
        <div className="absolute top-0 right-0 w-48 sm:w-60 h-48 sm:h-60 bg-white/10 rounded-full -translate-y-1/2 translate-x-1/2 pointer-events-none" />
        <div className="relative z-10 min-w-0">
          <p className="text-white/80 text-xs sm:text-sm mb-1.5 sm:mb-2">Available Balance</p>
          <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap">
            <h2 className="text-2xl sm:text-4xl font-bold break-all leading-tight">
              {loading ? (
                <span className="inline-block w-36 sm:w-44 h-8 sm:h-10 bg-white/20 animate-pulse rounded" />
              ) : (
                showBalance ? paymentService.formatAmount(balance) : '₦*****'
              )}
            </h2>
            <button 
              onClick={() => setShowBalance(!showBalance)}
              className="p-2 rounded-lg bg-white/20 hover:bg-white/30 transition-colors shrink-0"
              aria-label={showBalance ? 'Hide balance' : 'Show balance'}
            >
              {showBalance ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
            </button>
          </div>
          {ledgerBalance !== balance && (
            <p className="text-white/70 text-xs mt-1">
              Ledger Balance: {paymentService.formatAmount(ledgerBalance)}
            </p>
          )}
          
          {virtualAccount && (
            <div className="mt-4 pt-4 border-t border-white/20 text-xs text-white/80 flex flex-wrap justify-between items-center gap-3">
              <div className="min-w-0 space-y-0.5">
                <p className="truncate">Deposit Bank: <span className="font-semibold text-white">{virtualAccount.bankName}</span></p>
                <p>Account Number: <span className="font-bold text-white tracking-wider">{virtualAccount.accountNumber}</span></p>
                <p className="truncate">Name: <span className="font-medium text-white">{virtualAccount.accountName}</span></p>
              </div>
              <button 
                onClick={() => {
                  navigator.clipboard.writeText(virtualAccount.accountNumber);
                  toast.success('Account number copied!');
                }}
                className="px-3 py-1.5 bg-white/15 hover:bg-white/25 rounded-lg text-[10px] uppercase font-bold tracking-wider transition-colors shrink-0"
              >
                Copy
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6">
        {/* Left Column: Fund Wallet */}
        <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#e2e2e2]/60 shadow-sm space-y-5 sm:space-y-6 min-w-0">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-[#1a1a1a]">Fund Wallet</h3>
            <p className="text-xs text-[#999]">Top up your Naira wallet instantly</p>
          </div>
          
          {/* Payment Methods */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            {paymentMethods.map((method) => (
              <button
                key={method.id}
                onClick={() => setActiveMethod(method.id as any)}
                className={`flex items-center justify-center sm:justify-start gap-2 px-3 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                  activeMethod === method.id
                    ? 'bg-gradient-primary text-white shadow-sm'
                    : 'bg-[#f5f5f5] text-[#666] hover:bg-[#e2e2e2]'
                }`}
              >
                <method.icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{method.label}</span>
              </button>
            ))}
          </div>

          {/* Amount Input (Only relevant for processing cards/USSD, and displaying UI) */}
          {activeMethod !== 'bank' && activeMethod !== 'crypto' && (
            <div className="space-y-2">
              <label className="text-sm font-semibold text-[#1a1a1a]">Amount</label>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[#999] text-lg font-medium">₦</span>
                <Input
                  type="number"
                  placeholder="Enter amount (min ₦100)"
                  value={fundAmount}
                  onChange={(e) => setFundAmount(e.target.value)}
                  className="pl-10 h-14 rounded-xl border-[#e2e2e2] text-lg font-medium"
                />
              </div>
            </div>
          )}

          {/* Method Specific Display */}
          {activeMethod === 'card' && (
            <div className="space-y-4">
              <div className="bg-orange-50/60 border border-[#ea580c]/10 rounded-xl p-4 flex gap-3 text-xs text-[#c2410c]">
                <ShieldCheck className="w-5 h-5 text-[#ea580c] flex-shrink-0" />
                <p>Card transactions are fully secured. We do not store your card details. Payments are processed via our encrypted checkout gateway.</p>
              </div>

              <Button 
                onClick={handleFundWallet}
                disabled={fundingInProgress}
                className="w-full h-14 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {fundingInProgress ? 'Initializing Payment...' : 'Proceed to Card Checkout'}
              </Button>
            </div>
          )}

          {activeMethod === 'bank' && (
            <div className="bg-[#fcfcfc] border border-[#e2e2e2] rounded-2xl p-6 text-center space-y-4">
              <Building2 className="w-12 h-12 text-[#ea580c] mx-auto" />
              <div>
                <p className="text-[#1a1a1a] font-bold text-base">Dedicated NGN Bank Account</p>
                <p className="text-xs text-[#666] max-w-xs mx-auto mt-1">Transfer funds from any Nigerian bank app to this account. Your Kerma wallet will be credited instantly.</p>
              </div>
              {virtualAccount ? (
                <div className="bg-white border border-[#e2e2e2] rounded-2xl p-5 space-y-3 text-left shadow-sm">
                  <div className="flex justify-between items-center pb-2 border-b border-[#f0f0f0]">
                    <span className="text-xs font-medium text-[#666]">Bank Name</span>
                    <span className="font-bold text-sm text-[#1a1a1a] bg-orange-50 text-[#ea580c] px-2.5 py-0.5 rounded-full">{virtualAccount.bankName}</span>
                  </div>
                  <div className="flex justify-between items-center py-1">
                    <span className="text-xs font-medium text-[#666]">Account Number</span>
                    <span className="font-black text-lg text-[#ea580c] tracking-widest font-mono">{virtualAccount.accountNumber}</span>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-[#f0f0f0]">
                    <span className="text-xs font-medium text-[#666]">Account Name</span>
                    <span className="font-bold text-xs text-[#1a1a1a] truncate max-w-[200px]">{virtualAccount.accountName}</span>
                  </div>
                  <button 
                    onClick={() => {
                      navigator.clipboard.writeText(virtualAccount.accountNumber);
                      setCopiedVirtualAcc(true);
                      setTimeout(() => setCopiedVirtualAcc(false), 2500);
                    }}
                    className="w-full mt-3 py-3 bg-gradient-primary text-white rounded-xl text-xs font-bold hover:opacity-95 active:scale-[0.98] transition-all flex items-center justify-center gap-2 shadow-sm"
                  >
                    {copiedVirtualAcc ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    {copiedVirtualAcc ? 'Account Number Copied!' : 'Copy Account Number'}
                  </button>
                </div>
              ) : !hasBvnReady ? (
                <div className="flex flex-col items-center gap-3 py-4 text-center">
                  <ShieldCheck className="w-7 h-7 text-amber-600" />
                  <p className="text-sm font-semibold">Verify your BVN first</p>
                  <p className="text-xs text-[#666] max-w-xs">BVN verification is required to generate your dedicated bank account for transfers.</p>
                  <Button type="button" onClick={onVerifyBvn}>Verify BVN in Settings</Button>
                </div>
              ) : virtualAccountLoading ? (
                <div className="flex flex-col items-center gap-2 py-4">
                  <RefreshCw className="w-6 h-6 text-[#ea580c] animate-spin" />
                  <p className="text-xs text-[#666]">Generating your dedicated bank account...</p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 py-4">
                  <AlertCircle className="w-7 h-7 text-amber-500" />
                  <p className="text-xs text-[#666] max-w-xs">
                    {virtualAccountError || 'Dedicated bank account could not be generated yet.'}
                  </p>
                  <button
                    type="button"
                    onClick={fetchVirtualAccount}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#ea580c] hover:bg-[#c2410c] text-white text-xs font-bold rounded-xl transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Generate Account Number
                  </button>
                </div>
              )}
            </div>
          )}

          {activeMethod === 'ussd' && (
            <div className="space-y-4">
              <div className="bg-[#f5f5f5] rounded-2xl p-5 text-center space-y-3">
                <Smartphone className="w-10 h-10 text-[#ea580c] mx-auto" />
                <div>
                  <p className="text-[#1a1a1a] font-bold text-sm">Instant Bank USSD Funding</p>
                  <p className="text-xs text-[#666] max-w-xs mx-auto mt-1">
                    Enter an amount above, click the button below, select your Nigerian bank (GTBank, Access, Zenith, FirstBank, UBA, Fidelity, Stanbic, Sterling), and dial the generated USSD code.
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                  {[1000, 5000, 10000, 25000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setFundAmount(String(amt))}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                        fundAmount === String(amt)
                          ? 'bg-[#ea580c] text-white'
                          : 'bg-white border border-[#e2e2e2] text-[#555] hover:border-[#ea580c]'
                      }`}
                    >
                      ₦{amt.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>

              <Button 
                onClick={handleFundWallet}
                disabled={fundingInProgress}
                className="w-full h-14 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {fundingInProgress ? 'Generating USSD Code...' : 'Generate USSD Payment Code'}
              </Button>
            </div>
          )}

          {activeMethod === 'crypto' && (
            <div className="bg-[#1a1a1a] rounded-2xl p-6 text-center text-white space-y-4">
              <TrendingUp className="w-12 h-12 text-[#ea580c] mx-auto" />
              <div>
                <p className="font-bold">Fund with Cryptocurrency</p>
                <p className="text-xs text-white/60 max-w-xs mx-auto">Use the address and network shown for the selected asset.</p>
              </div>
              <div className="flex gap-2" role="group" aria-label="Deposit asset">
                {(['btc', 'eth', 'usdt'] as const).map((coin) => (
                  <button key={coin} type="button" onClick={() => setSelectedCrypto(coin)} aria-pressed={selectedCrypto === coin}
                    className={`flex-1 py-2 text-sm font-semibold rounded border ${selectedCrypto === coin ? 'border-[#ea580c] bg-[#ea580c] text-white' : 'border-white/20 text-white/70 hover:bg-white/10'}`}>
                    {coin.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="bg-white/5 border border-white/10 rounded p-4 text-left space-y-3">
                {cryptoAddressLoading ? <p className="text-sm text-white/70">Loading deposit address...</p> : cryptoAddress ? (
                  <>
                    <p className="text-sm"><span className="text-white/60">Network: </span><strong>{cryptoNetwork && cryptoNetwork.toLowerCase() !== selectedCrypto ? cryptoNetwork : selectedCrypto === 'btc' ? 'Bitcoin Mainnet' : selectedCrypto === 'eth' ? 'Ethereum (ERC20)' : 'Tron (TRC20)'}</strong></p>
                    <p className="text-sm font-mono break-all select-all">{cryptoAddress}</p>
                    <Button type="button" onClick={async () => {
                      try { await navigator.clipboard.writeText(cryptoAddress); toast.success('Address copied'); }
                      catch { toast.error('Could not copy address'); }
                    }} className="bg-[#ea580c] hover:bg-[#c2410c] text-white"><Copy className="w-4 h-4 mr-2" />Copy address</Button>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm text-white/70">{cryptoAddressMessage || 'Address not ready yet.'}</p>
                    <Button type="button" variant="outline" onClick={() => setCryptoAddressRetry((value) => value + 1)}><RefreshCw className="w-4 h-4 mr-2" />Retry</Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Send & Withdraw */}
        <div className="space-y-5 sm:space-y-6 min-w-0">
          {/* Transfer to Kerma Account Section */}
          <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#1a1a1a]">Transfer to Kerma Account</h3>
              <p className="text-xs text-[#999]">Transfer to another Kerma account instantly</p>
            </div>

            {transferSuccess && (
              <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3.5 rounded-xl flex gap-2">
                <Check className="w-4 h-4 text-green-600 flex-shrink-0" />
                <p>{transferSuccess}</p>
              </div>
            )}

            {transferError && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3.5 rounded-xl flex gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <p>{transferError}</p>
              </div>
            )}

            <form onSubmit={handleTransfer} className="space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Recipient Email, Phone, or Account Number</label>
                <Input
                  type="text"
                  placeholder="e.g., recipient@kerma.cash or phone number"
                  value={transferRecipient}
                  onChange={(e) => setTransferRecipient(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#999] text-sm">₦</span>
                  <Input
                    type="number"
                    placeholder="Enter amount"
                    value={transferAmount}
                    onChange={(e) => setTransferAmount(e.target.value)}
                    className="pl-8 h-12 rounded-xl border-[#e2e2e2]"
                    required
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Narration (Optional)</label>
                <Input
                  type="text"
                  placeholder="What is this transfer for?"
                  value={transferNarration}
                  onChange={(e) => setTransferNarration(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                />
              </div>

              <Button 
                type="submit"
                disabled={transferLoading}
                className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {transferLoading ? 'Processing Transfer...' : 'Send Money'}
              </Button>
            </form>
          </div>

          {/* Withdraw to Bank Section */}
          <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#1a1a1a]">Withdraw to Bank</h3>
              <p className="text-xs text-[#999]">Withdraw funds directly to your local bank account</p>
            </div>

            {withdrawSuccess && (
              <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3.5 rounded-xl flex gap-2">
                <Check className="w-4 h-4 text-green-600 flex-shrink-0" />
                <p>{withdrawSuccess}</p>
              </div>
            )}

            {withdrawError && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3.5 rounded-xl flex gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <p>{withdrawError}</p>
              </div>
            )}

            <form onSubmit={handleWithdraw} className="space-y-4">
              <div className="space-y-1" ref={bankPickerRef}>
                <label className="text-xs font-semibold text-[#1a1a1a]">Select Bank</label>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#999] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    type="text"
                    placeholder={banksLoading ? 'Loading banks...' : 'Search bank name (e.g., GTBank, Access, OPay)'}
                    value={bankSearch}
                    onFocus={() => setBankDropdownOpen(true)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBankSearch(val);
                      setBankDropdownOpen(true);
                      if (selectedBank) {
                        setSelectedBank('');
                        setAccountName('');
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setBankDropdownOpen(false);
                    }}
                    disabled={banksLoading || banks.length === 0}
                    className="pl-10 pr-9 h-12 rounded-xl border-[#e2e2e2]"
                    autoComplete="off"
                    required
                  />
                  {bankSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setBankSearch('');
                        setSelectedBank('');
                        setAccountName('');
                        setBankDropdownOpen(true);
                      }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#999] hover:text-[#1a1a1a]"
                      aria-label="Clear bank search"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}

                  {bankDropdownOpen && !banksLoading && banks.length > 0 && (
                    <div className="absolute z-30 mt-1.5 w-full max-h-56 overflow-y-auto rounded-xl border border-[#e2e2e2] bg-white shadow-lg">
                      {filteredBanks.length > 0 ? (
                        filteredBanks.map((bank) => {
                          const isSelected = bank.code === selectedBank;
                          return (
                            <button
                              key={bank.code}
                              type="button"
                              onClick={() => {
                                setSelectedBank(bank.code);
                                setBankSearch(bank.name);
                                setBankDropdownOpen(false);
                              }}
                              className={`w-full text-left px-3.5 py-2.5 text-sm flex items-center justify-between transition-colors ${
                                isSelected
                                  ? 'bg-[#fff7ed] text-[#ea580c] font-semibold'
                                  : 'text-[#1a1a1a] hover:bg-[#f7f7f7]'
                              }`}
                            >
                              <span className="truncate">{bank.name}</span>
                              {isSelected && <Check className="w-4 h-4 text-[#ea580c] flex-shrink-0" />}
                            </button>
                          );
                        })
                      ) : (
                        <div className="px-3.5 py-3 text-xs text-[#999]">
                          No banks matching "{bankSearch}"
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {banksError && (
                  <div className="flex items-center gap-2 text-xs text-red-700 pt-1">
                    <span>{banksError}</span>
                    <button type="button" className="underline" onClick={loadBanks}>Retry</button>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Account Number</label>
                <Input
                  type="text"
                  maxLength={10}
                  placeholder="Enter 10-digit account number"
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value.replace(/[^0-9]/g, ''))}
                  className="h-12 rounded-xl border-[#e2e2e2]"
                  required
                />
              </div>

              {/* Resolved Name Preview */}
              {(resolvingAccount || accountName) && (
                <div className="bg-[#fcfcfc] border border-[#e2e2e2] rounded-xl p-3 flex justify-between items-center">
                  <span className="text-[10px] text-[#666] font-semibold">Account Owner</span>
                  <span className="text-xs font-bold text-[#1a1a1a]">
                    {resolvingAccount ? 'Resolving name...' : accountName}
                  </span>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#1a1a1a]">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#999] text-sm">₦</span>
                  <Input
                    type="number"
                    placeholder="Min ₦500"
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    className="pl-8 h-12 rounded-xl border-[#e2e2e2]"
                    required
                  />
                </div>
              </div>

              <Button 
                type="submit"
                disabled={withdrawLoading || resolvingAccount || !accountName || accountName.includes('Error') || accountName.includes('could not be resolved')}
                className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {withdrawLoading ? 'Processing Withdrawal...' : 'Withdraw Funds'}
              </Button>
            </form>
          </div>
        </div>
      </div>

      <TransactionPinModal
        isOpen={pinModalOpen}
        onClose={closePinModal}
        onSuccess={handlePinSuccess}
        title={pinModalTitle}
        description={pinModalDescription}
      />
    </div>
  );
};
