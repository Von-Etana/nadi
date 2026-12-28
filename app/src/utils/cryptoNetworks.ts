export type CryptoSymbol = 'btc' | 'eth' | 'usdt' | 'usdc' | 'sol' | 'bnb';

export interface CryptoCoinMeta {
  id: CryptoSymbol;
  symbol: string;
  name: string;
  decimals: number;
}

export const SUPPORTED_CRYPTO_COINS: CryptoCoinMeta[] = [
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', decimals: 8 },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', decimals: 6 },
  { id: 'usdt', symbol: 'USDT', name: 'Tether', decimals: 2 },
  { id: 'usdc', symbol: 'USDC', name: 'USD Coin', decimals: 2 },
  { id: 'sol', symbol: 'SOL', name: 'Solana', decimals: 4 },
  { id: 'bnb', symbol: 'BNB', name: 'BNB', decimals: 4 }
];

export interface CryptoNetworkOption {
  id: string;
  quidaxCode: string;
  label: string;
  shortLabel: string;
  badge: string;
  minDeposit: string;
  minWithdraw: number;
  estimatedWithdrawFee: number;
  estimatedArrival: string;
  feeTier: string;
  addressPrefixHint: string;
  explorerName: string;
  explorerTxBase: string;
  explorerAddressBase: string;
  isEvm: boolean;
  isDefault: boolean;
}

