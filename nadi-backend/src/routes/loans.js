const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');

const { auth } = require('../middleware/auth');
const logger = require('../utils/logger');
const supabase = require('../utils/supabase');
const { createNotification } = require('../services/notification');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { getCryptoSettings, getResolvedMarketRates } = require('../services/cryptoPricing');
const {
  getLoanSettings,
  shouldAutoApproveLoan,
  computeLoanQuote,
  enrichLoanWithLiveMetrics
} = require('../services/loanMonitor');

function generateReference(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

function balanceMap(list = []) {
  const result = { btc: 0, eth: 0, usdt: 0 };
  for (const entry of Array.isArray(list) ? list : []) {
    const sym = String(entry?.symbol || '').toLowerCase();
    if (sym in result) {
      result[sym] = Number(entry?.balance || 0);
    }
  }
  return result;
}

// @route   GET /api/v1/loans/config
// @desc    Get active loan settings, live collateral rates, and user's available/locked crypto balances
// @access  Private
router.get('/config', auth, async (req, res) => {
  try {
    const [settings, cryptoSettings, walletRes] = await Promise.all([
      getLoanSettings(),
      getCryptoSettings(),
      supabase
        .from('wallets')
        .select('naira_balance, crypto_balances, locked_crypto_balances')
        .eq('user_id', req.user.id)
        .maybeSingle()
    ]);

    if (walletRes.error) throw walletRes.error;

    const { baseRates, sources, lastUpdated } = await getResolvedMarketRates(cryptoSettings);
    const available = balanceMap(walletRes.data?.crypto_balances);
    const locked = balanceMap(walletRes.data?.locked_crypto_balances);

    res.json({
      success: true,
      config: settings,
      prices: baseRates,
      priceSources: sources,
      lastUpdated,
      wallet: {
        nairaBalance: Number(walletRes.data?.naira_balance || 0),
        availableCrypto: available,
        lockedCrypto: locked
      }
    });
  } catch (error) {
    logger.error('Get loan config error:', error);
    res.status(503).json({
      success: false,
      message: error.message || 'Loan configuration temporarily unavailable'
    });
  }
});

// @route   POST /api/v1/loans/quote
// @desc    Calculate a non-binding crypto loan quote
// @access  Private
router.post(
  '/quote',
  auth,
  [
    body('collateralSymbol').isIn(['btc', 'eth', 'usdt', 'BTC', 'ETH', 'USDT']).withMessage('Unsupported collateral asset'),
    body('collateralAmount').isFloat({ gt: 0 }).withMessage('Collateral amount must be greater than zero'),
    body('tenureDays').isInt({ gt: 0 }).withMessage('Tenure must be a positive integer'),
    body('requestedPrincipalNgn').optional({ nullable: true }).isFloat({ gt: 0 }).withMessage('Loan amount must be positive')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    try {
      const symbol = String(req.body.collateralSymbol).toLowerCase();
      const [settings, cryptoSettings] = await Promise.all([getLoanSettings(), getCryptoSettings()]);
      const { baseRates } = await getResolvedMarketRates(cryptoSettings);

      const tenureDays = parseInt(req.body.tenureDays, 10);
      if (!settings.allowedTenuresDays.includes(tenureDays)) {
        return res.status(400).json({
          success: false,
          message: `Allowed loan tenures are: ${settings.allowedTenuresDays.join(', ')} days`
        });
      }

      const quote = computeLoanQuote({
        collateralSymbol: symbol,
        collateralAmount: req.body.collateralAmount,
        requestedPrincipalNgn: req.body.requestedPrincipalNgn,
        tenureDays,
        unitPriceNgn: baseRates[symbol],
        settings
      });

      if (quote.initialLtvPercent > settings.maxLtvPercent) {
        return res.status(400).json({
          success: false,
          message: `Requested amount exceeds maximum ${settings.maxLtvPercent}% LTV (max borrowable: ₦${quote.maxBorrowableNgn.toLocaleString()})`,
          quote
        });
      }

      res.json({ success: true, quote });
    } catch (error) {
      logger.error('Loan quote error:', error);
      res.status(400).json({ success: false, message: error.message || 'Failed to compute loan quote' });
    }
  }
);

// @route   GET /api/v1/loans
// @desc    Get authenticated user's loans with live LTV & health metrics
// @access  Private
router.get('/', auth, async (req, res) => {
  try {
    const [settings, loansRes] = await Promise.all([
      getLoanSettings(),
      supabase
        .from('crypto_loans')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false })
    ]);

    if (loansRes.error) throw loansRes.error;
    const loans = loansRes.data || [];

    let baseRates = {};
    if (loans.some((l) => l.status === 'active')) {
      try {
        const cryptoSettings = await getCryptoSettings();
        const resolved = await getResolvedMarketRates(cryptoSettings);
        baseRates = resolved.baseRates;
      } catch (err) {
        logger.warn('Could not fetch live rates for loan metrics:', err.message);
      }
    }

    const loanIds = loans.map((l) => l.id);
    const repaymentsByLoan = {};
    if (loanIds.length > 0) {
      const { data: repayments } = await supabase
        .from('crypto_loan_repayments')
        .select('*')
        .in('loan_id', loanIds)
        .order('created_at', { ascending: false });
      for (const rep of repayments || []) {
        if (!repaymentsByLoan[rep.loan_id]) repaymentsByLoan[rep.loan_id] = [];
        repaymentsByLoan[rep.loan_id].push(rep);
      }
    }

    const enrichedLoans = loans.map((loan) => ({
      ...enrichLoanWithLiveMetrics(loan, baseRates, settings),
      repayments: repaymentsByLoan[loan.id] || []
    }));

    const summary = {
      activeCount: enrichedLoans.filter((l) => l.status === 'active').length,
      pendingCount: enrichedLoans.filter((l) => l.status === 'pending_approval').length,
      totalOutstandingNgn: enrichedLoans
        .filter((l) => l.status === 'active')
        .reduce((sum, l) => sum + Number(l.remainingBalanceNgn || 0), 0),
      totalLockedCollateralValueNgn: enrichedLoans
        .filter((l) => l.status === 'active' || l.status === 'pending_approval')
        .reduce((sum, l) => sum + Number(l.currentCollateralValueNgn || 0), 0),
      marginCallCount: enrichedLoans.filter((l) => l.healthStatus === 'margin_call' || l.healthStatus === 'liquidatable').length
    };

    res.json({ success: true, loans: enrichedLoans, summary });
  } catch (error) {
    logger.error('Get loans error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch loans' });
  }
});

