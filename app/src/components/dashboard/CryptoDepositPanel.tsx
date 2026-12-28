import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Clock,
  Copy,
  RefreshCw,
  Share2,
  ShieldAlert
} from 'lucide-react';
import { cryptoApi } from '@/services/api';
import {
  BitcoinIcon,
  EthereumIcon,
  TetherIcon,
  UsdcIcon,
  SolanaIcon,
  BnbIcon
} from '@/components/icons';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  type CryptoSymbol,
  SUPPORTED_CRYPTO_COINS,
  findNetworkOption,
  getDefaultNetwork,
  getNetworksForCoin,
  splitAddressForHighlight
} from '@/utils/cryptoNetworks';
import { toast } from 'sonner';

interface CryptoDepositPanelProps {
  variant?: 'light' | 'dark';
  initialCoin?: CryptoSymbol;
  onCoinChange?: (coin: CryptoSymbol) => void;
}

const renderCoinIcon = (symbol: CryptoSymbol, className = 'w-5 h-5') => {
  switch (symbol) {
    case 'btc':
      return <BitcoinIcon className={className} />;
    case 'eth':
      return <EthereumIcon className={className} />;
    case 'usdt':
      return <TetherIcon className={className} />;
    case 'usdc':
      return <UsdcIcon className={className} />;
    case 'sol':
      return <SolanaIcon className={className} />;
    case 'bnb':
      return <BnbIcon className={className} />;
  }
};