export const CRYPTO_NETWORKS: Record<CryptoSymbol, CryptoNetworkOption[]> = {
  btc: [
    {
      id: 'btc',
      quidaxCode: 'btc',
      label: 'Bitcoin Mainnet',
      shortLabel: 'BTC',
      badge: 'Native',
      minDeposit: '0.0001 BTC',
      minWithdraw: 0.0002,
      estimatedWithdrawFee: 0.00015,
      estimatedArrival: '~10–30 mins',
      feeTier: 'Standard',
      addressPrefixHint: 'Starts with bc1, 1, or 3',
      explorerName: 'Mempool.space',
      explorerTxBase: 'https://mempool.space/tx/',
      explorerAddressBase: 'https://mempool.space/address/',
      isEvm: false,
      isDefault: true
    }
  ],
  eth: [
    {
      id: 'erc20',
      quidaxCode: 'erc20',
      label: 'Ethereum (ERC20)',
      shortLabel: 'ERC20',
      badge: 'Default',
      minDeposit: '0.005 ETH',
      minWithdraw: 0.005,
      estimatedWithdrawFee: 0.0015,
      estimatedArrival: '~2–5 mins',
      feeTier: 'Medium–High',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'Etherscan',
      explorerTxBase: 'https://etherscan.io/tx/',
      explorerAddressBase: 'https://etherscan.io/address/',
      isEvm: true,
      isDefault: true
    },
    {
      id: 'bep20',
      quidaxCode: 'bep20',
      label: 'BNB Smart Chain (BEP20)',
      shortLabel: 'BEP20',
      badge: 'Low Fee',
      minDeposit: '0.005 ETH',
      minWithdraw: 0.002,
      estimatedWithdrawFee: 0.0002,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'BscScan',
      explorerTxBase: 'https://bscscan.com/tx/',
      explorerAddressBase: 'https://bscscan.com/address/',
      isEvm: true,
      isDefault: false
    }
  ],
  usdt: [
    {
      id: 'trc20',
      quidaxCode: 'trc20',
      label: 'Tron (TRC20)',
      shortLabel: 'TRC20',
      badge: 'Lowest Fee',
      minDeposit: '1.0 USDT',
      minWithdraw: 5,
      estimatedWithdrawFee: 1.0,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Lowest',
      addressPrefixHint: 'Starts with T (34 chars)',
      explorerName: 'Tronscan',
      explorerTxBase: 'https://tronscan.org/#/transaction/',
      explorerAddressBase: 'https://tronscan.org/#/address/',
      isEvm: false,
      isDefault: true
    },
    {
      id: 'bep20',
      quidaxCode: 'bep20',
      label: 'BNB Smart Chain (BEP20)',
      shortLabel: 'BEP20',
      badge: 'Fast & Cheap',
      minDeposit: '1.0 USDT',
      minWithdraw: 5,
      estimatedWithdrawFee: 0.3,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'BscScan',
      explorerTxBase: 'https://bscscan.com/tx/',
      explorerAddressBase: 'https://bscscan.com/address/',
      isEvm: true,
      isDefault: false
    },
    {
      id: 'erc20',
      quidaxCode: 'erc20',
      label: 'Ethereum (ERC20)',
      shortLabel: 'ERC20',
      badge: 'Widely Supported',
      minDeposit: '10.0 USDT',
      minWithdraw: 15,
      estimatedWithdrawFee: 5.0,
      estimatedArrival: '~3–5 mins',
      feeTier: 'Higher',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'Etherscan',
      explorerTxBase: 'https://etherscan.io/tx/',
      explorerAddressBase: 'https://etherscan.io/address/',
      isEvm: true,
      isDefault: false
    },
    {
      id: 'polygon',
      quidaxCode: 'polygon',
      label: 'Polygon (POS)',
      shortLabel: 'Polygon',
      badge: 'Very Low Fee',
      minDeposit: '1.0 USDT',
      minWithdraw: 5,
      estimatedWithdrawFee: 0.2,
      estimatedArrival: '~2–4 mins',
      feeTier: 'Very Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'Polygonscan',
      explorerTxBase: 'https://polygonscan.com/tx/',
      explorerAddressBase: 'https://polygonscan.com/address/',
      isEvm: true,
      isDefault: false
    }
  ],
  usdc: [
    {
      id: 'bep20',
      quidaxCode: 'bep20',
      label: 'BNB Smart Chain (BEP20)',
      shortLabel: 'BEP20',
      badge: 'Fast & Cheap',
      minDeposit: '1.0 USDC',
      minWithdraw: 5,
      estimatedWithdrawFee: 0.3,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'BscScan',
      explorerTxBase: 'https://bscscan.com/tx/',
      explorerAddressBase: 'https://bscscan.com/address/',
      isEvm: true,
      isDefault: true
    },
    {
      id: 'sol',
      quidaxCode: 'sol',
      label: 'Solana (SPL)',
      shortLabel: 'SOL',
      badge: 'Fastest',
      minDeposit: '1.0 USDC',
      minWithdraw: 5,
      estimatedWithdrawFee: 0.5,
      estimatedArrival: '~30 secs',
      feeTier: 'Very Low',
      addressPrefixHint: 'Base58 address (32–44 chars)',
      explorerName: 'Solscan',
      explorerTxBase: 'https://solscan.io/tx/',
      explorerAddressBase: 'https://solscan.io/account/',
      isEvm: false,
      isDefault: false
    },
    {
      id: 'erc20',
      quidaxCode: 'erc20',
      label: 'Ethereum (ERC20)',
      shortLabel: 'ERC20',
      badge: 'Widely Supported',
      minDeposit: '10.0 USDC',
      minWithdraw: 15,
      estimatedWithdrawFee: 5.0,
      estimatedArrival: '~3–5 mins',
      feeTier: 'Higher',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'Etherscan',
      explorerTxBase: 'https://etherscan.io/tx/',
      explorerAddressBase: 'https://etherscan.io/address/',
      isEvm: true,
      isDefault: false
    },
    {
      id: 'polygon',
      quidaxCode: 'polygon',
      label: 'Polygon (POS)',
      shortLabel: 'Polygon',
      badge: 'Very Low Fee',
      minDeposit: '1.0 USDC',
      minWithdraw: 5,
      estimatedWithdrawFee: 0.2,
      estimatedArrival: '~2–4 mins',
      feeTier: 'Very Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'Polygonscan',
      explorerTxBase: 'https://polygonscan.com/tx/',
      explorerAddressBase: 'https://polygonscan.com/address/',
      isEvm: true,
      isDefault: false
    },
    {
      id: 'trc20',
      quidaxCode: 'trc20',
      label: 'Tron (TRC20)',
      shortLabel: 'TRC20',
      badge: 'Low Fee',
      minDeposit: '1.0 USDC',
      minWithdraw: 5,
      estimatedWithdrawFee: 1.0,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with T (34 chars)',
      explorerName: 'Tronscan',
      explorerTxBase: 'https://tronscan.org/#/transaction/',
      explorerAddressBase: 'https://tronscan.org/#/address/',
      isEvm: false,
      isDefault: false
    }
  ],
  sol: [
    {
      id: 'sol',
      quidaxCode: 'sol',
      label: 'Solana Mainnet',
      shortLabel: 'SOL',
      badge: 'Native',
      minDeposit: '0.05 SOL',
      minWithdraw: 0.05,
      estimatedWithdrawFee: 0.01,
      estimatedArrival: '~30 secs',
      feeTier: 'Very Low',
      addressPrefixHint: 'Base58 address (32–44 chars)',
      explorerName: 'Solscan',
      explorerTxBase: 'https://solscan.io/tx/',
      explorerAddressBase: 'https://solscan.io/account/',
      isEvm: false,
      isDefault: true
    }
  ],
  bnb: [
    {
      id: 'bep20',
      quidaxCode: 'bep20',
      label: 'BNB Smart Chain (BEP20)',
      shortLabel: 'BEP20',
      badge: 'Native',
      minDeposit: '0.01 BNB',
      minWithdraw: 0.01,
      estimatedWithdrawFee: 0.0005,
      estimatedArrival: '~1–3 mins',
      feeTier: 'Very Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      explorerName: 'BscScan',
      explorerTxBase: 'https://bscscan.com/tx/',
      explorerAddressBase: 'https://bscscan.com/address/',
      isEvm: true,
      isDefault: true
    }
  ]
};