// @route   POST /api/v1/loans
// @desc    Apply for a crypto-backed loan (locks collateral immediately)
// @access  Private
router.post(
  '/',
  auth,
  [
    body('collateralSymbol').isIn(['btc', 'eth', 'usdt', 'BTC', 'ETH', 'USDT']).withMessage('Unsupported collateral asset'),
    body('collateralAmount').isFloat({ gt: 0 }).withMessage('Collateral amount must be greater than zero'),
    body('principalNgn').isFloat({ gt: 0 }).withMessage('Loan amount must be greater than zero'),
    body('tenureDays').isInt({ gt: 0 }).withMessage('Tenure must be a positive integer'),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    try {
      const settings = await getLoanSettings();
      if (!settings.enabled) {
        return res.status(503).json({
          success: false,
          message: 'Crypto loans are temporarily paused. Please check back later.'
        });
      }

      if (settings.requireKyc && req.user.kyc_status !== 'verified') {
        return res.status(403).json({
          success: false,
          code: 'KYC_REQUIRED',
          message: 'Complete KYC verification in Settings before applying for a crypto loan.'
        });
      }

      const pinResult = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinResult.valid) {
        return res.status(pinResult.status || 401).json({
          success: false,
          code: pinResult.code || 'INVALID_PIN',
          message: pinResult.message || 'Invalid transaction PIN'
        });
      }

      const symbol = String(req.body.collateralSymbol).toLowerCase();
      const tenureDays = parseInt(req.body.tenureDays, 10);
      if (!settings.allowedTenuresDays.includes(tenureDays)) {
        return res.status(400).json({
          success: false,
          message: `Allowed loan tenures are: ${settings.allowedTenuresDays.join(', ')} days`
        });
      }

      const { count: openCount, error: countError } = await supabase
        .from('crypto_loans')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', req.user.id)
        .in('status', ['pending_approval', 'active']);

      if (countError) throw countError;
      if ((openCount || 0) >= settings.maxActiveLoansPerUser) {
        return res.status(400).json({
          success: false,
          message: `You can have at most ${settings.maxActiveLoansPerUser} active or pending loans at a time.`
        });
      }

      const cryptoSettings = await getCryptoSettings();
      const { baseRates } = await getResolvedMarketRates(cryptoSettings);

      const quote = computeLoanQuote({
        collateralSymbol: symbol,
        collateralAmount: req.body.collateralAmount,
        requestedPrincipalNgn: req.body.principalNgn,
        tenureDays,
        unitPriceNgn: baseRates[symbol],
        settings
      });

      if (quote.principalNgn < settings.minLoanNgn) {
        return res.status(400).json({
          success: false,
          message: `Minimum loan amount is ₦${settings.minLoanNgn.toLocaleString()}`
        });
      }

      if (quote.principalNgn > settings.maxLoanNgn) {
        return res.status(400).json({
          success: false,
          message: `Maximum loan amount is ₦${settings.maxLoanNgn.toLocaleString()}`
        });
      }

      if (quote.initialLtvPercent > settings.maxLtvPercent) {
        return res.status(400).json({
          success: false,
          message: `Loan exceeds maximum ${settings.maxLtvPercent}% LTV. Maximum you can borrow with this collateral is ₦${quote.maxBorrowableNgn.toLocaleString()}.`
        });
      }

      const autoApprove = shouldAutoApproveLoan(settings, quote.principalNgn);
      const loanRef = generateReference('LN');
      const txRef = `${loanRef}-DISB`;

      const { data: rpcResult, error: rpcError } = await supabase.rpc('request_crypto_loan', {
        p_user_id: req.user.id,
        p_reference: loanRef,
        p_collateral_symbol: symbol,
        p_collateral_amount: quote.collateralAmount,
        p_collateral_price_ngn: quote.unitPriceNgn,
        p_principal_ngn: quote.principalNgn,
        p_interest_rate_monthly: quote.monthlyInterestRatePercent,
        p_tenure_days: quote.tenureDays,
        p_interest_ngn: quote.interestNgn,
        p_total_repayable_ngn: quote.totalRepayableNgn,
        p_initial_ltv_percent: quote.initialLtvPercent,
        p_auto_approve: autoApprove,
        p_tx_ref: txRef
      });

      if (rpcError) {
        logger.warn('request_crypto_loan RPC error:', rpcError.message);
        return res.status(400).json({
          success: false,
          message: rpcError.message || 'Unable to process loan request'
        });
      }

      const loan = enrichLoanWithLiveMetrics(rpcResult.loan, baseRates, settings);

      void createNotification(req.user.id, {
        type: autoApprove ? 'loan_disbursed' : 'loan_pending',
        title: autoApprove ? 'Crypto Loan Disbursed' : 'Loan Request Submitted',
        message: autoApprove
          ? `Your loan ${loanRef} of ₦${quote.principalNgn.toLocaleString()} has been approved and credited to your Naira wallet. ${quote.collateralAmount} ${symbol.toUpperCase()} is locked as collateral.`
          : `Your loan request ${loanRef} for ₦${quote.principalNgn.toLocaleString()} is pending admin approval. ${quote.collateralAmount} ${symbol.toUpperCase()} has been locked as collateral.`,
        channels: { inApp: true, email: true, sms: false, push: true },
        relatedTo: { type: 'crypto_loan', id: loan.id }
      });

      const io = req.app.get('io');
      if (io) {
        io.to(`user:${req.user.id}`).emit('loan_updated', { loan });
        if (!autoApprove) {
          io.to('admin').emit('loan_pending_approval', { loan });
        }
      }

      res.status(201).json({
        success: true,
        message: autoApprove
          ? 'Loan approved and credited to your Naira wallet. Your collateral is locked.'
          : 'Loan submitted for manual approval. Your collateral has been locked.',
        loan
      });
    } catch (error) {
      logger.error('Create loan error:', error);
      res.status(500).json({ success: false, message: 'Failed to create loan' });
    }
  }
);