export const CryptoDepositPanel = ({
  variant = 'light',
  initialCoin = 'usdt',
  onCoinChange
}: CryptoDepositPanelProps) => {
  const isDark = variant === 'dark';

  const [selectedCoin, setSelectedCoin] = useState<CryptoSymbol>(initialCoin);
  const [selectedNetwork, setSelectedNetwork] = useState<string>(() => getDefaultNetwork(initialCoin).id);

  const [address, setAddress] = useState<string | null>(null);
  const [qrCodeUrl, setQrCodeUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'active' | 'pending' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'address' | 'bundle' | null>(null);

  const availableNetworks = getNetworksForCoin(selectedCoin);
  const activeNetwork = findNetworkOption(selectedCoin, selectedNetwork) || availableNetworks[0];

  const handleSelectCoin = (coin: CryptoSymbol) => {
    setSelectedCoin(coin);
    setSelectedNetwork(getDefaultNetwork(coin).id);
    onCoinChange?.(coin);
  };

  const fetchAddress = async (coin: CryptoSymbol, networkId: string, forceRefresh = false) => {
    try {
      setLoading(true);
      setAddress(null);
      setQrCodeUrl(null);
      setMessage(null);
      setStatus('idle');

      const res = await cryptoApi.getWalletAddress(coin, { network: networkId, refresh: forceRefresh });
      if (res.data?.success && res.data.address) {
        setAddress(res.data.address);
        setQrCodeUrl(res.data.qrCodeUrl || null);
        setStatus('active');
        setMessage(res.data.message || null);
      } else if (res.data?.success && res.data.status === 'pending') {
        setStatus('pending');
        setMessage(res.data.message || 'Address generation is pending. Please check again in a moment.');
      } else {
        setStatus('error');
        setMessage(res.error || res.data?.message || 'Deposit address is unavailable for this network.');
      }
    } catch (err: any) {
      setStatus('error');
      setMessage(err?.message || 'Failed to load deposit address.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchAddress(selectedCoin, selectedNetwork, false);
  }, [selectedCoin, selectedNetwork]);

  const handleCopy = (mode: 'address' | 'bundle') => {
    if (!address || !activeNetwork) return;
    const textToCopy =
      mode === 'bundle'
        ? `${selectedCoin.toUpperCase()} (${activeNetwork.label})\nAddress: ${address}\nMin Deposit: ${activeNetwork.minDeposit}`
        : address;
    void navigator.clipboard.writeText(textToCopy);
    setCopiedMode(mode);
    toast.success(
      mode === 'bundle'
        ? `Copied ${selectedCoin.toUpperCase()} address + ${activeNetwork.shortLabel} network!`
        : `${selectedCoin.toUpperCase()} (${activeNetwork.shortLabel}) address copied!`
    );
    setTimeout(() => setCopiedMode(null), 2500);
  };

  const highlighted = address ? splitAddressForHighlight(address) : null;

  return (
    <div className="space-y-4 text-left">
      {/* Step 1: Select Coin (Dropdown) */}
      <div className="space-y-1.5">
        <p className={`text-[11px] font-bold uppercase tracking-wider ${isDark ? 'text-white/60' : 'text-[#666]'}`}>
          1. Select Cryptocurrency
        </p>
        <Select value={selectedCoin} onValueChange={(val) => handleSelectCoin(val as CryptoSymbol)}>
          <SelectTrigger
            className={`w-full h-11 rounded-xl text-xs font-semibold ${
              isDark
                ? 'bg-white/10 border-white/20 text-white hover:bg-white/15'
                : 'bg-[#fafafa] border-[#e2e2e2] text-[#1a1a1a] hover:border-[#ea580c]'
            }`}
          >
            <SelectValue placeholder="Choose cryptocurrency" />
          </SelectTrigger>
          <SelectContent position="popper" className="rounded-xl">
            {SUPPORTED_CRYPTO_COINS.map((coin) => (
              <SelectItem key={coin.id} value={coin.id} className="py-2 cursor-pointer">
                <span className="inline-flex items-center gap-2">
                  {renderCoinIcon(coin.id, 'w-5 h-5 shrink-0')}
                  <span className="font-bold">{coin.symbol}</span>
                  <span className="text-muted-foreground text-xs">— {coin.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Step 2: Select Network */}
      <div className="space-y-1.5">
        <p className={`text-[11px] font-bold uppercase tracking-wider ${isDark ? 'text-white/60' : 'text-[#666]'}`}>
          2. Choose Deposit Network
        </p>
        <div className={`grid gap-2 ${availableNetworks.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {availableNetworks.map((net) => {
            const active = selectedNetwork === net.id;
            return (
              <button
                key={net.id}
                type="button"
                onClick={() => setSelectedNetwork(net.id)}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  active
                    ? isDark
                      ? 'border-[#ea580c] bg-[#ea580c]/20 text-white'
                      : 'border-[#ea580c] bg-orange-50 text-[#1a1a1a] ring-1 ring-[#ea580c]'
                    : isDark
                      ? 'border-white/15 bg-white/5 text-white/80 hover:border-white/30'
                      : 'border-[#e2e2e2] bg-white text-[#333] hover:border-[#ea580c]/50'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-extrabold">{net.shortLabel}</span>
                  <span
                    className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                      active
                        ? 'bg-[#ea580c] text-white'
                        : isDark
                          ? 'bg-white/10 text-white/70'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {net.badge}
                  </span>
                </div>
                <p className={`text-[10px] mt-0.5 truncate ${isDark ? 'text-white/60' : 'text-[#666]'}`}>
                  {net.label}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Prominent Anti-Wrong-Network Guard Banner */}
      {activeNetwork && (
        <div
          className={`rounded-xl p-3 border flex items-start gap-2.5 text-xs ${
            isDark
              ? 'bg-amber-500/15 border-amber-400/30 text-amber-100'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <ShieldAlert className={`w-4 h-4 shrink-0 mt-0.5 ${isDark ? 'text-amber-300' : 'text-amber-600'}`} />
          <p className="leading-relaxed text-[11px]">
            Send <strong>ONLY {selectedCoin.toUpperCase()}</strong> via{' '}
            <strong className="underline">{activeNetwork.label}</strong> to this address. Sending any other coin or
            using a different network will result in permanent loss of funds.
          </p>
        </div>
      )}

      {/* Address & QR Display */}
      <div
        className={`rounded-2xl p-4 border text-center space-y-3.5 ${
          isDark
            ? 'bg-white/5 border-white/10'
            : 'bg-[#fcfcfc] border-[#e2e2e2]'
        }`}
      >
        {loading ? (
          <div className="flex flex-col items-center gap-2 py-6">
            <RefreshCw className="w-6 h-6 text-[#ea580c] animate-spin" />
            <p className={`text-xs font-medium ${isDark ? 'text-white/70' : 'text-[#666]'}`}>
              Loading {selectedCoin.toUpperCase()} ({activeNetwork?.shortLabel}) address...
            </p>
          </div>
        ) : status === 'active' && address && activeNetwork ? (
          <>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className={`text-[11px] font-bold uppercase tracking-wide ${isDark ? 'text-white' : 'text-[#1a1a1a]'}`}>
                {selectedCoin.toUpperCase()} Deposit Address
              </span>
              <span className="text-[10px] font-bold px-2.5 py-0.5 bg-[#ea580c] text-white rounded-full">
                {activeNetwork.label}
              </span>
            </div>

            {qrCodeUrl && (
              <div className="flex flex-col items-center gap-1.5">
                <div className="p-2 bg-white rounded-xl border border-[#e2e2e2] shadow-sm">
                  <img src={qrCodeUrl} alt={`${selectedCoin.toUpperCase()} ${activeNetwork.shortLabel} QR`} className="w-36 h-36 object-contain" />
                </div>
                <span className={`text-[10px] font-semibold ${isDark ? 'text-white/60' : 'text-[#777]'}`}>
                  Scan for {selectedCoin.toUpperCase()} · {activeNetwork.shortLabel} only
                </span>
              </div>
            )}

            {/* Address with highlighted first 6 & last 6 characters */}
            <div
              className={`p-3 rounded-xl border break-all font-mono text-xs select-all ${
                isDark
                  ? 'bg-black/40 border-white/15 text-white/75'
                  : 'bg-[#f5f5f5] border-[#e2e2e2] text-[#555]'
              }`}
            >
              {highlighted && (
                <>
                  <span className={`font-black ${isDark ? 'text-orange-400' : 'text-[#ea580c]'}`}>{highlighted.head}</span>
                  <span>{highlighted.middle}</span>
                  <span className={`font-black ${isDark ? 'text-orange-400' : 'text-[#ea580c]'}`}>{highlighted.tail}</span>
                </>
              )}
            </div>

            <div className={`flex flex-wrap items-center justify-between gap-2 text-[10px] px-1 ${isDark ? 'text-white/60' : 'text-[#777]'}`}>
              <span>
                Min Deposit: <strong className={isDark ? 'text-white' : 'text-[#1a1a1a]'}>{activeNetwork.minDeposit}</strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {activeNetwork.estimatedArrival}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleCopy('address')}
                className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 bg-[#ea580c] hover:bg-[#c2410c] text-white text-xs font-bold rounded-xl transition-all shadow-sm active:scale-[0.98]"
              >
                {copiedMode === 'address' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedMode === 'address' ? 'Address Copied!' : 'Copy Address'}
              </button>
              <button
                type="button"
                onClick={() => handleCopy('bundle')}
                className={`inline-flex items-center justify-center gap-1.5 py-2.5 px-3 text-xs font-bold rounded-xl border transition-all active:scale-[0.98] ${
                  isDark
                    ? 'bg-white/10 border-white/20 text-white hover:bg-white/15'
                    : 'bg-white border-[#e2e2e2] text-[#1a1a1a] hover:border-[#ea580c]'
                }`}
              >
                {copiedMode === 'bundle' ? <Check className="w-4 h-4 text-emerald-500" /> : <Share2 className="w-4 h-4" />}
                {copiedMode === 'bundle' ? 'Copied with Network!' : 'Copy + Network'}
              </button>
            </div>
          </>
        ) : status === 'pending' ? (
          <div className="space-y-3 py-4">
            <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto animate-pulse" />
            <div>
              <p className={`text-xs font-bold ${isDark ? 'text-white' : 'text-[#1a1a1a]'}`}>
                Generating {activeNetwork?.shortLabel} Address
              </p>
              <p className={`text-[11px] mt-1 ${isDark ? 'text-white/60' : 'text-[#666]'}`}>
                {message || 'Your network deposit address is being finalized. Check status in a few seconds.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchAddress(selectedCoin, selectedNetwork, false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#ea580c] text-white text-xs font-bold rounded-xl"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Check Status
            </button>
          </div>
        ) : (
          <div className="space-y-3 py-4">
            <AlertCircle className="w-7 h-7 text-red-500 mx-auto" />
            <p className="text-xs text-red-500 font-semibold">
              {message || 'Deposit address is unavailable for this network.'}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => void fetchAddress(selectedCoin, selectedNetwork, true)}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl ${
                  isDark ? 'bg-white/10 text-white hover:bg-white/20' : 'bg-[#f5f5f5] hover:bg-[#e2e2e2] text-[#1a1a1a]'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
              {availableNetworks.length > 1 && selectedNetwork !== getDefaultNetwork(selectedCoin).id && (
                <button
                  type="button"
                  onClick={() => setSelectedNetwork(getDefaultNetwork(selectedCoin).id)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#ea580c] text-white text-xs font-bold rounded-xl"
                >
                  Use {getDefaultNetwork(selectedCoin).shortLabel}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
