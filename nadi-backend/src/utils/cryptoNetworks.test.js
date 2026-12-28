const {
  getSupportedNetworks,
  resolveNetwork,
  validateCryptoAddress
} = require('./cryptoNetworks');

describe('cryptoNetworks registry & address validation', () => {
  test('returns supported networks and resolves defaults per coin', () => {
    expect(getSupportedNetworks('usdt').map((n) => n.id)).toEqual(['trc20', 'bep20', 'erc20', 'polygon']);
    expect(resolveNetwork('usdt').id).toBe('trc20');
    expect(resolveNetwork('eth').id).toBe('erc20');
    expect(resolveNetwork('btc').id).toBe('btc');
    expect(resolveNetwork('usdt', 'BEP-20').id).toBe('bep20');
    expect(resolveNetwork('btc', 'erc20')).toBeNull();
  });

  test('validates valid BTC, TRC20, and EVM addresses', () => {
    expect(validateCryptoAddress('btc', 'btc', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4').valid).toBe(true);
    expect(validateCryptoAddress('btc', 'btc', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').valid).toBe(true);
    expect(validateCryptoAddress('usdt', 'trc20', 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL').valid).toBe(true);

    const evmRes = validateCryptoAddress('usdt', 'bep20', '0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
    expect(evmRes.valid).toBe(true);
    expect(evmRes.isEvmSharedFormat).toBe(true);
  });

  test('detects cross-network mismatch and suggests matching networks', () => {
    const evmOnTrc20 = validateCryptoAddress('usdt', 'trc20', '0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
    expect(evmOnTrc20.valid).toBe(false);
    expect(evmOnTrc20.mismatch).toBe(true);
    expect(evmOnTrc20.suggestedNetworks).toEqual(['bep20', 'erc20', 'polygon']);

    const trc20OnErc20 = validateCryptoAddress('usdt', 'erc20', 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL');
    expect(trc20OnErc20.valid).toBe(false);
    expect(trc20OnErc20.mismatch).toBe(true);
    expect(trc20OnErc20.suggestedNetworks).toEqual(['trc20']);

    const btcOnEth = validateCryptoAddress('eth', 'erc20', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
    expect(btcOnEth.valid).toBe(false);
    expect(btcOnEth.mismatch).toBe(true);
    expect(btcOnEth.suggestedNetworks).toEqual([]);
  });

  test('supports USDC, Solana (SOL), and BNB networks & addresses', () => {
    expect(getSupportedNetworks('usdc').map((n) => n.id)).toEqual(['bep20', 'sol', 'erc20', 'polygon', 'trc20']);
    expect(resolveNetwork('usdc').id).toBe('bep20');
    expect(resolveNetwork('sol').id).toBe('sol');
    expect(resolveNetwork('bnb').id).toBe('bep20');

    // Valid Solana & BNB addresses
    expect(validateCryptoAddress('sol', 'sol', 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH').valid).toBe(true);
    expect(validateCryptoAddress('usdc', 'sol', 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH').valid).toBe(true);
    expect(validateCryptoAddress('bnb', 'bep20', '0x71C7656EC7ab88b098defB751B7401B5f6d8976F').valid).toBe(true);

    // Mismatch detection: EVM address pasted into SOL or USDC-SOL
    const evmOnSol = validateCryptoAddress('usdc', 'sol', '0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
    expect(evmOnSol.valid).toBe(false);
    expect(evmOnSol.mismatch).toBe(true);
    expect(evmOnSol.suggestedNetworks).toEqual(['bep20', 'erc20', 'polygon']);

    // Mismatch detection: Solana address pasted into BNB (BEP20)
    const solOnBnb = validateCryptoAddress('bnb', 'bep20', 'HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH');
    expect(solOnBnb.valid).toBe(false);
    expect(solOnBnb.mismatch).toBe(true);
  });

  test('rejects malformed addresses', () => {
    const bad = validateCryptoAddress('usdt', 'trc20', 'not-a-valid-address');
    expect(bad.valid).toBe(false);
    expect(bad.mismatch).toBe(false);
  });
});