// @route   POST /api/v1/loans/:id/cancel
// @desc    Cancel a pending loan request and immediately unlock collateral
// @access  Private
router.post('/:id/cancel', auth, async (req, res) => {
  try {
    const { data: rpcResult, error: rpcError } = await supabase.rpc('reject_or_cancel_crypto_loan', {
      p_loan_id: req.params.id,
      p_actor_id: req.user.id,
      p_target_status: 'cancelled',
      p_reason: req.body?.reason || 'Cancelled by borrower'
    });

    if (rpcError) {
      return res.status(400).json({
        success: false,
        message: rpcError.message || 'Unable to cancel loan'
      });
    }

    const loan = rpcResult.loan;
    void createNotification(req.user.id, {
      type: 'loan_cancelled',
      title: 'Loan Cancelled & Collateral Unlocked',
      message: `Your loan request ${loan.reference} was cancelled and ${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()} has been unlocked back to your wallet.`,
      channels: { inApp: true, email: false, sms: false, push: true },
      relatedTo: { type: 'crypto_loan', id: loan.id }
    });

    res.json({
      success: true,
      message: 'Loan cancelled and collateral unlocked.',
      loan
    });
  } catch (error) {
    logger.error('Cancel loan error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel loan' });
  }
});

// @route   POST /api/v1/loans/:id/repay
// @desc    Repay an active loan (partial or full) from Naira wallet
// @access  Private
router.post(
  '/:id/repay',
  auth,
  [
    body('amountNgn').isFloat({ gt: 0 }).withMessage('Repayment amount must be greater than zero'),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    try {
      const pinResult = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinResult.valid) {
        return res.status(pinResult.status || 401).json({
          success: false,
          code: pinResult.code || 'INVALID_PIN',
          message: pinResult.message || 'Invalid transaction PIN'
        });
      }

      const { data: existingLoan } = await supabase
        .from('crypto_loans')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.user.id)
        .maybeSingle();

      let latePenaltyNgn = 0;
      if (existingLoan && existingLoan.status === 'active') {
        const settings = await getLoanSettings();
        const enriched = enrichLoanWithLiveMetrics(existingLoan, {}, settings);
        latePenaltyNgn = Number(enriched.estimatedLatePenaltyNgn || 0);
      }

      const txRef = generateReference('LNR');
      const { data: rpcResult, error: rpcError } = await supabase.rpc('repay_crypto_loan', {
        p_loan_id: req.params.id,
        p_user_id: req.user.id,
        p_amount_ngn: Number(req.body.amountNgn),
        p_tx_ref: txRef,
        p_late_penalty_ngn: latePenaltyNgn
      });

      if (rpcError) {
        return res.status(400).json({
          success: false,
          message: rpcError.message || 'Unable to process repayment'
        });
      }

      const { loan, paid_amount_ngn: paidAmount, collateral_unlocked: unlocked } = rpcResult;

      void createNotification(req.user.id, {
        type: unlocked ? 'loan_repaid' : 'loan_partial_repayment',
        title: unlocked ? 'Loan Fully Repaid!' : 'Loan Repayment Received',
        message: unlocked
          ? `Loan ${loan.reference} is fully repaid (₦${Number(paidAmount).toLocaleString()}). Your collateral of ${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()} has been unlocked!`
          : `We received your repayment of ₦${Number(paidAmount).toLocaleString()} for loan ${loan.reference}.`,
        channels: { inApp: true, email: true, sms: false, push: true },
        relatedTo: { type: 'crypto_loan', id: loan.id }
      });

      const io = req.app.get('io');
      if (io) {
        io.to(`user:${req.user.id}`).emit('loan_updated', { loan });
      }

      res.json({
        success: true,
        message: unlocked
          ? 'Loan fully repaid! Your collateral has been unlocked.'
          : `Repayment of ₦${Number(paidAmount).toLocaleString()} applied successfully.`,
        loan,
        paidAmountNgn: paidAmount,
        collateralUnlocked: unlocked
      });
    } catch (error) {
      logger.error('Repay loan error:', error);
      res.status(500).json({ success: false, message: 'Failed to repay loan' });
    }
  }
);

