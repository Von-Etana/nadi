import { useState, useEffect } from 'react';
import { 
  ArrowDownLeft, 
  ArrowUpRight, 
  RefreshCw, 
  AlertCircle, 
  Copy, 
  ArrowRightLeft,
  Check
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cryptoApi } from '@/services/api';
import { BitcoinIcon, EthereumIcon, TetherIcon } from '@/components/icons';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';

const getDepositNetworkLabel = (asset: string, providerNetwork?: string | null) => {
  const normalized = String(providerNetwork || '').trim().toLowerCase();
  if (normalized && ![asset.toLowerCase(), 'btc', 'eth', 'usdt'].includes(normalized)) {
    return providerNetwork;
  }
  if (asset === 'btc') return 'Bitcoin Mainnet';
  if (asset === 'eth') return 'Ethereum (ERC20)';
  if (asset === 'usdt') return 'Tron (TRC20)';
  return providerNetwork || asset.toUpperCase();
};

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
  const [cryptoHistory, setCryptoHistory] = useState<any[]>([]);
  const hasPrices = ['btc','eth','usdt'].every(symbol => Number.isFinite(prices[symbol]) && prices[symbol]>0);
  // Wallet address state
  const [selectedWalletCoin, setSelectedWalletCoin] = useState('btc');
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletNetwork, setWalletNetwork] = useState<string | null>(null);
  const [walletMinDeposit, setWalletMinDeposit] = useState<string | null>(null);
  const [walletQrCodeUrl, setWalletQrCodeUrl] = useState<string | null>(null);
  const [walletAddressStatus, setWalletAddressStatus] = useState<'idle' | 'active' | 'pending' | 'error'>('idle');
  const [walletAddressMessage, setWalletAddressMessage] = useState<string | null>(null);
  const [addressLoading, setAddressLoading] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);

  // Form states
  const [selectedCoin, setSelectedCoin] = useState('btc');
  const [tradeAmount, setTradeAmount] = useState('');
  const [swapToCoin, setSwapToCoin] = useState('usdt');
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [actionLoading, setActionLoading] = useState(false);

  const cryptos = [
    { id: 'btc', name: 'Bitcoin', symbol: 'BTC', price: prices.btc, change: priceChanges.btc, balance: assets.find(a => a.symbol === 'btc')?.balance ?? initialCryptoBalance, lockedBalance: assets.find(a => a.symbol === 'btc')?.lockedBalance || 0 },
    { id: 'eth', name: 'Ethereum', symbol: 'ETH', price: prices.eth, change: priceChanges.eth, balance: assets.find(a => a.symbol === 'eth')?.balance || 0, lockedBalance: assets.find(a => a.symbol === 'eth')?.lockedBalance || 0 },
    { id: 'usdt', name: 'Tether', symbol: 'USDT', price: prices.usdt, change: priceChanges.usdt, balance: assets.find(a => a.symbol === 'usdt')?.balance || 0, lockedBalance: assets.find(a => a.symbol === 'usdt')?.lockedBalance || 0 },
  ];

  const fetchCryptoData = async () => {
    try {
      setPricesLoading(true);
      setError(null);
      
      // Fetch prices
      const priceRes = await cryptoApi.getPrices();
      if (!priceRes.data?.success || !priceRes.data.prices) throw new Error(priceRes.error || 'Live prices unavailable');
      const p = priceRes.data.prices;
      const values = Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, Number(p[symbol.toUpperCase()]?.ngn)]));
      if (!Object.values(values).every(value => Number.isFinite(value) && value>0)) throw new Error('Live prices unavailable');
      setPrices(values);
      setBuyPrices(Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, Number(p[symbol.toUpperCase()].buyPrice)])));
      setSellPrices(Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, Number(p[symbol.toUpperCase()].sellPrice)])));
      setUsdPrices(Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, p[symbol.toUpperCase()].usd ?? null])));
      setPriceSources(Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, p[symbol.toUpperCase()].source])));
      setPriceChanges(Object.fromEntries(['btc','eth','usdt'].map(symbol => [symbol, p[symbol.toUpperCase()].change24h ?? null])));
      setLastUpdated(priceRes.data.lastUpdated || new Date().toISOString());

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

  const fetchWalletAddress = async (coin: string, refresh = false) => {
    try {
      setAddressLoading(true);
      setWalletAddress(null);
      setWalletNetwork(null);
      setWalletMinDeposit(null);
      setWalletQrCodeUrl(null);
      setWalletAddressStatus('idle');
      setWalletAddressMessage(null);
      setCopiedAddress(false);

      const res = await cryptoApi.getWalletAddress(coin, refresh);
      if (res.data && res.data.success) {
        const address = typeof res.data.address === 'string' ? res.data.address : null;
        setWalletAddress(address);
        setWalletNetwork(res.data.network || null);
        setWalletMinDeposit(res.data.minDeposit || null);
        setWalletQrCodeUrl(res.data.qrCodeUrl || null);
        setWalletAddressStatus(address ? 'active' : (res.data.status === 'pending' ? 'pending' : 'error'));
        setWalletAddressMessage(res.data.message || (address ? 'Wallet address ready' : 'Wallet address is not ready yet.'));
      } else {
        setWalletAddressStatus('error');
        setWalletAddressMessage(res.error || 'Failed to generate address');
      }
    } catch (err: any) {
      console.error(err);
      setWalletAddressStatus('error');
      setWalletAddressMessage('Address unavailable. Please try again later.');
    } finally {
      setAddressLoading(false);
    }
  };

  useEffect(() => {
    void fetchCryptoData();
    const timer = setInterval(() => { void fetchCryptoData(); }, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    fetchWalletAddress(selectedWalletCoin);
  }, [selectedWalletCoin]);

  // Auto-poll while deposit address generation is pending
  useEffect(() => {
    if (walletAddressStatus !== 'pending') return;
    let attempts = 0;
    const interval = setInterval(() => {
      attempts += 1;
      if (attempts > 5) {
        clearInterval(interval);
        return;
      }
      fetchWalletAddress(selectedWalletCoin);
    }, 4000);
    return () => clearInterval(interval);
  }, [walletAddressStatus, selectedWalletCoin]);

  // Prevent swap from targeting the same coin when source coin changes
  useEffect(() => {
    if (selectedCoin === swapToCoin) {
      const alt = ['btc', 'eth', 'usdt'].find((c) => c !== selectedCoin);
      if (alt) setSwapToCoin(alt);
    }
  }, [selectedCoin, swapToCoin]);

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
          transactionPin
        });
      }

      if (response.data && response.data.success) {
        setSuccess(`Successfully completed ${activeAction} trade!`);
        setTradeAmount('');
        setWithdrawAddress('');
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
    if (!tradeAmount || parseFloat(tradeAmount) <= 0) {
      setError('Please enter a valid amount');
      return;
    }
    if (activeAction === 'withdraw' && !withdrawAddress.trim()) {
      setError('Enter a withdrawal address');
      return;
    }
    await requestPin(executeTrade, {
      title: `Authorize Crypto ${activeAction.toUpperCase()}`,
      description: `Enter your 4-digit PIN to confirm this ${activeAction} order`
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
        <button 
          onClick={fetchCryptoData}
          disabled={pricesLoading}
          className="p-2 rounded-xl hover:bg-[#e2e2e2]/60 text-[#666] transition-colors"
          title="Refresh Prices"
        >
          <RefreshCw className={`w-5 h-5 ${pricesLoading ? 'animate-spin' : ''}`} />
        </button>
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
          <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
            <div>
              <h3 className="text-base font-bold text-[#1a1a1a]">Receive Cryptocurrency</h3>
              <p className="text-xs text-[#999]">Generate instant wallet addresses for direct deposits</p>
            </div>
            
            <div className="flex gap-2">
              {cryptos.map((coin) => (
                <button
                  key={coin.id}
                  onClick={() => setSelectedWalletCoin(coin.id)}
                  className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                    selectedWalletCoin === coin.id
                      ? 'bg-[#ea580c] text-white'
                      : 'bg-[#f5f5f5] text-[#666] hover:bg-[#e2e2e2]'
                  }`}
                >
                  {coin.symbol}
                </button>
              ))}
            </div>

            <div className="bg-[#fcfcfc] border border-[#e2e2e2] rounded-2xl p-5 text-center space-y-4">
              {addressLoading ? (
                <div className="flex flex-col items-center gap-2 py-6">
                  <RefreshCw className="w-7 h-7 text-[#ea580c] animate-spin" />
                  <p className="text-xs text-[#666] font-medium">Generating deposit address...</p>
                </div>
              ) : walletAddressStatus === 'active' && walletAddress ? (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#1a1a1a] uppercase tracking-wide">{selectedWalletCoin} Deposit Address</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 bg-orange-100 text-orange-700 rounded-full">
                      Network: {getDepositNetworkLabel(selectedWalletCoin, walletNetwork)}
                    </span>
                  </div>

                  {/* QR Code */}
                  {walletQrCodeUrl && (
                    <div className="flex justify-center my-1">
                      <div className="p-2 bg-white rounded-xl border border-[#e2e2e2] shadow-sm">
                        <img src={walletQrCodeUrl} alt="Deposit QR Code" className="w-36 h-36 object-contain" />
                      </div>
                    </div>
                  )}

                  <div className="bg-[#f5f5f5] p-3 rounded-xl border border-[#e2e2e2] break-all font-mono text-[11px] text-[#1a1a1a] select-all font-semibold">
                    {walletAddress}
                  </div>

                  {walletMinDeposit && (
                    <p className="text-[10px] text-[#888]">Minimum Deposit: <strong className="text-[#333]">{walletMinDeposit}</strong></p>
                  )}

                  <div className="flex gap-2 justify-center pt-1">
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(walletAddress);
                        setCopiedAddress(true);
                        setTimeout(() => setCopiedAddress(false), 2500);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 bg-[#ea580c] hover:bg-[#c2410c] text-white text-xs font-bold rounded-xl transition-all shadow-sm active:scale-[0.98]"
                    >
                      {copiedAddress ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      {copiedAddress ? 'Address Copied!' : 'Copy Address'}
                    </button>

                    <button
                      onClick={() => fetchWalletAddress(selectedWalletCoin, true)}
                      title="Re-generate / Refresh Address"
                      className="p-2.5 bg-white border border-[#e2e2e2] hover:border-[#ea580c] text-[#666] hover:text-[#ea580c] rounded-xl transition-all"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ) : walletAddressStatus === 'pending' ? (
                <div className="space-y-3 py-4">
                  <AlertCircle className="w-7 h-7 text-orange-500 mx-auto animate-pulse" />
                  <div>
                    <p className="text-xs font-bold text-[#1a1a1a]">Address Generation Pending</p>
                    <p className="text-[11px] text-[#666] mt-1">
                      {walletAddressMessage || 'The crypto gateway is creating your deposit address. Please check back shortly.'}
                    </p>
                  </div>
                  <button
                    onClick={() => fetchWalletAddress(selectedWalletCoin)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#f5f5f5] hover:bg-[#e2e2e2] text-[#1a1a1a] text-xs font-bold rounded-xl transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Check Status
                  </button>
                </div>
              ) : (
                <div className="space-y-3 py-4">
                  <AlertCircle className="w-7 h-7 text-red-500 mx-auto" />
                  <p className="text-xs text-red-500 font-semibold">
                    {walletAddressMessage || 'Failed to load deposit address.'}
                  </p>
                  <button
                    onClick={() => fetchWalletAddress(selectedWalletCoin, true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#f5f5f5] hover:bg-[#e2e2e2] text-[#1a1a1a] text-xs font-bold rounded-xl transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry Generation
                  </button>
                </div>
              )}
            </div>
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
            {/* Cryptocurrency Selection */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[#1a1a1a]">Select Coin</label>
              <div className="grid grid-cols-3 gap-2">
                {cryptos.map((coin) => (
                  <button
                    key={coin.id}
                    type="button"
                    onClick={() => setSelectedCoin(coin.id)}
                    className={`p-3 border rounded-xl transition-all text-center flex flex-col items-center justify-center ${
                      selectedCoin === coin.id
                        ? 'border-[#ea580c] bg-[#ea580c]/5 shadow-sm'
                        : 'border-[#e2e2e2] hover:border-[#ea580c] bg-white'
                    }`}
                  >
                    <div className="mb-1">{getCryptoSvgIcon(coin.symbol, "w-6 h-6")}</div>
                    <p className="font-extrabold text-sm text-[#1a1a1a]">{coin.symbol}</p>
                    <p className="text-[10px] text-[#999] truncate">{coin.name}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* If SWAP, select destination coin */}
            {activeAction === 'swap' && (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[#1a1a1a]">Swap To</label>
                <div className="grid grid-cols-3 gap-2">
                  {cryptos.map((coin) => (
                    <button
                      key={coin.id}
                      type="button"
                      disabled={selectedCoin === coin.id}
                      onClick={() => setSwapToCoin(coin.id)}
                      className={`p-3 border rounded-xl transition-all text-center flex flex-col items-center justify-center ${
                        selectedCoin === coin.id ? 'opacity-40 cursor-not-allowed border-[#e2e2e2]' :
                        swapToCoin === coin.id
                          ? 'border-[#ea580c] bg-[#ea580c]/5 shadow-sm'
                          : 'border-[#e2e2e2] hover:border-[#ea580c] bg-white'
                      }`}
                    >
                      <div className="mb-1">{getCryptoSvgIcon(coin.symbol, "w-6 h-6")}</div>
                      <p className="font-extrabold text-sm text-[#1a1a1a]">{coin.symbol}</p>
                      <p className="text-[10px] text-[#999] truncate">{coin.name}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeAction === 'withdraw' && (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[#1a1a1a]">Withdrawal Address</label>
                <Input
                  type="text"
                  placeholder="Paste external wallet address"
                  value={withdrawAddress}
                  onChange={(e) => setWithdrawAddress(e.target.value)}
                  className="h-12 rounded-xl border-[#e2e2e2] font-mono text-xs"
                  required
                />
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

            {/* Live Rate & Estimated Value display */}
            {hasPrices && (
              <div className="bg-[#f9f9f9] border border-[#e2e2e2] rounded-xl p-3 space-y-1.5 text-xs">
                <div className="flex justify-between text-[#666]">
                  <span>Applied Rate</span>
                  <span className="font-semibold text-[#1a1a1a]">
                    {activeAction === 'buy'
                      ? `1 ${selectedCoin.toUpperCase()} = ₦${Math.round(buyPrices[selectedCoin]).toLocaleString()}`
                      : activeAction === 'sell'
                      ? `1 ${selectedCoin.toUpperCase()} = ₦${Math.round(sellPrices[selectedCoin]).toLocaleString()}`
                      : activeAction === 'swap'
                      ? `1 ${selectedCoin.toUpperCase()} = ${(prices[selectedCoin] / prices[swapToCoin]).toFixed(6)} ${swapToCoin.toUpperCase()}`
                      : `Network: ${selectedCoin.toUpperCase()}`}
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
                          : activeAction === 'swap'
                            ? `${((parseFloat(tradeAmount) * prices[selectedCoin]) / prices[swapToCoin]).toFixed(6)} ${swapToCoin.toUpperCase()}`
                            : `${parseFloat(tradeAmount).toFixed(6)} ${selectedCoin.toUpperCase()}`
                      }
                    </span>
                  </div>
                )}
              </div>
            )}

            <Button
              type="submit"
              disabled={actionLoading || (activeAction !== 'withdraw' && (!hasPrices || pricesLoading))}
              className="w-full h-12 rounded-xl bg-gradient-primary text-white font-bold transition-all active:scale-[0.98] capitalize"
            >
              {actionLoading ? 'Executing Trade...' : `Confirm ${activeAction} Order`}
            </Button>
          </form>
        </div>
      </div>

      {/* Recent Crypto Transactions */}
      <div className="bg-white rounded-3xl p-6 border border-[#e2e2e2]/60 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-[#1a1a1a]">Recent Crypto Activity</h3>
            <p className="text-xs text-[#999]">Your latest crypto buys, sales, swaps, deposits, and withdrawals</p>
          </div>
        </div>
        {cryptoHistory.length === 0 ? (
          <p className="text-xs text-[#999] text-center py-6">No crypto transactions yet.</p>
        ) : (
          <div className="divide-y divide-[#f0f0f0]">
            {cryptoHistory.map((tx) => (
              <div key={tx.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                <div>
                  <p className="font-bold text-[#1a1a1a] capitalize">{(tx.type || 'crypto').replaceAll('_', ' ')}</p>
                  <p className="text-[11px] text-[#888] font-mono">{tx.reference || tx.id}</p>
                </div>
                <div className="text-right">
                  <p className="font-bold text-[#1a1a1a]">
                    {tx.currency === 'NGN' ? `₦${Number(tx.amount || 0).toLocaleString()}` : `${Number(tx.amount || 0)} ${(tx.currency || '').toUpperCase()}`}
                  </p>
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    tx.status === 'completed' ? 'bg-emerald-50 text-emerald-700' :
                    tx.status === 'failed' ? 'bg-red-50 text-red-700' :
                    'bg-amber-50 text-amber-700'
                  }`}>
                    {tx.status}
                  </span>
                </div>
              </div>
            ))}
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
    </div>
  );
};