const REGEX = {
  btc: /^(bc1[a-zA-HJ-NP-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  trc20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  evm: /^0x[a-fA-F0-9]{40}$/,
  sol: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
};

export function getNetworksForCoin(symbol: string): CryptoNetworkOption[] {
  const key = symbol.toLowerCase() as CryptoSymbol;
  return CRYPTO_NETWORKS[key] || [];
}

export function getDefaultNetwork(symbol: string): CryptoNetworkOption {
  const list = getNetworksForCoin(symbol);
  return list.find((n) => n.isDefault) || list[0];
}

export function findNetworkOption(symbol: string, networkId?: string | null): CryptoNetworkOption | null {
  const list = getNetworksForCoin(symbol);
  if (!networkId) return list.find((n) => n.isDefault) || list[0] || null;
  const target = networkId.toLowerCase();
  return list.find((n) => n.id === target || n.quidaxCode === target) || null;
}

export interface AddressValidationResult {
  status: 'empty' | 'valid' | 'mismatch' | 'invalid';
  valid: boolean;
  mismatch: boolean;
  isEvmSharedFormat: boolean;
  suggestedNetworks: CryptoNetworkOption[];
  message: string;
}

export function validateCryptoAddressClient(
  symbol: string,
  networkId: string,
  address: string
): AddressValidationResult {
  const trimmed = address.trim();
  const net = findNetworkOption(symbol, networkId);
  if (!trimmed) {
    return {
      status: 'empty',
      valid: false,
      mismatch: false,
      isEvmSharedFormat: false,
      suggestedNetworks: [],
      message: ''
    };
  }
  if (!net) {
    return {
      status: 'invalid',
      valid: false,
      mismatch: false,
      isEvmSharedFormat: false,
      suggestedNetworks: [],
      message: 'Please select a supported network.'
    };
  }

  const detectedFamily = REGEX.evm.test(trimmed)
    ? 'evm'
    : REGEX.trc20.test(trimmed)
      ? 'trc20'
      : REGEX.btc.test(trimmed)
        ? 'btc'
        : REGEX.sol.test(trimmed)
          ? 'sol'
          : null;

  const expectedFamily =
    net.id === 'btc' ? 'btc' : net.id === 'trc20' ? 'trc20' : net.id === 'sol' ? 'sol' : 'evm';
  const coinNetworks = getNetworksForCoin(symbol);

  const isValidSolana =
    expectedFamily === 'sol' &&
    REGEX.sol.test(trimmed) &&
    !trimmed.startsWith('0x') &&
    !trimmed.toLowerCase().startsWith('bc1');

  if (detectedFamily === expectedFamily || isValidSolana) {
    return {
      status: 'valid',
      valid: true,
      mismatch: false,
      isEvmSharedFormat: expectedFamily === 'evm' && coinNetworks.filter((n) => n.isEvm).length > 1,
      suggestedNetworks: [],
      message: `Valid ${net.label} address format`
    };
  }

  if (detectedFamily && detectedFamily !== expectedFamily) {
    const suggested = coinNetworks.filter((n) =>
      detectedFamily === 'evm' ? n.isEvm : n.id === detectedFamily
    );
    const detectedLabel =
      detectedFamily === 'trc20'
        ? 'Tron (TRC20)'
        : detectedFamily === 'evm'
          ? 'EVM (0x — ERC20 / BEP20 / Polygon)'
          : detectedFamily === 'sol'
            ? 'Solana (SPL)'
            : 'Bitcoin (BTC)';

    return {
      status: 'mismatch',
      valid: false,
      mismatch: true,
      isEvmSharedFormat: false,
      suggestedNetworks: suggested,
      message: `Wrong network! This is a ${detectedLabel} address, not ${net.label}.`
    };
  }

  return {
    status: 'invalid',
    valid: false,
    mismatch: false,
    isEvmSharedFormat: false,
    suggestedNetworks: [],
    message: `Invalid ${net.label} address (${net.addressPrefixHint}).`
  };
}

/**
 * Parse a scanned crypto QR payload (e.g. "solana:HN7c...?amount=2", "bitcoin:bc1q...", "ethereum:0x...", or raw address).
 */
export function parseScannedCryptoQr(rawValue: string): {
  address: string;
  detectedCoin?: CryptoSymbol;
  detectedNetwork?: string;
  amount?: string;
} {
  const cleaned = String(rawValue || '').trim();
  const uriMatch = cleaned.match(/^([a-zA-Z0-9_-]+):([^?]+)(?:\?(.*))?$/);
  if (!uriMatch) {
    return { address: cleaned };
  }

  const scheme = uriMatch[1].toLowerCase();
  const addressPart = uriMatch[2].replace(/^\/\//, '').split('@')[0].trim();
  const query = new URLSearchParams(uriMatch[3] || '');
  const amount = query.get('amount') || undefined;

  let detectedCoin: CryptoSymbol | undefined;
  let detectedNetwork: string | undefined;

  if (scheme === 'bitcoin' || scheme === 'btc') {
    detectedCoin = 'btc';
    detectedNetwork = 'btc';
  } else if (scheme === 'ethereum' || scheme === 'eth') {
    detectedCoin = 'eth';
    detectedNetwork = 'erc20';
  } else if (scheme === 'solana' || scheme === 'sol') {
    detectedCoin = 'sol';
    detectedNetwork = 'sol';
  } else if (scheme === 'tron' || scheme === 'trx') {
    detectedNetwork = 'trc20';
  } else if (scheme === 'bnb' || scheme === 'bsc' || scheme === 'binance') {
    detectedCoin = 'bnb';
    detectedNetwork = 'bep20';
  }

  return {
    address: addressPart,
    detectedCoin,
    detectedNetwork,
    amount
  };
}

export function splitAddressForHighlight(address: string): { head: string; middle: string; tail: string } {
  const clean = address.trim();
  if (clean.length <= 14) {
    return { head: clean, middle: '', tail: '' };
  }
  return {
    head: clean.slice(0, 6),
    middle: clean.slice(6, -6),
    tail: clean.slice(-6)
  };
}

export function getExplorerLink(params: {
  symbol?: string | null;
  networkId?: string | null;
  txHash?: string | null;
  address?: string | null;
}): { url: string; label: string } | null {
  const sym = String(params.symbol || '').toLowerCase();
  const net = findNetworkOption(sym || 'usdt', params.networkId) || (sym ? getDefaultNetwork(sym) : null);
  if (!net) return null;

  const txHash = String(params.txHash || '').trim();
  if (txHash && txHash.length >= 24 && !txHash.startsWith('CRY-')) {
    return {
      url: `${net.explorerTxBase}${encodeURIComponent(txHash)}`,
      label: `View Tx on ${net.explorerName}`
    };
  }

  const addr = String(params.address || '').trim();
  if (addr && addr.length >= 26) {
    return {
      url: `${net.explorerAddressBase}${encodeURIComponent(addr)}`,
      label: `View on ${net.explorerName}`
    };
  }

  return null;
}
