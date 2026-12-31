import { useState, useEffect, useMemo } from 'react';
import { 
  ArrowDownLeft, 
  ArrowUpRight, 
  RefreshCw, 
  AlertCircle, 
  AlertTriangle,
  ArrowRightLeft,
  Bookmark,
  Check,
  ExternalLink,
  QrCode,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { cryptoApi } from '@/services/api';
import {
  BitcoinIcon,
  EthereumIcon,
  TetherIcon,
  UsdcIcon,
  SolanaIcon,
  BnbIcon
} from '@/components/icons';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { CryptoDepositPanel } from '@/components/dashboard/CryptoDepositPanel';
import { CryptoQrScannerModal } from '@/components/dashboard/CryptoQrScannerModal';
import {
  SUPPORTED_CRYPTO_COINS,
  findNetworkOption,
  getDefaultNetwork,
  getExplorerLink,
  getNetworksForCoin,
  parseScannedCryptoQr,
  validateCryptoAddressClient
} from '@/utils/cryptoNetworks';
import { toast } from 'sonner';

const getCryptoSvgIcon = (symbol: string, className = "w-8 h-8") => {
  switch (symbol.toLowerCase()) {
    case 'btc':
    case 'bitcoin':
      return <BitcoinIcon className={className} />;
    case 'eth':
    case 'ethereum':
      return <EthereumIcon className={className} />;
    case 'usdt':
    case 'tether':
      return <TetherIcon className={className} />;
    case 'usdc':
    case 'usd coin':
      return <UsdcIcon className={className} />;
    case 'sol':
    case 'solana':
      return <SolanaIcon className={className} />;
    case 'bnb':
      return <BnbIcon className={className} />;
    default:
      return null;
  }
};

interface CryptoTabProps {
  cryptoBalance: number;
}

export const CryptoTab = ({ cryptoBalance: initialCryptoBalance }: CryptoTabProps) => {
  const [activeAction, setActiveAction] = useState<'buy' | 'sell' | 'swap' | 'withdraw'>('buy');
  const [pricesLoading, setPricesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Assets and price states
  const [assets, setAssets] = useState<any[]>([]);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [buyPrices, setBuyPrices] = useState<Record<string, number>>({});
  const [sellPrices, setSellPrices] = useState<Record<string, number>>({});
  const [usdPrices, setUsdPrices] = useState<Record<string, number | null>>({});
  const [priceSources, setPriceSources] = useState<Record<string, string>>({});
  const [priceChanges, setPriceChanges] = useState<Record<string, number | null>>({});
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [withdrawalsEnabled, setWithdrawalsEnabled] = useState(true);
  const [withdrawalLimits, setWithdrawalLimits] = useState<Record<string, { min: number; maxPerTx: number; dailyMax: number }>>({});
  const [cryptoHistory, setCryptoHistory] = useState<any[]>([]);
  const coinIds = useMemo(() => SUPPORTED_CRYPTO_COINS.map((c) => c.id), []);
  const hasPrices = coinIds.every(symbol => Number.isFinite(prices[symbol]) && prices[symbol] > 0);

  // Form states
  const [selectedCoin, setSelectedCoin] = useState('btc');
  const [tradeAmount, setTradeAmount] = useState('');
  const [swapToCoin, setSwapToCoin] = useState('usdt');
  const [withdrawNetwork, setWithdrawNetwork] = useState(() => getDefaultNetwork('btc').id);
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [withdrawNetworkConfirmed, setWithdrawNetworkConfirmed] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<Array<{
    id: string;
    label: string;
    crypto: string;
    network: string;
    networkLabel?: string;
    address: string;
  }>>([]);
  const [saveAddressLabel, setSaveAddressLabel] = useState('');
  const [showSaveAddressBox, setShowSaveAddressBox] = useState(false);
  const [savingAddress, setSavingAddress] = useState(false);
  const [syncingDeposits, setSyncingDeposits] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const withdrawNetworks = useMemo(() => getNetworksForCoin(selectedCoin), [selectedCoin]);
  const activeWithdrawNet = useMemo(
    () => findNetworkOption(selectedCoin, withdrawNetwork) || withdrawNetworks[0],
    [selectedCoin, withdrawNetwork, withdrawNetworks]
  );
  const withdrawAddressCheck = useMemo(
    () => validateCryptoAddressClient(selectedCoin, withdrawNetwork, withdrawAddress),
    [selectedCoin, withdrawNetwork, withdrawAddress]
  );
  const matchingSavedAddresses = useMemo(
    () => savedAddresses.filter((a) => a.crypto.toLowerCase() === selectedCoin.toLowerCase()),
    [savedAddresses, selectedCoin]
  );

  const cryptos = SUPPORTED_CRYPTO_COINS.map((coin) => {
    const assetMatch = assets.find((a) => a.symbol?.toLowerCase() === coin.id);
    return {
      id: coin.id,
      name: coin.name,
      symbol: coin.symbol,
      price: prices[coin.id],
      change: priceChanges[coin.id],
      balance: coin.id === 'btc' ? (assetMatch?.balance ?? initialCryptoBalance) : (assetMatch?.balance || 0),
      lockedBalance: assetMatch?.lockedBalance || 0
    };
  });

  const fetchCryptoData = async () => {
    try {
      setPricesLoading(true);
      setError(null);
      
      // Fetch prices
      const priceRes = await cryptoApi.getPrices();
      if (!priceRes.data?.success || !priceRes.data.prices) throw new Error(priceRes.error || 'Live prices unavailable');
      const p = priceRes.data.prices;
      const values = Object.fromEntries(coinIds.map(symbol => [symbol, Number(p[symbol.toUpperCase()]?.ngn)]));
      if (!Object.values(values).every(value => Number.isFinite(value) && value > 0)) throw new Error('Live prices unavailable');
      setPrices(values);
      setBuyPrices(Object.fromEntries(coinIds.map(symbol => [symbol, Number(p[symbol.toUpperCase()].buyPrice)])));
      setSellPrices(Object.fromEntries(coinIds.map(symbol => [symbol, Number(p[symbol.toUpperCase()].sellPrice)])));
      setUsdPrices(Object.fromEntries(coinIds.map(symbol => [symbol, p[symbol.toUpperCase()].usd ?? null])));
      setPriceSources(Object.fromEntries(coinIds.map(symbol => [symbol, p[symbol.toUpperCase()].source])));
      setPriceChanges(Object.fromEntries(coinIds.map(symbol => [symbol, p[symbol.toUpperCase()].change24h ?? null])));
      setLastUpdated(priceRes.data.lastUpdated || new Date().toISOString());
      if (typeof priceRes.data.withdrawalsEnabled === 'boolean') {
        setWithdrawalsEnabled(priceRes.data.withdrawalsEnabled);
      }
      if (priceRes.data.withdrawalLimits && typeof priceRes.data.withdrawalLimits === 'object') {
        setWithdrawalLimits(priceRes.data.withdrawalLimits);
      }

      // Fetch assets & recent crypto transactions
      const [assetRes, txRes] = await Promise.all([
        cryptoApi.getAssets(),
        cryptoApi.getTransactions()
      ]);
      if (assetRes.data && assetRes.data.success) {
        setAssets(assetRes.data.assets || []);
      }
      if (txRes.data && txRes.data.success) {
        setCryptoHistory((txRes.data.transactions || []).slice(0, 8));
      }
    } catch (err: any) {
      setPrices({});
      console.error('Failed to fetch crypto prices/assets:', err);
      setError(err.message || 'Crypto provider is unavailable. Please try again later.');
    } finally {
      setPricesLoading(false);
    }
  };

  const loadAddressBook = async () => {
    try {
      const res = await cryptoApi.getAddressBook();
      if (res.data?.success && Array.isArray(res.data.addresses)) {
        setSavedAddresses(res.data.addresses);
      }
    } catch {
      // Non-blocking
    }
  };

  const handleSaveAddress = async () => {
    if (!saveAddressLabel.trim() || !withdrawAddressCheck.valid) return;
    try {
      setSavingAddress(true);
      const res = await cryptoApi.saveAddressBookEntry({
        label: saveAddressLabel.trim(),
        crypto: selectedCoin,
        network: withdrawNetwork,
        address: withdrawAddress.trim()
      });
      if (res.data?.success) {
        setSavedAddresses(res.data.addresses || []);
        setSaveAddressLabel('');
        setShowSaveAddressBox(false);
        toast.success('Address saved to your trusted address book!');
      } else {
        toast.error(res.error || res.data?.message || 'Could not save address');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not save address');
    } finally {
      setSavingAddress(false);
    }
  };

  const handleDeleteSavedAddress = async (id: string) => {
    try {
      const res = await cryptoApi.deleteAddressBookEntry(id);
      if (res.data?.success) {
        setSavedAddresses(res.data.addresses || []);
        toast.success('Saved address removed');
      } else {
        toast.error(res.error || 'Could not remove address');
      }
    } catch {
      toast.error('Could not remove address');
    }
  };

  const handleSyncDeposits = async () => {
    try {
      setSyncingDeposits(true);
      const res = await cryptoApi.syncDeposits();
      if (res.data?.success) {
        if (res.data.creditedCount > 0) {
          toast.success(res.data.message || `Credited ${res.data.creditedCount} deposit(s)!`);
          await fetchCryptoData();
        } else if (Array.isArray(res.data.warnings) && res.data.warnings.length > 0) {
          toast.error(`Pending deposit found but could not be credited yet: ${res.data.warnings[0]?.message || 'Check database migration'}`);
        } else {
          toast.info(res.data.message || 'No new confirmed crypto deposits found yet.');
        }
      } else {
        toast.error(res.error || 'Could not sync crypto deposits');
      }
    } catch {
      toast.error('Could not sync crypto deposits');
    } finally {
      setSyncingDeposits(false);
    }
  };

  useEffect(() => {
    void fetchCryptoData();
    void loadAddressBook();
    // Silently reconcile any confirmed on-chain deposits on initial load
    void cryptoApi.syncDeposits().then((res) => {
      if (res.data?.success && res.data.creditedCount > 0) {
        toast.success(res.data.message || `Credited ${res.data.creditedCount} new crypto deposit(s)!`);
        void fetchCryptoData();
      }
    }).catch(() => undefined);
    const timer = setInterval(() => { void fetchCryptoData(); }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Reset withdrawal network to coin default when coin changes
  useEffect(() => {
    setWithdrawNetwork(getDefaultNetwork(selectedCoin).id);
    setWithdrawNetworkConfirmed(false);
  }, [selectedCoin]);

  // Require fresh confirmation whenever network or address changes
  useEffect(() => {
    setWithdrawNetworkConfirmed(false);
  }, [withdrawNetwork, withdrawAddress]);

  // Prevent swap from targeting the same coin when source coin changes
  useEffect(() => {
    if (selectedCoin === swapToCoin) {
      const alt = coinIds.find((c) => c !== selectedCoin);
      if (alt) setSwapToCoin(alt);
    }
  }, [selectedCoin, swapToCoin, coinIds]);

  const handleQrDetected = (rawValue: string) => {
    const parsed = parseScannedCryptoQr(rawValue);
    if (parsed.address) {
      setWithdrawAddress(parsed.address);
      if (parsed.detectedNetwork) {
        const matchForCurrent = findNetworkOption(selectedCoin, parsed.detectedNetwork);
        if (matchForCurrent) {
          setWithdrawNetwork(matchForCurrent.id);
        }
      }
      if (parsed.amount && !Number.isNaN(parseFloat(parsed.amount))) {
        setTradeAmount(parsed.amount);
      }
      toast.success('Wallet address scanned from QR code!');
    }
  };

  const {
    pinModalOpen,
    pinModalTitle,
    pinModalDescription,
    requestPin,
    handlePinSuccess,
    closePinModal
  } = usePinConfirmation();

  const executeTrade = async (transactionPin: string) => {
    try {
      setActionLoading(true);
      setError(null);
      setSuccess(null);

      let response;
      if (activeAction === 'buy') {
        response = await cryptoApi.buy({
          crypto: selectedCoin,
          amount: parseFloat(tradeAmount),
          paymentMethod: 'wallet',
          transactionPin
        });
      } else if (activeAction === 'sell') {
        response = await cryptoApi.sell({
          crypto: selectedCoin,
          amount: parseFloat(tradeAmount),
          destination: 'wallet',
          transactionPin
        });
      } else if (activeAction === 'swap') {
        response = await cryptoApi.swap({
          fromCrypto: selectedCoin,
          toCrypto: swapToCoin,
          amount: parseFloat(tradeAmount),
          transactionPin
        });
      } else {
        response = await cryptoApi.withdraw({
          crypto: selectedCoin,
          amount: parseFloat(tradeAmount),
          address: withdrawAddress.trim(),
          network: withdrawNetwork,
          transactionPin
        });
      }

      if (response.data && response.data.success) {
        setSuccess(activeAction === 'withdraw' ? (response.data.message || 'Crypto withdrawal is pending confirmation.') : `Successfully completed ${activeAction} trade!`);
        setTradeAmount('');
        setWithdrawAddress('');
        setWithdrawNetworkConfirmed(false);
        fetchCryptoData();
      } else {
        setError(response.error || 'Trade transaction failed');
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || 'Trade operation failed');
    } finally {
      setActionLoading(false);
    }
  };

  const handleTradeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!tradeAmount || parseFloat(tradeAmount) <= 0) {
      setError('Please enter a valid amount');
      return;
    }
    if (activeAction === 'withdraw') {
      if (!withdrawAddress.trim()) {
        setError('Enter a withdrawal address');
        return;
      }
      if (!withdrawAddressCheck.valid) {
        setError(withdrawAddressCheck.message || 'Recipient address does not match the selected network.');
        return;
      }
      if (!withdrawNetworkConfirmed) {
        setError(`Please confirm the recipient wallet supports ${selectedCoin.toUpperCase()} on ${activeWithdrawNet?.label || withdrawNetwork}.`);
        return;
      }
    }
    await requestPin(executeTrade, {
      title: `Authorize Crypto ${activeAction.toUpperCase()}`,
      description:
        activeAction === 'withdraw'
          ? `Send ${tradeAmount} ${selectedCoin.toUpperCase()} via ${activeWithdrawNet?.label || withdrawNetwork} to ${withdrawAddress.trim().slice(0, 8)}...${withdrawAddress.trim().slice(-6)}`
          : `Enter your 4-digit PIN to confirm this ${activeAction} order`
    });
  };

  // Compute total crypto balance in Naira
  const totalCryptoNaira = cryptos.reduce((total, coin) => total + (coin.balance * coin.price), 0);

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-[#1a1a1a]">Crypto Portal</h1>
          {lastUpdated && (
            <p className="text-[11px] text-[#888]">
              Live rates updated {new Date(lastUpdated).toLocaleTimeString()}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSyncDeposits()}
            disabled={syncingDeposits}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-orange-50 hover:bg-orange-100 text-[#ea580c] text-xs font-bold transition-colors disabled:opacity-60"
            title="Check for incoming crypto deposits"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingDeposits ? 'animate-spin' : ''}`} />
            {syncingDeposits ? 'Syncing...' : 'Sync Deposits'}
          </button>
          <button 
            onClick={fetchCryptoData}
            disabled={pricesLoading}
            className="p-2 rounded-xl hover:bg-[#e2e2e2]/60 text-[#666] transition-colors"
            title="Refresh Prices"
          >
            <RefreshCw className={`w-5 h-5 ${pricesLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Balance Card */}
      <div className="bg-[#1a1a1a] rounded-2xl sm:rounded-3xl p-5 sm:p-8 text-white relative overflow-hidden shadow-md">
        <div className="absolute top-0 right-0 w-48 sm:w-60 h-48 sm:h-60 bg-[#ea580c]/10 rounded-full -translate-y-1/2 translate-x-1/2 pointer-events-none" />
        <div className="relative z-10 min-w-0">
          <p className="text-white/60 text-xs sm:text-sm mb-1.5 sm:mb-2">Total Crypto Value (Estimated)</p>
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight break-all leading-tight">
            ₦{(hasPrices ? totalCryptoNaira : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </h2>
          <div className="mt-3 sm:mt-4 flex flex-wrap gap-2 sm:gap-3 text-[11px] sm:text-xs text-white/70">
            {cryptos.map(coin => (
              <span key={coin.id} className="bg-white/10 px-2.5 py-1 rounded-lg">
                {coin.balance.toFixed(4)} {coin.symbol}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2.5 sm:gap-3 mt-5 sm:mt-6">
            <button 
              onClick={() => { setActiveAction('buy'); }}
              className={`flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                activeAction === 'buy' ? 'bg-[#ea580c] text-white shadow-sm' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ArrowDownLeft className="w-4 h-4 shrink-0" />
              Buy
            </button>
            <button 
              onClick={() => { setActiveAction('sell'); }}
              className={`flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                activeAction === 'sell' ? 'bg-[#ea580c] text-white shadow-sm' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ArrowUpRight className="w-4 h-4 shrink-0" />
              Sell
            </button>
            <button 
              onClick={() => { setActiveAction('swap'); }}
              className={`flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                activeAction === 'swap' ? 'bg-[#ea580c] text-white shadow-sm' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ArrowRightLeft className="w-4 h-4 shrink-0" />
              Swap
            </button>
            <button
              onClick={() => { setActiveAction('withdraw'); }}
              className={`flex items-center justify-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
                activeAction === 'withdraw' ? 'bg-[#ea580c] text-white shadow-sm' : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ArrowUpRight className="w-4 h-4 shrink-0" />
              Withdraw
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6">
        {/* Left: Your Assets */}
        <div className="space-y-5 sm:space-y-6 min-w-0">
          <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#e2e2e2]/60 shadow-sm">
            <h3 className="text-lg font-bold text-[#1a1a1a] mb-4">Your Assets</h3>
            <div className="space-y-3">
              {cryptos.map((crypto) => (
                <div key={crypto.id} className="flex items-center justify-between p-3.5 rounded-xl hover:bg-[#f9f9f9] transition-colors border border-transparent hover:border-[#e2e2e2]/40">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-full flex items-center justify-center shadow-sm overflow-hidden flex-shrink-0">
                      {getCryptoSvgIcon(crypto.symbol, "w-12 h-12")}
                    </div>
                    <div>
                      <p className="font-semibold text-[#1a1a1a] text-sm">{crypto.name}</p>
                      <p className="text-xs text-[#999]">{crypto.balance.toFixed(4)} {crypto.symbol} available</p>
                      {crypto.lockedBalance > 0 && (
                        <p className="text-[11px] text-amber-700 font-medium">
                          {crypto.lockedBalance.toFixed(4)} {crypto.symbol} locked (loan collateral)
                        </p>
                      )}
                      {hasPrices && (
                        <p className="text-[11px] text-[#666] font-medium mt-0.5">
                          1 {crypto.symbol} = ₦{Math.round(crypto.price).toLocaleString()}
                          {usdPrices[crypto.id] ? ` ($${Number(usdPrices[crypto.id]).toLocaleString()})` : ''}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-sm text-[#1a1a1a]">₦{hasPrices ? (crypto.price * crypto.balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--'}</p>
                    <p className="text-[11px] text-gray-500">
                      {priceSources[crypto.id] === 'admin_override'
                        ? 'Configured price'
                        : 'Live market rate'}
                    </p>
                    <p className={`text-xs font-semibold ${(crypto.change ?? 0) >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                      {crypto.change == null ? '24h change N/A' : `${crypto.change >= 0 ? '+' : ''}${crypto.change}% (24h)`}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Deposit/Receive Addresses */}
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-base font-bold text-[#1a1a1a]">Receive Cryptocurrency</h3>
              <p className="text-xs text-[#999]">Select your coin and network carefully before depositing</p>
            </div>
            <CryptoDepositPanel variant="light" initialCoin="usdt" />
          </div>
        </div>

        {/* Right: Trading Desk */}
        <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-6 h-fit">
          <div>
            <h3 className="text-lg font-bold text-[#1a1a1a] capitalize">{activeAction} Cryptocurrency</h3>
            <p className="text-xs text-[#999]">Buy, sell, swap, or withdraw through the connected crypto provider</p>
          </div>

          {error && (
            <div className="bg-orange-50 border border-orange-200 text-orange-700 text-xs p-3.5 rounded-xl flex gap-2">
              <AlertCircle className="w-4 h-4 text-orange-600 flex-shrink-0" />
              <p>{error}</p>
            </div>
          )}

          {success && (
            <div className="bg-green-50 border border-green-200 text-green-700 text-xs p-3.5 rounded-xl flex gap-2">
              <Check className="w-4 h-4 text-green-600 flex-shrink-0" />
              <p>{success}</p>
            </div>
          )}

          <form onSubmit={handleTradeSubmit} className="space-y-4">
            {/* Cryptocurrency Selection (Clean Dropdown) */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#1a1a1a]">
                {activeAction === 'swap' ? 'Swap From' : 'Select Cryptocurrency'}
              </label>
              <Select value={selectedCoin} onValueChange={(val) => setSelectedCoin(val)}>
                <SelectTrigger className="w-full h-12 rounded-xl border-[#e2e2e2] bg-[#fafafa] hover:border-[#ea580c] text-sm font-semibold">
                  <SelectValue placeholder="Choose cryptocurrency" />
                </SelectTrigger>
                <SelectContent position="popper" className="rounded-xl">
                  {cryptos.map((coin) => (
                    <SelectItem key={coin.id} value={coin.id} className="py-2.5 cursor-pointer">
                      <span className="inline-flex items-center gap-2.5">
                        {getCryptoSvgIcon(coin.symbol, 'w-5 h-5 shrink-0')}
                        <span className="font-bold text-[#1a1a1a]">{coin.symbol}</span>
                        <span className="text-xs text-muted-foreground">{coin.name}</span>
                        <span className="text-[11px] font-medium text-[#777] ml-1">
                          ({coin.balance.toFixed(4)} avail.)
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* If SWAP, select destination coin (Clean Dropdown) */}
            {activeAction === 'swap' && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#1a1a1a]">Swap To</label>
                <Select value={swapToCoin} onValueChange={(val) => setSwapToCoin(val)}>
                  <SelectTrigger className="w-full h-12 rounded-xl border-[#e2e2e2] bg-[#fafafa] hover:border-[#ea580c] text-sm font-semibold">
                    <SelectValue placeholder="Select destination coin" />
                  </SelectTrigger>
                  <SelectContent position="popper" className="rounded-xl">
                    {cryptos.map((coin) => (
                      <SelectItem
                        key={coin.id}
                        value={coin.id}
                        disabled={selectedCoin === coin.id}
                        className="py-2.5 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2.5">
                          {getCryptoSvgIcon(coin.symbol, 'w-5 h-5 shrink-0')}
                          <span className="font-bold text-[#1a1a1a]">{coin.symbol}</span>
                          <span className="text-xs text-muted-foreground">{coin.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {activeAction === 'withdraw' && (
              <div className="space-y-3.5">
                {/* Saved Withdrawal Address Book */}
                {matchingSavedAddresses.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[#555] inline-flex items-center gap-1">
                        <Bookmark className="w-3.5 h-3.5 text-[#ea580c]" />
                        Saved {selectedCoin.toUpperCase()} Addresses
                      </span>
                      <span className="text-[10px] text-[#999]">Tap to auto-fill &amp; lock network</span>
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                      {matchingSavedAddresses.map((entry) => {
                        const isSelected =
                          withdrawAddress.trim().toLowerCase() === entry.address.toLowerCase() &&
                          withdrawNetwork === entry.network;
                        return (
                          <div
                            key={entry.id}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-all ${
                              isSelected
                                ? 'border-[#ea580c] bg-orange-50'
                                : 'border-[#e2e2e2] bg-[#fafafa] hover:border-[#ea580c]/50'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setWithdrawNetwork(entry.network);
                                setWithdrawAddress(entry.address);
                              }}
                              className="flex-1 text-left min-w-0"
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-[#1a1a1a] truncate">{entry.label}</span>
                                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-orange-100 text-[#ea580c] uppercase shrink-0">
                                  {entry.network}
                                </span>
                              </div>
                              <p className="text-[10px] font-mono text-[#777] truncate">
                                {entry.address.slice(0, 10)}...{entry.address.slice(-6)}
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSavedAddress(entry.id)}
                              title="Remove saved address"
                              className="p-1.5 rounded-lg text-[#999] hover:text-red-600 hover:bg-red-50 shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Network Picker for Withdrawals */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#1a1a1a]">Select Withdrawal Network</label>
                  <div className={`grid gap-2 ${withdrawNetworks.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    {withdrawNetworks.map((net) => {
                      const active = withdrawNetwork === net.id;
                      return (
                        <button
                          key={net.id}
                          type="button"
                          onClick={() => setWithdrawNetwork(net.id)}
                          className={`p-2.5 rounded-xl border text-left transition-all ${
                            active
                              ? 'border-[#ea580c] bg-orange-50 ring-1 ring-[#ea580c]'
                              : 'border-[#e2e2e2] bg-white hover:border-[#ea580c]/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-extrabold text-[#1a1a1a]">{net.shortLabel}</span>
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${active ? 'bg-[#ea580c] text-white' : 'bg-slate-100 text-slate-600'}`}>
                              Fee ~{net.estimatedWithdrawFee} {selectedCoin.toUpperCase()}
                            </span>
                          </div>
                          <p className="text-[10px] text-[#666] truncate mt-0.5">{net.label} · {net.estimatedArrival}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Recipient Address Input + QR Scanner + Live Format/Mismatch Guard */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-xs font-semibold text-[#1a1a1a]">Withdrawal Address</label>
                    <div className="flex items-center gap-2">
                      {activeWithdrawNet && (
                        <span className="text-[10px] text-[#777]">{activeWithdrawNet.addressPrefixHint}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setQrScannerOpen(true)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-orange-50 hover:bg-orange-100 text-[#ea580c] text-[10px] font-bold transition-colors"
                      >
                        <QrCode className="w-3 h-3" />
                        Scan QR
                      </button>
                    </div>
                  </div>
                  <Input
                    type="text"
                    placeholder={
                      activeWithdrawNet?.id === 'trc20'
                        ? 'Paste Tron (TRC20) address starting with T...'
                        : activeWithdrawNet?.id === 'sol'
                          ? 'Paste Solana address (32–44 Base58 chars)...'
                          : activeWithdrawNet?.isEvm
                            ? `Paste ${activeWithdrawNet.shortLabel} address starting with 0x...`
                            : 'Paste Bitcoin address (bc1..., 1..., or 3...)'
                    }
                    value={withdrawAddress}
                    onChange={(e) => setWithdrawAddress(e.target.value)}
                    className={`h-12 rounded-xl font-mono text-xs ${
                      withdrawAddressCheck.status === 'valid'
                        ? 'border-emerald-400 focus-visible:ring-emerald-400'
                        : withdrawAddressCheck.status === 'mismatch' || withdrawAddressCheck.status === 'invalid'
                          ? 'border-red-400 focus-visible:ring-red-400'
                          : 'border-[#e2e2e2]'
                    }`}
                    required
                  />

                  {/* Live Validation Feedback */}
                  {withdrawAddressCheck.status === 'valid' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <p className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                          {withdrawAddressCheck.message}
                        </p>
                        {!matchingSavedAddresses.some(
                          (a) =>
                            a.network === withdrawNetwork &&
                            a.address.toLowerCase() === withdrawAddress.trim().toLowerCase()
                        ) && (
                          <button
                            type="button"
                            onClick={() => setShowSaveAddressBox((prev) => !prev)}
                            className="text-[11px] font-bold text-[#ea580c] hover:underline inline-flex items-center gap-1"
                          >
                            <Bookmark className="w-3 h-3" />
                            {showSaveAddressBox ? 'Cancel save' : 'Save to Address Book'}
                          </button>
                        )}
                      </div>

                      {showSaveAddressBox && (
                        <div className="flex gap-2 items-center rounded-xl bg-slate-50 border border-slate-200 p-2">
                          <Input
                            type="text"
                            placeholder="Label (e.g., My Binance TRC20)"
                            value={saveAddressLabel}
                            onChange={(e) => setSaveAddressLabel(e.target.value)}
                            className="h-9 text-xs bg-white"
                            maxLength={60}
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingAddress || saveAddressLabel.trim().length < 2}
                            onClick={() => void handleSaveAddress()}
                            className="h-9 px-3 bg-[#ea580c] hover:bg-[#c2410c] text-white text-xs shrink-0"
                          >
                            {savingAddress ? 'Saving...' : 'Save'}
                          </Button>
                        </div>
                      )}

                      {withdrawAddressCheck.isEvmSharedFormat && activeWithdrawNet && (
                        <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900 flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <span>
                            ERC20, BEP20, and Polygon all start with <code>0x</code>. Double-check that the recipient
                            wallet is specifically set to <strong>{activeWithdrawNet.label}</strong>.
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {(withdrawAddressCheck.status === 'mismatch' || withdrawAddressCheck.status === 'invalid') && (
                    <div className="rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-700 space-y-2">
                      <div className="flex items-start gap-1.5 font-semibold">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                        <span>{withdrawAddressCheck.message}</span>
                      </div>
                      {withdrawAddressCheck.suggestedNetworks.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {withdrawAddressCheck.suggestedNetworks.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => setWithdrawNetwork(s.id)}
                              className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold transition-colors"
                            >
                              Switch to {s.shortLabel} ({s.label})
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Irreversible Transfer Confirmation Checkbox */}
                {withdrawAddressCheck.valid && activeWithdrawNet && (
                  <label className="flex items-start gap-2.5 rounded-xl border border-orange-200 bg-orange-50/70 p-3 cursor-pointer text-[11px] text-[#7c2d12]">
                    <input
                      type="checkbox"
                      checked={withdrawNetworkConfirmed}
                      onChange={(e) => setWithdrawNetworkConfirmed(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#ea580c] rounded shrink-0"
                    />
                    <span>
                      I confirm the recipient wallet supports <strong>{selectedCoin.toUpperCase()}</strong> on{' '}
                      <strong>{activeWithdrawNet.label}</strong>. I understand crypto transfers cannot be reversed.
                    </span>
                  </label>
                )}
              </div>
            )}

            {/* Trade Amount */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[#1a1a1a]">
                  {activeAction === 'buy' ? 'Amount (₦ Naira)' : `Quantity (${selectedCoin.toUpperCase()})`}
                </label>
                {activeAction !== 'buy' && (
                  <button
                    type="button"
                    onClick={() => {
                      const bal = assets.find((a) => a.symbol === selectedCoin)?.balance || 0;
                      setTradeAmount(String(bal));
                    }}
                    className="text-[11px] font-bold text-[#ea580c] hover:underline"
                  >
                    Max ({(assets.find((a) => a.symbol === selectedCoin)?.balance || 0).toFixed(4)} {selectedCoin.toUpperCase()})
                  </button>
                )}
              </div>
              <div className="relative">
                {activeAction === 'buy' && (
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#999] text-sm font-semibold">₦</span>
                )}
                <Input
                  type="number"
                  step="any"
                  placeholder={activeAction === 'buy' ? 'Min ₦100' : '0.005'}
                  value={tradeAmount}
                  onChange={(e) => setTradeAmount(e.target.value)}
                  className={`h-12 rounded-xl border-[#e2e2e2] font-semibold text-sm ${activeAction === 'buy' ? 'pl-8' : 'pl-3'}`}
                  required
                />
              </div>
              {activeAction === 'buy' && (
                <div className="flex gap-2 flex-wrap pt-1">
                  {[5000, 10000, 50000, 100000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setTradeAmount(String(preset))}
                      className="px-2.5 py-1 rounded-lg bg-[#f5f5f5] hover:bg-orange-50 hover:text-[#ea580c] text-[11px] font-semibold text-[#555] transition-colors"
                    >
                      ₦{preset.toLocaleString()}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Live Rate, Network Fee & Net-Amount Preview */}
            {(hasPrices || activeAction === 'withdraw') && (
              <div className="bg-[#f9f9f9] border border-[#e2e2e2] rounded-xl p-3 space-y-1.5 text-xs">
                {activeAction === 'withdraw' && activeWithdrawNet ? (
                  <>
                    <div className="flex justify-between text-[#666]">
                      <span>Selected Network</span>
                      <span className="font-semibold text-[#1a1a1a]">{activeWithdrawNet.label}</span>
                    </div>
                    <div className="flex justify-between text-[#666]">
                      <span>Est. Network Fee</span>
                      <span className="font-semibold text-[#1a1a1a]">
                        ~{activeWithdrawNet.estimatedWithdrawFee} {selectedCoin.toUpperCase()}
                        {hasPrices && prices[selectedCoin]
                          ? ` (≈ ₦${Math.round(activeWithdrawNet.estimatedWithdrawFee * prices[selectedCoin]).toLocaleString()})`
                          : ''}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#666]">
                      <span>Est. Arrival Time</span>
                      <span className="font-semibold text-[#1a1a1a]">{activeWithdrawNet.estimatedArrival}</span>
                    </div>
                    {withdrawalLimits[selectedCoin] && (
                      <div className="flex justify-between text-[#666]">
                        <span>Withdrawal Limits</span>
                        <span className="font-semibold text-[#1a1a1a]">
                          Min {withdrawalLimits[selectedCoin].min}
                          {withdrawalLimits[selectedCoin].maxPerTx > 0 ? ` · Max ${withdrawalLimits[selectedCoin].maxPerTx}` : ''}
                          {withdrawalLimits[selectedCoin].dailyMax > 0 ? ` · Daily ${withdrawalLimits[selectedCoin].dailyMax}` : ''} {selectedCoin.toUpperCase()}
                        </span>
                      </div>
                    )}
                    {!withdrawalsEnabled && (
                      <p className="text-[11px] text-red-600 font-semibold">
                        Crypto withdrawals are temporarily paused by administrator.
                      </p>
                    )}
                    {tradeAmount && !isNaN(parseFloat(tradeAmount)) && parseFloat(tradeAmount) > 0 && (() => {
                      const qty = parseFloat(tradeAmount);
                      const netReceive = Math.max(0, qty - activeWithdrawNet.estimatedWithdrawFee);
                      const belowFee = qty <= activeWithdrawNet.estimatedWithdrawFee;
                      return (
                        <div className="pt-1.5 border-t border-[#e2e2e2] space-y-1">
                          <div className="flex justify-between">
                            <span className="text-[#666]">Est. Recipient Receives</span>
                            <span className={`font-bold ${belowFee ? 'text-red-600' : 'text-emerald-700'}`}>
                              {netReceive.toFixed(6)} {selectedCoin.toUpperCase()}
                            </span>
                          </div>
                          {belowFee && (
                            <p className="text-[11px] text-red-600 font-medium">
                              Amount must exceed the estimated {activeWithdrawNet.shortLabel} network fee ({activeWithdrawNet.estimatedWithdrawFee} {selectedCoin.toUpperCase()}).
                            </p>
                          )}
                        </div>
                      );
                    })()}
                  </>
                ) : hasPrices ? (
                  <>
                    <div className="flex justify-between text-[#666]">
                      <span>Applied Rate</span>
                      <span className="font-semibold text-[#1a1a1a]">
                        {activeAction === 'buy'
                          ? `1 ${selectedCoin.toUpperCase()} = ₦${Math.round(buyPrices[selectedCoin]).toLocaleString()}`
                          : activeAction === 'sell'
                          ? `1 ${selectedCoin.toUpperCase()} = ₦${Math.round(sellPrices[selectedCoin]).toLocaleString()}`
                          : `1 ${selectedCoin.toUpperCase()} = ${(prices[selectedCoin] / prices[swapToCoin]).toFixed(6)} ${swapToCoin.toUpperCase()}`}
                      </span>
                    </div>
                    {tradeAmount && !isNaN(parseFloat(tradeAmount)) && parseFloat(tradeAmount) > 0 && (
                      <div className="flex justify-between pt-1 border-t border-[#e2e2e2]">
                        <span className="text-[#666]">Estimated Output</span>
                        <span className="font-bold text-[#ea580c]">
                          {activeAction === 'buy' 
                            ? `${(parseFloat(tradeAmount) / buyPrices[selectedCoin]).toFixed(6)} ${selectedCoin.toUpperCase()}`
                            : activeAction === 'sell'
                              ? `₦${(parseFloat(tradeAmount) * sellPrices[selectedCoin]).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                              : `${((parseFloat(tradeAmount) * prices[selectedCoin]) / prices[swapToCoin]).toFixed(6)} ${swapToCoin.toUpperCase()}`
                          }
                        </span>
                      </div>
                    )}
                  </>
                ) : null}
              </div>
            )}

            <Button
              type="submit"
              disabled={
                actionLoading ||
                (activeAction !== 'withdraw' && (!hasPrices || pricesLoading)) ||
                (activeAction === 'withdraw' && (!withdrawalsEnabled || !withdrawAddressCheck.valid || !withdrawNetworkConfirmed))
              }
              className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98] capitalize"
            >
              {actionLoading ? 'Executing Trade...' : `Confirm ${activeAction} Order`}
            </Button>
          </form>
        </div>
      </div>

      {/* Recent Crypto Transactions */}
      <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-[#1a1a1a]">Recent Crypto Activity</h3>
            <p className="text-xs text-[#999]">Your latest crypto buys, sales, swaps, deposits, and on-chain transfers</p>
          </div>
        </div>
        {cryptoHistory.length === 0 ? (
          <p className="text-xs text-[#999] text-center py-6">No crypto transactions yet.</p>
        ) : (
          <div className="divide-y divide-[#f0f0f0]">
            {cryptoHistory.map((tx) => {
              const txNetwork = tx.metadata?.network || tx.provider?.network || tx.details?.network || null;
              const txSymbol = tx.crypto_details?.symbol || tx.metadata?.symbol || (tx.currency && tx.currency !== 'NGN' ? tx.currency : null);
              const txCryptoQty = Number(tx.crypto_details?.quantity);
              const txHash = tx.metadata?.txHash || tx.metadata?.txid || tx.provider?.txid || tx.details?.hash || null;
              const txAddr = tx.metadata?.address || tx.details?.address || null;
              const explorer = getExplorerLink({
                symbol: txSymbol,
                networkId: txNetwork,
                txHash,
                address: txAddr
              });
              const statusLabel =
                tx.status === 'completed'
                  ? 'Confirmed'
                  : tx.status === 'pending' || tx.status === 'processing'
                    ? 'Confirming on-chain'
                    : tx.status;

              const formattedAmount =
                Number.isFinite(txCryptoQty) && txCryptoQty > 0 && txSymbol && Number(tx.amount || 0) === 0
                  ? `${txCryptoQty} ${String(txSymbol).toUpperCase()}`
                  : tx.currency === 'NGN'
                    ? `₦${Number(tx.amount || 0).toLocaleString()}`
                    : `${Number(tx.amount || 0)} ${(tx.currency || '').toUpperCase()}`;

              return (
                <div key={tx.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="font-bold text-[#1a1a1a] capitalize">{(tx.type || 'crypto').replaceAll('_', ' ')}</p>
                      {txNetwork && (
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full bg-orange-50 text-[#ea580c] border border-orange-200">
                          {String(txNetwork)}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#888] font-mono truncate">{tx.reference || tx.id}</p>
                    {explorer && (
                      <a
                        href={explorer.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#ea580c] hover:underline pt-0.5"
                      >
                        <ExternalLink className="w-3 h-3" />
                        {explorer.label}
                      </a>
                    )}
                  </div>
                  <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1 shrink-0">
                    <p className="font-bold text-[#1a1a1a]">{formattedAmount}</p>
                    <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      tx.status === 'completed' ? 'bg-emerald-50 text-emerald-700' :
                      tx.status === 'failed' ? 'bg-red-50 text-red-700' :
                      'bg-amber-50 text-amber-700'
                    }`}>
                      {statusLabel}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <TransactionPinModal
        isOpen={pinModalOpen}
        onClose={closePinModal}
        onSuccess={handlePinSuccess}
        title={pinModalTitle}
        description={pinModalDescription}
      />

      <CryptoQrScannerModal
        open={qrScannerOpen}
        onClose={() => setQrScannerOpen(false)}
        onDetected={handleQrDetected}
      />
    </div>
  );
};
