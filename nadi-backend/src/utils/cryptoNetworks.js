/**
 * Shared crypto network catalog & strict address-format validator.
 * Prevents users from depositing or withdrawing on incompatible networks.
 */

const SUPPORTED_CRYPTO_SYMBOLS = ['btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb'];

const CRYPTO_NETWORKS = {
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
      estimatedArrival: '~10–30 mins (1–3 confs)',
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
      badge: 'Low Fee',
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

function normalizeNetworkId(rawNetwork) {
  const n = String(rawNetwork || '').trim().toLowerCase();
  if (!n) return null;
  if (['btc', 'bitcoin', 'bitcoin mainnet'].includes(n)) return 'btc';
  if (['trc20', 'trc-20', 'tron', 'trx'].includes(n)) return 'trc20';
  if (['erc20', 'erc-20', 'eth', 'ethereum'].includes(n)) return 'erc20';
  if (['bep20', 'bep-20', 'bsc', 'bnb', 'binance smart chain', 'bnb smart chain'].includes(n)) return 'bep20';
  if (['polygon', 'matic', 'pol'].includes(n)) return 'polygon';
  if (['sol', 'solana', 'spl', 'solana mainnet'].includes(n)) return 'sol';
  return n;
}

function getSupportedNetworks(symbol) {
  const sym = String(symbol || '').trim().toLowerCase();
  return CRYPTO_NETWORKS[sym] || [];
}

function resolveNetwork(symbol, requestedNetwork) {
  const list = getSupportedNetworks(symbol);
  if (list.length === 0) return null;

  if (!requestedNetwork) {
    return list.find((n) => n.isDefault) || list[0];
  }

  const normalized = normalizeNetworkId(requestedNetwork);
  return list.find((n) => n.id === normalized || n.quidaxCode === normalized) || null;
}

function detectAddressFamily(address) {
  const trimmed = String(address || '').trim();
  if (!trimmed) return null;
  if (REGEX.evm.test(trimmed)) return 'evm';
  if (REGEX.trc20.test(trimmed)) return 'trc20';
  if (REGEX.btc.test(trimmed)) return 'btc';
  if (REGEX.sol.test(trimmed)) return 'sol';
  return null;
}

/**
 * Validate a withdrawal/destination address against the chosen coin + network.
 * Detects cross-network mistakes and suggests the matching network(s) for that coin.
 */
function validateCryptoAddress(symbol, networkId, address) {
  const trimmed = String(address || '').trim();
  const net = resolveNetwork(symbol, networkId);
  if (!net) {
    return {
      valid: false,
      mismatch: false,
      suggestedNetworks: [],
      isEvmSharedFormat: false,
      message: `Unsupported network "${networkId}" for ${String(symbol || '').toUpperCase()}.`
    };
  }

  if (!trimmed) {
    return {
      valid: false,
      mismatch: false,
      suggestedNetworks: [],
      isEvmSharedFormat: false,
      message: 'Please enter a recipient wallet address.'
    };
  }

  const detectedFamily = detectAddressFamily(trimmed);
  const expectedFamily =
    net.id === 'btc' ? 'btc' : net.id === 'trc20' ? 'trc20' : net.id === 'sol' ? 'sol' : 'evm';
  const coinNetworks = getSupportedNetworks(symbol);

  // Solana Base58 public keys can start with 1, 3, or T (overlapping legacy BTC/TRC20 prefixes),
  // so accept any 32-44 char Base58 key when Solana is selected unless it is clearly EVM (0x) or Bech32 (bc1).
  const isValidSolana =
    expectedFamily === 'sol' &&
    REGEX.sol.test(trimmed) &&
    !trimmed.startsWith('0x') &&
    !trimmed.toLowerCase().startsWith('bc1');

  if (detectedFamily === expectedFamily || isValidSolana) {
    return {
      valid: true,
      mismatch: false,
      suggestedNetworks: [],
      isEvmSharedFormat: expectedFamily === 'evm' && coinNetworks.filter((n) => n.isEvm).length > 1,
      message: `Valid ${net.label} address format.`
    };
  }

  if (detectedFamily && detectedFamily !== expectedFamily) {
    const suggested = coinNetworks
      .filter((n) => (detectedFamily === 'evm' ? n.isEvm : n.id === detectedFamily))
      .map((n) => n.id);

    const detectedName =
      detectedFamily === 'trc20'
        ? 'Tron (TRC20)'
        : detectedFamily === 'evm'
          ? 'EVM (0x — ERC20/BEP20/Polygon)'
          : detectedFamily === 'sol'
            ? 'Solana (SPL)'
            : 'Bitcoin (BTC)';

    return {
      valid: false,
      mismatch: true,
      suggestedNetworks: suggested,
      isEvmSharedFormat: false,
      message: `Network mismatch: this looks like a ${detectedName} address, not a ${net.label} address (${net.addressPrefixHint}).`
    };
  }

  return {
    valid: false,
    mismatch: false,
    suggestedNetworks: [],
    isEvmSharedFormat: false,
    message: `Invalid ${net.label} address format (${net.addressPrefixHint}).`
  };
}

module.exports = {
  SUPPORTED_CRYPTO_SYMBOLS,
  CRYPTO_NETWORKS,
  normalizeNetworkId,
  getSupportedNetworks,
  resolveNetwork,
  detectAddressFamily,
  validateCryptoAddress
};
