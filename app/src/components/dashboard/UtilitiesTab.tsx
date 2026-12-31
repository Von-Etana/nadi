import { useState, useEffect, useMemo } from 'react';
import {
  Zap,
  Droplets,
  Tv,
  Wifi,
  Phone,
  Smartphone,
  Check,
  AlertCircle,
  User,
  Hash,
  Loader2,
  Copy,
  RefreshCw,
  ShieldCheck,
  Search,
  Wallet,
  Coins
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { utilitiesApi, cryptoApi } from '@/services/api';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { toast } from 'sonner';

type CategoryId = 'electricity' | 'water' | 'cable' | 'internet' | 'airtime' | 'data';

interface ProviderItem {
  id: string;
  name: string;
  code: string;
  logoUrl?: string | null;
  type?: string | null;
  serviceType?: string | null;
  denominationType?: string;
  fixedAmount?: number | null;
  minAmount?: number;
  maxAmount?: number;
  fee?: number;
  suggestedAmounts?: number[];
  currency?: string;
  isData?: boolean;
}

interface CategoryConfig {
  id: CategoryId;
  title: string;
  subtitle: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  providerLabel: string;
  providerPlaceholder: string;
  referenceLabel: string;
  referencePlaceholder: string;
  validateLabel: string;
  ctaLabel: string;
  quickAmounts: number[];
  helperTip: string;
}

const CATEGORY_CONFIG: Record<CategoryId, CategoryConfig> = {
  electricity: {
    id: 'electricity',
    title: 'Electricity Bill Payment',
    subtitle: 'Buy prepaid meter tokens or settle postpaid electricity bills instantly',
    accentBg: 'bg-amber-50',
    accentText: 'text-amber-700',
    accentBorder: 'border-amber-200',
    providerLabel: 'Distribution Company (DISCO)',
    providerPlaceholder: 'Select electricity DISCO',
    referenceLabel: 'Meter Number',
    referencePlaceholder: 'e.g., 45012345678',
    validateLabel: 'Verify Meter',
    ctaLabel: 'Pay Electricity Bill',
    quickAmounts: [2000, 5000, 10000, 20000],
    helperTip: 'Prepaid meter tokens are generated immediately after payment confirmation.'
  },
  cable: {
    id: 'cable',
    title: 'Cable TV Subscription',
    subtitle: 'Renew DSTV, GOtv, Startimes, and satellite TV decoders instantly',
    accentBg: 'bg-purple-50',
    accentText: 'text-purple-700',
    accentBorder: 'border-purple-200',
    providerLabel: 'TV Provider',
    providerPlaceholder: 'Select cable TV provider',
    referenceLabel: 'Smartcard / IUC Number',
    referencePlaceholder: 'e.g., 7012345678',
    validateLabel: 'Verify Decoder',
    ctaLabel: 'Pay TV Subscription',
    quickAmounts: [3300, 5400, 10500, 18600, 29500],
    helperTip: 'Keep your decoder switched on for instant bouquet activation after payment.'
  },
  water: {
    id: 'water',
    title: 'Water Utility Bill',
    subtitle: 'Settle municipal and state water board bills directly from your wallet',
    accentBg: 'bg-sky-50',
    accentText: 'text-sky-700',
    accentBorder: 'border-sky-200',
    providerLabel: 'Water Utility Board',
    providerPlaceholder: 'Select water utility provider',
    referenceLabel: 'Water Account / Customer Number',
    referencePlaceholder: 'Enter water account number',
    validateLabel: 'Verify Account',
    ctaLabel: 'Pay Water Bill',
    quickAmounts: [1500, 3000, 5000, 10000],
    helperTip: 'Verify your water board account reference to confirm customer address before paying.'
  },
  internet: {
    id: 'internet',
    title: 'Internet & Broadband',
    subtitle: 'Top up fiber, 4G/5G router, and ISP broadband accounts instantly',
    accentBg: 'bg-indigo-50',
    accentText: 'text-indigo-700',
    accentBorder: 'border-indigo-200',
    providerLabel: 'Internet Service Provider (ISP)',
    providerPlaceholder: 'Select ISP provider',
    referenceLabel: 'Subscriber / Router Account ID',
    referencePlaceholder: 'Enter ISP account ID',
    validateLabel: 'Verify Subscriber',
    ctaLabel: 'Pay Internet Bill',
    quickAmounts: [5000, 10000, 15000, 25000],
    helperTip: 'Enter your ISP customer ID or router account number to verify before top-up.'
  },
  airtime: {
    id: 'airtime',
    title: 'Instant Airtime Top-Up',
    subtitle: 'Recharge MTN, Airtel, Glo, and 9mobile lines in seconds',
    accentBg: 'bg-emerald-50',
    accentText: 'text-emerald-700',
    accentBorder: 'border-emerald-200',
    providerLabel: 'Mobile Network Operator',
    providerPlaceholder: 'Select network operator',
    referenceLabel: 'Phone Number',
    referencePlaceholder: 'e.g., 08012345678 or +2348012345678',
    validateLabel: '',
    ctaLabel: 'Buy Airtime',
    quickAmounts: [100, 200, 500, 1000, 2000, 5000],
    helperTip: 'Airtime is delivered directly to the recipient phone number within seconds.'
  },
  data: {
    id: 'data',
    title: 'Mobile Data Bundles',
    subtitle: 'Choose a network and data bundle plan for instant delivery',
    accentBg: 'bg-orange-50',
    accentText: 'text-orange-700',
    accentBorder: 'border-orange-200',
    providerLabel: 'Data Network Operator',
    providerPlaceholder: 'Select data network',
    referenceLabel: 'Recipient Phone Number',
    referencePlaceholder: 'e.g., 08012345678 or +2348012345678',
    validateLabel: '',
    ctaLabel: 'Purchase Data Bundle',
    quickAmounts: [],
    helperTip: 'Select an operator to browse available data plans and live pricing.'
  }
};

const getTelecomBadge = (name: string): { label: string; bg: string; text: string } | null => {
  const upper = String(name || '').toUpperCase();
  if (upper.includes('MTN')) return { label: 'MTN', bg: 'bg-[#FFCC00]', text: 'text-[#1a1a1a]' };
  if (upper.includes('AIRTEL')) return { label: 'airtel', bg: 'bg-[#E40000]', text: 'text-white' };
  if (upper.includes('GLO')) return { label: 'glo', bg: 'bg-[#00A859]', text: 'text-white' };
  if (upper.includes('9MOBILE') || upper.includes('ETISALAT')) return { label: '9mob', bg: 'bg-[#006837]', text: 'text-[#C6E637]' };
  if (upper.includes('SMILE')) return { label: 'Smile', bg: 'bg-[#7AC143]', text: 'text-white' };
  if (upper.includes('SPECTRANET')) return { label: 'Spec', bg: 'bg-[#0057A8]', text: 'text-white' };
  return null;
};

export const UtilitiesTab = () => {
  const {
    pinModalOpen,
    pinModalTitle,
    pinModalDescription,
    requestPin,
    handlePinSuccess,
    closePinModal
  } = usePinConfirmation();

  const [categories, setCategories] = useState<any[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<CategoryId>('airtime');

  // Providers & Plans
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<string>('');
  const [meterType, setMeterType] = useState<'PREPAID' | 'POSTPAID'>('PREPAID');

  const [dataPlans, setDataPlans] = useState<any[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [planSearch, setPlanSearch] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<string>('');

  // Form Inputs
  const [referenceNumber, setReferenceNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');

  // Validation state
  const [isValidating, setIsValidating] = useState(false);
  const [validatedCustomer, setValidatedCustomer] = useState<any>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Payment states
  const [paymentMethod, setPaymentMethod] = useState<'wallet' | 'crypto'>('wallet');
  const [cryptoCoin, setCryptoCoin] = useState<string>('usdt');
  const [cryptoAssets, setCryptoAssets] = useState<Array<{ symbol: string; name: string; balance: number }>>([
    { symbol: 'usdt', name: 'Tether', balance: 0 },
    { symbol: 'usdc', name: 'USD Coin', balance: 0 },
    { symbol: 'btc', name: 'Bitcoin', balance: 0 },
    { symbol: 'eth', name: 'Ethereum', balance: 0 },
    { symbol: 'sol', name: 'Solana', balance: 0 },
    { symbol: 'bnb', name: 'BNB', balance: 0 }
  ]);
  const [cryptoRates, setCryptoRates] = useState<Record<string, number>>({});
  const [isPaying, setIsPaying] = useState(false);
  const [paySuccess, setPaySuccess] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [tokenGenerated, setTokenGenerated] = useState<string | null>(null);

  const activeConfig = CATEGORY_CONFIG[selectedCategory];

  const loadCryptoFundingData = async () => {
    try {
      const [assetsRes, pricesRes] = await Promise.all([
        cryptoApi.getAssets(),
        cryptoApi.getPrices()
      ]);
      if (assetsRes.data?.assets && Array.isArray(assetsRes.data.assets)) {
        setCryptoAssets(
          assetsRes.data.assets.map((a: any) => ({
            symbol: String(a.symbol || '').toLowerCase(),
            name: String(a.name || a.symbol || '').trim(),
            balance: Number(a.balance || 0)
          }))
        );
      }
      if (pricesRes.data?.prices && typeof pricesRes.data.prices === 'object') {
        const mapped: Record<string, number> = {};
        for (const [sym, info] of Object.entries(pricesRes.data.prices as Record<string, any>)) {
          const ngn = Number(info?.ngn || 0);
          if (Number.isFinite(ngn) && ngn > 0) {
            mapped[sym.toLowerCase()] = ngn;
          }
        }
        setCryptoRates(mapped);
      }
    } catch {
      // Non-blocking: user can still pay with Naira wallet
    }
  };

  // Load categories & crypto balances/rates
  useEffect(() => {
    const fetchCategories = async () => {
      try {
        const res = await utilitiesApi.getCategories();
        if (res.data && res.data.success) {
          setCategories(res.data.categories || []);
        } else {
          setCategories([
            { id: 'airtime', name: 'Airtime', icon: 'phone' },
            { id: 'data', name: 'Data Bundle', icon: 'smartphone' },
            { id: 'electricity', name: 'Electricity', icon: 'zap' },
            { id: 'cable', name: 'Cable TV', icon: 'tv' },
            { id: 'internet', name: 'Internet', icon: 'wifi' },
            { id: 'water', name: 'Water', icon: 'droplets' }
          ]);
        }
      } catch (e) {
        console.error(e);
      }
    };
    void fetchCategories();
    void loadCryptoFundingData();
  }, []);

  const loadProviders = async (category: CategoryId) => {
    try {
      setProvidersLoading(true);
      setProvidersError(null);
      setProviders([]);
      setSelectedProvider('');
      setDataPlans([]);
      setSelectedPlan('');
      setPlanSearch('');
      setValidatedCustomer(null);
      setValidationError(null);
      setReferenceNumber('');
      setAmount('');
      setPhoneNumber('');
      setPaySuccess(null);
      setPayError(null);
      setTokenGenerated(null);

      const res = await utilitiesApi.getProviders(category);
      if (res.error) {
        setProvidersError(res.error);
      } else if (res.data && res.data.success) {
        setProviders(res.data.providers || []);
      } else {
        setProvidersError('Unable to load payment operators. Please try again.');
      }
    } catch (err) {
      setProvidersError(err instanceof Error ? err.message : 'Unable to load payment operators.');
    } finally {
      setProvidersLoading(false);
    }
  };

  useEffect(() => {
    void loadProviders(selectedCategory);
  }, [selectedCategory]);

  // Filter electricity providers by PREPAID / POSTPAID if Reloadly returns serviceType
  const visibleProviders = useMemo(() => {
    if (selectedCategory !== 'electricity') return providers;
    const hasServiceTypes = providers.some((p) => p.serviceType);
    if (!hasServiceTypes) return providers;
    const matched = providers.filter(
      (p) => !p.serviceType || p.serviceType.toUpperCase() === meterType
    );
    return matched.length > 0 ? matched : providers;
  }, [providers, selectedCategory, meterType]);

  const activeProviderObj = useMemo(
    () => visibleProviders.find((p) => p.id === selectedProvider) || null,
    [visibleProviders, selectedProvider]
  );

  // Load data plans if category is 'data' and provider changes
  useEffect(() => {
    if (selectedCategory === 'data' && selectedProvider) {
      const fetchPlans = async () => {
        try {
          setPlansLoading(true);
          setSelectedPlan('');
          const res = await utilitiesApi.getDataPlans(selectedProvider);
          if (res.error) {
            setPayError(res.error);
          } else if (res.data && res.data.success) {
            setDataPlans(res.data.plans || []);
          }
        } catch (err) {
          console.error(err);
        } finally {
          setPlansLoading(false);
        }
      };
      void fetchPlans();
    }
  }, [selectedProvider, selectedCategory]);

  const filteredDataPlans = useMemo(() => {
    if (!planSearch.trim()) return dataPlans;
    const q = planSearch.toLowerCase();
    return dataPlans.filter((p) => String(p.name || '').toLowerCase().includes(q));
  }, [dataPlans, planSearch]);

  const selectedPlanObj = useMemo(
    () => dataPlans.find((p) => p.code === selectedPlan) || null,
    [dataPlans, selectedPlan]
  );

  const getCategoryIcon = (iconName: string) => {
    switch (iconName) {
      case 'zap':
        return Zap;
      case 'droplet':
      case 'droplets':
        return Droplets;
      case 'tv':
        return Tv;
      case 'wifi':
        return Wifi;
      case 'phone':
        return Phone;
      case 'smartphone':
      default:
        return Smartphone;
    }
  };

  // Validate Meter/Account
  const handleValidateAccount = async () => {
    if (!selectedProvider || !referenceNumber) return;
    try {
      setIsValidating(true);
      setValidationError(null);
      setValidatedCustomer(null);

      const res = await utilitiesApi.validateMeter({
        provider: selectedProvider,
        meterNumber: referenceNumber.trim(),
        meterType: selectedCategory === 'electricity' && meterType === 'POSTPAID' ? 'postpaid' : 'prepaid'
      });

      if (res.data && res.data.success) {
        setValidatedCustomer(res.data.customer);
      } else {
        setValidationError(res.error || 'Failed to validate customer account');
      }
    } catch (err: any) {
      setValidationError(err.message || 'Validation failed. Ensure biller provider is active.');
    } finally {
      setIsValidating(false);
    }
  };

  // Submit Bill Payment
  const executePayBill = async (transactionPin: string) => {
    setPayError(null);
    setPaySuccess(null);
    setTokenGenerated(null);

    try {
      setIsPaying(true);
      const paymentPayload = paymentMethod === 'crypto'
        ? { paymentMethod: 'crypto' as const, cryptoCoin }
        : { paymentMethod: 'wallet' as const };

      if (selectedCategory === 'airtime') {
        const res = await utilitiesApi.buyAirtime({
          network: selectedProvider,
          phoneNumber,
          amount: parseFloat(amount),
          transactionPin,
          ...paymentPayload
        });

        if (res.data && res.data.success) {
          const tx = res.data.transaction;
          const paidText = tx?.paymentMethod === 'crypto' && tx?.cryptoQty
            ? `${tx.cryptoQty} ${String(tx.cryptoCoin || cryptoCoin).toUpperCase()} (₦${parseFloat(amount).toLocaleString()})`
            : `₦${parseFloat(amount).toLocaleString()}`;
          setPaySuccess(
            tx?.status === 'pending'
              ? res.data.message || 'Airtime purchase is processing.'
              : `Airtime purchase of ${paidText} for ${phoneNumber} was successful.`
          );
          setPhoneNumber('');
          setAmount('');
          if (paymentMethod === 'crypto') void loadCryptoFundingData();
        } else {
          setPayError(res.error || 'Airtime purchase failed');
        }
      } else if (selectedCategory === 'data') {
        const res = await utilitiesApi.buyData({
          network: selectedProvider,
          phoneNumber,
          planCode: selectedPlan,
          transactionPin,
          ...paymentPayload
        });

        if (res.data && res.data.success) {
          const tx = res.data.transaction;
          const paidText = tx?.paymentMethod === 'crypto' && tx?.cryptoQty
            ? ` (${tx.cryptoQty} ${String(tx.cryptoCoin || cryptoCoin).toUpperCase()})`
            : '';
          setPaySuccess(
            tx?.status === 'pending'
              ? res.data.message || 'Data purchase is processing.'
              : `Data bundle purchase${paidText} for ${phoneNumber} was successful.`
          );
          setPhoneNumber('');
          setSelectedPlan('');
          if (paymentMethod === 'crypto') void loadCryptoFundingData();
        } else {
          setPayError(res.error || 'Data bundle purchase failed');
        }
      } else {
        const res = await utilitiesApi.payBill({
          category: selectedCategory,
          provider: selectedProvider,
          customerReference: referenceNumber.trim(),
          amount: parseFloat(amount),
          transactionPin,
          ...paymentPayload
        });

        if (res.data && res.data.success) {
          const tx = res.data.transaction;
          const paidText = tx?.paymentMethod === 'crypto' && tx?.cryptoQty
            ? `${tx.cryptoQty} ${String(tx.cryptoCoin || cryptoCoin).toUpperCase()} (₦${parseFloat(amount).toLocaleString()})`
            : `₦${parseFloat(amount).toLocaleString()}`;
          setPaySuccess(
            tx?.status === 'pending'
              ? res.data.message || 'Utility payment is processing.'
              : `${activeConfig.title} of ${paidText} was successful.`
          );
          if (tx?.token) {
            setTokenGenerated(tx.token);
          }
          setReferenceNumber('');
          setAmount('');
          setValidatedCustomer(null);
          if (paymentMethod === 'crypto') void loadCryptoFundingData();
        } else {
          setPayError(res.error || 'Utility payment failed');
        }
      }
    } catch (err: any) {
      console.error(err);
      setPayError(err.message || 'Payment failed. Ensure your wallet has sufficient balance.');
    } finally {
      setIsPaying(false);
    }
  };

  const summaryNgnAmount =
    selectedCategory === 'data'
      ? Number(selectedPlanObj?.price || 0)
      : Number(amount || 0);
  const selectedCryptoAsset = cryptoAssets.find((a) => a.symbol === cryptoCoin);
  const selectedCryptoRate = cryptoRates[cryptoCoin] || 0;
  const estimatedCryptoQty =
    selectedCryptoRate > 0 && summaryNgnAmount > 0
      ? Number((summaryNgnAmount / selectedCryptoRate).toFixed(8))
      : 0;
  const hasInsufficientCrypto =
    paymentMethod === 'crypto' &&
    estimatedCryptoQty > 0 &&
    (selectedCryptoAsset?.balance ?? 0) < estimatedCryptoQty;

  const handlePayBill = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayError(null);
    setPaySuccess(null);
    setTokenGenerated(null);

    if (selectedCategory === 'airtime' && (!selectedProvider || !phoneNumber || !amount)) {
      setPayError('Please select a network, phone number, and airtime amount.');
      return;
    }
    if (selectedCategory === 'data' && (!selectedProvider || !phoneNumber || !selectedPlan)) {
      setPayError('Please select a network, phone number, and data bundle.');
      return;
    }
    if (
      selectedCategory !== 'airtime' &&
      selectedCategory !== 'data' &&
      (!selectedProvider || !referenceNumber || !amount || !validatedCustomer)
    ) {
      setPayError(`Please ${activeConfig.validateLabel.toLowerCase()} and enter a valid amount.`);
      return;
    }

    if (hasInsufficientCrypto) {
      setPayError(
        `Insufficient ${cryptoCoin.toUpperCase()} balance. Available: ${(selectedCryptoAsset?.balance ?? 0).toFixed(6)} ${cryptoCoin.toUpperCase()}, estimated cost: ${estimatedCryptoQty} ${cryptoCoin.toUpperCase()}.`
      );
      return;
    }

    const pinDesc =
      paymentMethod === 'crypto' && estimatedCryptoQty > 0
        ? `Authorize ≈ ${estimatedCryptoQty} ${cryptoCoin.toUpperCase()} (₦${summaryNgnAmount.toLocaleString()}) for ${activeProviderObj?.name || activeConfig.title}.`
        : `Authorize ₦${summaryNgnAmount.toLocaleString()} for ${activeProviderObj?.name || activeConfig.title}.`;

    await requestPin(executePayBill, {
      title: activeConfig.ctaLabel,
      description: pinDesc
    });
  };

  const isTelecom = selectedCategory === 'airtime' || selectedCategory === 'data';
  const quickAmounts =
    selectedCategory === 'airtime' && activeProviderObj?.suggestedAmounts?.length
      ? activeProviderObj.suggestedAmounts.slice(0, 6)
      : activeConfig.quickAmounts;

  const ActiveIcon = getCategoryIcon(
    categories.find((c) => c.id === selectedCategory)?.icon ||
      (selectedCategory === 'electricity'
        ? 'zap'
        : selectedCategory === 'water'
          ? 'droplets'
          : selectedCategory === 'cable'
            ? 'tv'
            : selectedCategory === 'internet'
              ? 'wifi'
              : selectedCategory === 'airtime'
                ? 'phone'
                : 'smartphone')
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <div>
        <h1 className="text-2xl font-bold text-[#1a1a1a]">Pay Bills &amp; Services</h1>
        <p className="text-sm text-[#666]">
          Select a category to pay electricity, TV, water, or internet bills, or buy instant airtime and data bundles.
        </p>
      </div>

      {/* Category Tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {categories.map((cat) => {
          const IconComponent = getCategoryIcon(cat.icon);
          const isSelected = selectedCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id as CategoryId)}
              className={`p-3.5 sm:p-4 rounded-2xl text-center border transition-all active:scale-[0.98] ${
                isSelected
                  ? 'bg-gradient-primary border-transparent text-white shadow-md'
                  : 'bg-white border-[#e2e2e2]/70 hover:border-[#ea580c]/40 hover:shadow-sm'
              }`}
            >
              <IconComponent className={`w-7 h-7 mx-auto mb-2 ${isSelected ? 'text-white' : 'text-[#ea580c]'}`} />
              <p className="text-xs font-bold capitalize">{cat.name}</p>
            </button>
          );
        })}
      </div>

      {/* Exclusive Category Workspace */}
      <div className="bg-white rounded-3xl border border-[#e2e2e2]/70 shadow-sm overflow-hidden animate-in slide-in-from-bottom duration-200">
        {/* Category-Specific Accent Header */}
        <div className={`px-5 sm:px-6 py-4 border-b ${activeConfig.accentBg} ${activeConfig.accentBorder} flex flex-wrap items-center justify-between gap-3`}>
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl bg-white shadow-xs flex items-center justify-center ${activeConfig.accentText}`}>
              <ActiveIcon className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-[#1a1a1a]">{activeConfig.title}</h3>
              <p className="text-xs text-[#666]">{activeConfig.subtitle}</p>
            </div>
          </div>
          <span className={`text-[11px] font-bold px-2.5 py-1 rounded-full bg-white border ${activeConfig.accentBorder} ${activeConfig.accentText}`}>
            Instant Settlement
          </span>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
          {/* Success + Token Banner */}
          {paySuccess && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm p-4 rounded-2xl space-y-2.5">
              <div className="flex gap-2">
                <Check className="w-5 h-5 text-emerald-600 shrink-0" />
                <p className="font-medium">{paySuccess}</p>
              </div>
              {tokenGenerated && (
                <div className="p-3.5 bg-white border border-emerald-200 rounded-xl flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] text-[#666] font-bold uppercase tracking-wide">Prepaid Meter Token</p>
                    <p className="text-lg font-black text-[#ea580c] tracking-widest mt-0.5 font-mono">{tokenGenerated}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-xl shrink-0"
                    onClick={() => {
                      void navigator.clipboard.writeText(tokenGenerated);
                      toast.success('Token copied to clipboard');
                    }}
                  >
                    <Copy className="w-3.5 h-3.5 mr-1.5" />
                    Copy
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Error Banner */}
          {payError && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-sm p-4 rounded-2xl flex gap-3">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
              <p>{payError}</p>
            </div>
          )}

          {/* Loading State */}
          {providersLoading ? (
            <div className="flex items-center gap-2 py-12 text-xs text-[#666] justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-[#ea580c]" />
              <span>Loading {activeConfig.title.toLowerCase()} providers...</span>
            </div>
          ) : providersError ? (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm text-red-700">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Provider Connection Issue</p>
                  <p className="text-xs mt-0.5">{providersError}</p>
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadProviders(selectedCategory)} className="rounded-xl shrink-0">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                Retry
              </Button>
            </div>
          ) : visibleProviders.length === 0 ? (
            <div className="bg-[#fafafa] border border-[#e2e2e2] rounded-2xl p-6 text-center space-y-3">
              <div className={`w-12 h-12 rounded-2xl mx-auto flex items-center justify-center ${activeConfig.accentBg} ${activeConfig.accentText}`}>
                <ActiveIcon className="w-6 h-6" />
              </div>
              <div className="max-w-md mx-auto">
                <p className="text-sm font-bold text-[#1a1a1a]">No active billers for {activeConfig.title}</p>
                <p className="text-xs text-[#666] mt-1">
                  There are no active providers available for this category right now. Please check back shortly or retry below.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadProviders(selectedCategory)} className="rounded-xl">
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                Refresh Billers
              </Button>
            </div>
          ) : (
            <form onSubmit={handlePayBill} className="space-y-5">
              {/* ELECTRICITY-EXCLUSIVE: Prepaid / Postpaid Meter Type Switch */}
              {selectedCategory === 'electricity' && (
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#1a1a1a]">Meter Type</label>
                  <div className="grid grid-cols-2 gap-2 max-w-xs">
                    {(['PREPAID', 'POSTPAID'] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => {
                          setMeterType(type);
                          setSelectedProvider('');
                          setValidatedCustomer(null);
                        }}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all ${
                          meterType === type
                            ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                            : 'bg-white text-[#555] border-[#e2e2e2] hover:border-amber-300'
                        }`}
                      >
                        {type === 'PREPAID' ? 'Prepaid Meter' : 'Postpaid Meter'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* TELECOM-EXCLUSIVE (Airtime & Data): Visual Operator Card Picker with Reloadly Logos */}
              {isTelecom ? (
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-[#1a1a1a]">{activeConfig.providerLabel}</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                    {visibleProviders.map((op) => {
                      const active = selectedProvider === op.id;
                      return (
                        <button
                          key={op.id}
                          type="button"
                          onClick={() => setSelectedProvider(op.id)}
                          className={`flex items-center gap-2.5 p-3 rounded-xl border text-left transition-all ${
                            active
                              ? 'border-[#ea580c] bg-orange-50 ring-1 ring-[#ea580c]'
                              : 'border-[#e2e2e2] bg-white hover:border-[#ea580c]/40'
                          }`}
                        >
                          {op.logoUrl ? (
                            <img
                              src={op.logoUrl}
                              alt={op.name}
                              className="w-8 h-8 rounded-lg object-contain bg-white border border-[#eee] p-0.5 shrink-0"
                            />
                          ) : (() => {
                            const brand = getTelecomBadge(op.name);
                            if (brand) {
                              return (
                                <div className={`w-9 h-9 rounded-xl ${brand.bg} ${brand.text} flex items-center justify-center font-black text-[11px] tracking-tight shrink-0 shadow-2xs`}>
                                  {brand.label}
                                </div>
                              );
                            }
                            return (
                              <div className="w-8 h-8 rounded-lg bg-[#f5f5f5] flex items-center justify-center text-[#ea580c] shrink-0">
                                <ActiveIcon className="w-4 h-4" />
                              </div>
                            );
                          })()}
                          <span className="text-xs font-bold text-[#1a1a1a] line-clamp-2 leading-tight">{op.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* BILLERS (Electricity, Cable TV, Water, Internet): Tailored Biller Dropdown + Reloadly Fee/Limit Badge */
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#1a1a1a]">{activeConfig.providerLabel}</label>
                    <select
                      value={selectedProvider}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedProvider(nextId);
                        setValidatedCustomer(null);
                        setValidationError(null);
                        const chosen = visibleProviders.find((p) => p.id === nextId);
                        if (chosen?.fixedAmount && chosen.fixedAmount > 0) {
                          setAmount(String(chosen.fixedAmount));
                        } else {
                          setAmount('');
                        }
                      }}
                      className="w-full h-12 rounded-xl border border-[#e2e2e2] px-3 bg-white text-sm focus:outline-none focus:ring-1 focus:ring-[#ea580c] focus:border-[#ea580c]"
                      required
                    >
                      <option value="">-- {activeConfig.providerPlaceholder} --</option>
                      {visibleProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.fixedAmount && p.fixedAmount > 0 ? ` — ₦${Number(p.fixedAmount).toLocaleString()}` : ''}
                        </option>
                      ))}
                    </select>
                    {activeProviderObj && (
                      <p className="text-[11px] text-[#777]">
                        Limits: ₦{Number(activeProviderObj.minAmount || 100).toLocaleString()} – ₦{Number(activeProviderObj.maxAmount || 500000).toLocaleString()}
                        {Number(activeProviderObj.fee || 0) > 0 ? ` · Fee: ₦${Number(activeProviderObj.fee).toLocaleString()}` : ''}
                      </p>
                    )}
                  </div>

                  {/* Category-Specific Reference Input + Prominent Verify Button */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#1a1a1a]">{activeConfig.referenceLabel}</label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#999]" />
                        <Input
                          type="text"
                          placeholder={activeConfig.referencePlaceholder}
                          value={referenceNumber}
                          onChange={(e) => {
                            setReferenceNumber(e.target.value);
                            setValidatedCustomer(null);
                          }}
                          className="pl-9 h-12 rounded-xl border-[#e2e2e2]"
                          required
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!selectedProvider || !referenceNumber.trim() || isValidating}
                        onClick={handleValidateAccount}
                        className="h-12 px-4 rounded-xl border-[#ea580c] text-[#ea580c] hover:bg-orange-50 font-bold text-xs shrink-0"
                      >
                        {isValidating ? <Loader2 className="w-4 h-4 animate-spin" /> : activeConfig.validateLabel}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Verified Customer Card (Electricity / Cable TV / Water / Internet) */}
              {validatedCustomer && !isTelecom && (
                <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4 flex items-start gap-3 text-xs animate-in fade-in duration-200">
                  <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-emerald-900">Account Verified</p>
                    <p className="text-[#444]">
                      Customer: <span className="font-bold text-[#1a1a1a]">{validatedCustomer.name}</span>
                    </p>
                    {validatedCustomer.address && validatedCustomer.address !== 'N/A' && (
                      <p className="text-[#666]">Address: {validatedCustomer.address}</p>
                    )}
                    <p className="text-[#666]">
                      {activeConfig.referenceLabel}: <span className="font-mono font-semibold">{validatedCustomer.customerReference}</span>
                    </p>
                  </div>
                </div>
              )}

              {validationError && !isTelecom && (
                <div className="bg-red-50 border border-red-100 text-red-600 text-xs p-3.5 rounded-xl flex gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <p>{validationError}</p>
                </div>
              )}

              {/* TELECOM Phone Number Input */}
              {isTelecom && (
                <div className="space-y-1.5 max-w-md">
                  <label className="text-xs font-semibold text-[#1a1a1a]">{activeConfig.referenceLabel}</label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#999]" />
                    <Input
                      type="tel"
                      placeholder={activeConfig.referencePlaceholder}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      className="pl-9 h-12 rounded-xl border-[#e2e2e2]"
                      required
                    />
                  </div>
                </div>
              )}

              {/* DATA-EXCLUSIVE: Searchable Data Bundle Cards */}
              {selectedCategory === 'data' && selectedProvider && (
                <div className="space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#1a1a1a]">
                      Select Data Bundle ({filteredDataPlans.length} available)
                    </label>
                    {dataPlans.length > 6 && (
                      <div className="relative sm:w-56">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#999]" />
                        <Input
                          type="text"
                          value={planSearch}
                          onChange={(e) => setPlanSearch(e.target.value)}
                          placeholder="Filter plans (e.g. 2GB, Monthly)"
                          className="pl-8 h-9 rounded-lg text-xs"
                        />
                      </div>
                    )}
                  </div>

                  {plansLoading ? (
                    <div className="text-xs text-[#666] flex items-center gap-1.5 py-4">
                      <Loader2 className="w-4 h-4 animate-spin text-[#ea580c]" /> Fetching data bundles...
                    </div>
                  ) : filteredDataPlans.length === 0 ? (
                    <p className="text-xs text-[#777] py-3">No matching data bundles found for this operator.</p>
                  ) : (
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[260px] overflow-y-auto pr-1">
                      {filteredDataPlans.map((plan) => (
                        <button
                          key={plan.code}
                          type="button"
                          onClick={() => setSelectedPlan(plan.code)}
                          className={`p-3 border rounded-xl text-left transition-all ${
                            selectedPlan === plan.code
                              ? 'border-[#ea580c] bg-orange-50 ring-1 ring-[#ea580c]'
                              : 'border-[#e2e2e2] bg-white hover:border-[#ea580c]/50'
                          }`}
                        >
                          <p className="font-bold text-xs text-[#1a1a1a] line-clamp-2">{plan.name}</p>
                          <p className="text-xs text-[#ea580c] font-extrabold mt-1.5">
                            ₦{parseFloat(plan.price).toLocaleString()}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Amount Input (All categories except Data Bundles) */}
              {selectedCategory !== 'data' && (
                <div className="space-y-2 max-w-md">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#1a1a1a]">
                      {selectedCategory === 'cable'
                        ? 'Subscription Amount (NGN)'
                        : selectedCategory === 'airtime'
                          ? 'Airtime Amount (NGN)'
                          : 'Bill Amount (NGN)'}
                    </label>
                    {activeProviderObj?.minAmount && activeProviderObj?.maxAmount && (
                      <span className="text-[11px] text-[#888]">
                        ₦{Number(activeProviderObj.minAmount).toLocaleString()} – ₦{Number(activeProviderObj.maxAmount).toLocaleString()}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#888] font-bold text-sm">₦</span>
                    <Input
                      type="number"
                      min={activeProviderObj?.minAmount || 50}
                      max={activeProviderObj?.maxAmount || 500000}
                      placeholder="Enter amount"
                      value={amount}
                      readOnly={Boolean(activeProviderObj?.fixedAmount && activeProviderObj.fixedAmount > 0)}
                      onChange={(e) => setAmount(e.target.value)}
                      className={`pl-8 h-12 rounded-xl border-[#e2e2e2] ${
                        activeProviderObj?.fixedAmount && activeProviderObj.fixedAmount > 0
                          ? 'bg-[#f5f5f5] font-bold text-[#1a1a1a]'
                          : ''
                      }`}
                      required
                    />
                  </div>
                  {activeProviderObj?.fixedAmount && activeProviderObj.fixedAmount > 0 ? (
                    <p className="text-[11px] text-[#666]">Fixed package price set by the provider.</p>
                  ) : (
                    quickAmounts.length > 0 && (
                      <div className="flex gap-2 flex-wrap pt-1">
                        {quickAmounts.map((amt) => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setAmount(String(amt))}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                              amount === String(amt)
                                ? 'bg-[#ea580c] text-white'
                                : 'bg-[#f5f5f5] hover:bg-orange-100 hover:text-[#ea580c] text-[#555]'
                            }`}
                          >
                            ₦{Number(amt).toLocaleString()}
                          </button>
                        ))}
                      </div>
                    )
                  )}
                </div>
              )}

              {/* Payment Source Selector (Naira Wallet or Crypto Wallet) */}
              <div className="space-y-2.5 max-w-md">
                <label className="text-xs font-semibold text-[#1a1a1a] block">Pay From</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('wallet')}
                    className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all ${
                      paymentMethod === 'wallet'
                        ? 'border-[#ea580c] bg-orange-50 text-[#ea580c] ring-1 ring-[#ea580c]'
                        : 'border-[#e2e2e2] bg-white text-[#555] hover:border-[#ea580c]/50'
                    }`}
                  >
                    <Wallet className="w-4 h-4 shrink-0" />
                    <span>Naira Wallet (₦)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('crypto')}
                    className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all ${
                      paymentMethod === 'crypto'
                        ? 'border-[#ea580c] bg-orange-50 text-[#ea580c] ring-1 ring-[#ea580c]'
                        : 'border-[#e2e2e2] bg-white text-[#555] hover:border-[#ea580c]/50'
                    }`}
                  >
                    <Coins className="w-4 h-4 shrink-0" />
                    <span>Crypto Wallet</span>
                  </button>
                </div>

                {paymentMethod === 'crypto' && (
                  <div className="p-3.5 rounded-xl border border-orange-200 bg-orange-50/50 space-y-2.5">
                    <div>
                      <label className="text-[11px] font-semibold text-[#555] block mb-1">
                        Select Cryptocurrency
                      </label>
                      <select
                        value={cryptoCoin}
                        onChange={(e) => setCryptoCoin(e.target.value)}
                        className="w-full h-10 rounded-lg border border-[#e2e2e2] bg-white px-3 text-xs font-semibold text-[#1a1a1a]"
                      >
                        {cryptoAssets.map((asset) => (
                          <option key={asset.symbol} value={asset.symbol}>
                            {asset.symbol.toUpperCase()} — {asset.name} (Bal: {asset.balance.toFixed(6)})
                          </option>
                        ))}
                      </select>
                    </div>
                    {summaryNgnAmount > 0 && estimatedCryptoQty > 0 && (
                      <div className="flex items-center justify-between text-xs pt-1 border-t border-orange-200/70">
                        <span className="text-[#666]">Estimated Crypto Debit</span>
                        <span className="font-extrabold text-[#1a1a1a]">
                          ≈ {estimatedCryptoQty} {cryptoCoin.toUpperCase()}
                        </span>
                      </div>
                    )}
                    {hasInsufficientCrypto && (
                      <p className="text-[11px] font-medium text-red-600">
                        Insufficient {cryptoCoin.toUpperCase()} balance for this payment.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Helpful Category Tip */}
              <div className="bg-[#f9f9f9] border border-[#eee] rounded-xl px-3.5 py-2.5 text-[11px] text-[#666] flex items-center gap-2">
                <User className="w-3.5 h-3.5 text-[#ea580c] shrink-0" />
                <span>{activeConfig.helperTip}</span>
              </div>

              <Button
                type="submit"
                disabled={
                  isPaying ||
                  hasInsufficientCrypto ||
                  (!isTelecom && !validatedCustomer) ||
                  (selectedCategory === 'data' && !selectedPlan)
                }
                className="w-full h-13 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98]"
              >
                {isPaying
                  ? 'Processing payment...'
                  : paymentMethod === 'crypto' && estimatedCryptoQty > 0
                    ? `${activeConfig.ctaLabel} — ≈ ${estimatedCryptoQty} ${cryptoCoin.toUpperCase()}`
                    : selectedCategory === 'data' && selectedPlanObj
                      ? `${activeConfig.ctaLabel} — ₦${parseFloat(selectedPlanObj.price).toLocaleString()}`
                      : amount && Number(amount) > 0
                        ? `${activeConfig.ctaLabel} — ₦${Number(amount).toLocaleString()}`
                        : activeConfig.ctaLabel}
              </Button>
            </form>
          )}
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
