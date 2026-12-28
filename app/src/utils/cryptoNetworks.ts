export type CryptoSymbol = 'btc' | 'eth' | 'usdt';

export interface CryptoNetworkOption {
  id: string;
  quidaxCode: string;
  label: string;
  shortLabel: string;
  badge: string;
  minDeposit: string;
  estimatedArrival: string;
  feeTier: string;
  addressPrefixHint: string;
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
      estimatedArrival: '~10–30 mins',
      feeTier: 'Standard',
      addressPrefixHint: 'Starts with bc1, 1, or 3',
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
      estimatedArrival: '~2–5 mins',
      feeTier: 'Medium–High',
      addressPrefixHint: 'Starts with 0x (42 chars)',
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
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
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
      estimatedArrival: '~1–3 mins',
      feeTier: 'Lowest',
      addressPrefixHint: 'Starts with T (34 chars)',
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
      estimatedArrival: '~1–3 mins',
      feeTier: 'Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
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
      estimatedArrival: '~3–5 mins',
      feeTier: 'Higher',
      addressPrefixHint: 'Starts with 0x (42 chars)',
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
      estimatedArrival: '~2–4 mins',
      feeTier: 'Very Low',
      addressPrefixHint: 'Starts with 0x (42 chars)',
      isEvm: true,
      isDefault: false
    }
  ]
};

const REGEX = {
  btc: /^(bc1[a-zA-HJ-NP-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/,
  trc20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  evm: /^0x[a-fA-F0-9]{40}$/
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
        : null;

  const expectedFamily = net.id === 'btc' ? 'btc' : net.id === 'trc20' ? 'trc20' : 'evm';
  const coinNetworks = getNetworksForCoin(symbol);

  if (detectedFamily === expectedFamily) {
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
