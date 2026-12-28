import { useState, useEffect, useMemo } from 'react';
import { 
  ArrowDownLeft, 
  ArrowUpRight, 
  RefreshCw, 
  AlertCircle, 
  AlertTriangle,
  ArrowRightLeft,
  Check,
  ShieldCheck
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cryptoApi } from '@/services/api';
import { BitcoinIcon, EthereumIcon, TetherIcon } from '@/components/icons';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { CryptoDepositPanel } from '@/components/dashboard/CryptoDepositPanel';
import {
  findNetworkOption,
  getDefaultNetwork,
  getNetworksForCoin,
  validateCryptoAddressClient
} from '@/utils/cryptoNetworks';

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

  // Form states
  const [selectedCoin, setSelectedCoin] = useState('btc');
  const [tradeAmount, setTradeAmount] = useState('');
  const [swapToCoin, setSwapToCoin] = useState('usdt');
  const [withdrawNetwork, setWithdrawNetwork] = useState(() => getDefaultNetwork('btc').id);
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [withdrawNetworkConfirmed, setWithdrawNetworkConfirmed] = useState(false);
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

  useEffect(() => {
    void fetchCryptoData();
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
          network: withdrawNetwork,
          transactionPin
        });
      }

      if (response.data && response.data.success) {
        setSuccess(`Successfully completed ${activeAction} trade!`);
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
              <div className="space-y-3.5">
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
                              {net.badge}
                            </span>
                          </div>
                          <p className="text-[10px] text-[#666] truncate mt-0.5">{net.label}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Recipient Address Input + Live Format/Mismatch Guard */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#1a1a1a]">Withdrawal Address</label>
                    {activeWithdrawNet && (
                      <span className="text-[10px] text-[#777]">{activeWithdrawNet.addressPrefixHint}</span>
                    )}
                  </div>
                  <Input
                    type="text"
                    placeholder={
                      activeWithdrawNet?.id === 'trc20'
                        ? 'Paste Tron (TRC20) address starting with T...'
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
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        {withdrawAddressCheck.message}
                      </p>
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