// @route   POST /api/v1/loans/:id/top-up
// @desc    Add extra crypto collateral to an active loan to lower LTV
// @access  Private
router.post(
  '/:id/top-up',
  auth,
  [
    body('amount').isFloat({ gt: 0 }).withMessage('Top-up amount must be greater than zero'),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    try {
      const pinResult = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinResult.valid) {
        return res.status(pinResult.status || 401).json({
          success: false,
          code: pinResult.code || 'INVALID_PIN',
          message: pinResult.message || 'Invalid transaction PIN'
        });
      }

      const { data: existingLoan, error: fetchError } = await supabase
        .from('crypto_loans')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.user.id)
        .maybeSingle();

      if (fetchError || !existingLoan) {
        return res.status(404).json({ success: false, message: 'Loan not found' });
      }
      if (existingLoan.status !== 'active') {
        return res.status(400).json({ success: false, message: 'Only active loans can be topped up' });
      }

      const [settings, cryptoSettings] = await Promise.all([getLoanSettings(), getCryptoSettings()]);
      const { baseRates } = await getResolvedMarketRates(cryptoSettings);
      const symbol = String(existingLoan.collateral_symbol).toLowerCase();
      const currentPrice = Number(baseRates[symbol]);

      const { data: rpcResult, error: rpcError } = await supabase.rpc('top_up_crypto_loan_collateral', {
        p_loan_id: existingLoan.id,
        p_user_id: req.user.id,
        p_add_amount: Number(req.body.amount),
        p_current_price_ngn: currentPrice
      });

      if (rpcError) {
        return res.status(400).json({
          success: false,
          message: rpcError.message || 'Unable to top up collateral'
        });
      }

      const loan = enrichLoanWithLiveMetrics(rpcResult.loan, baseRates, settings);

      void createNotification(req.user.id, {
        type: 'loan_collateral_topup',
        title: 'Collateral Added',
        message: `Added ${req.body.amount} ${symbol.toUpperCase()} to loan ${loan.reference}. Your new live LTV is ${loan.currentLtvPercent}%.`,
        channels: { inApp: true, email: false, sms: false, push: true },
        relatedTo: { type: 'crypto_loan', id: loan.id }
      });

      res.json({
        success: true,
        message: `Added ${req.body.amount} ${symbol.toUpperCase()} collateral. New LTV: ${loan.currentLtvPercent}%.`,
        loan
      });
    } catch (error) {
      logger.error('Top-up loan collateral error:', error);
      res.status(500).json({ success: false, message: 'Failed to top up collateral' });
    }
  }
);

module.exports = router;
