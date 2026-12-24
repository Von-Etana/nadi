const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const { createNotification } = require('./notification');
const { getCryptoSettings, getResolvedMarketRates } = require('./cryptoPricing');

const DEFAULT_LOAN_SETTINGS = {
  enabled: true,
  approvalMode: 'automatic', // 'automatic' | 'manual'
  autoApprovalMaxNgn: 0, // 0 = no cap; > 0 = hybrid auto-approval up to this NGN amount
  monthlyInterestRatePercent: 5,
  maxLtvPercent: 80,
  marginCallLtvPercent: 85,
  liquidationLtvPercent: 92,
  liquidationFeePercent: 2,
  gracePeriodDays: 3,
  latePenaltyPercentPerDay: 0.5,
  allowedTenuresDays: [7, 14, 30, 60, 90],
  minLoanNgn: 10000,
  maxLoanNgn: 5000000,
  maxActiveLoansPerUser: 3,
  requireKyc: false
};

const MARGIN_CALL_COOLDOWN_MS = 12 * 60 * 60 * 1000; // 12 hours
const DUE_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
const DUE_REMINDER_WINDOW_MS = 3 * 24 * 60 * 60 * 1000; // 3 days before due_date

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizeLoanSettings(raw = {}) {
  const approvalMode = raw.approvalMode === 'manual' ? 'manual' : 'automatic';
  const autoApprovalMaxNgn = Number(raw.autoApprovalMaxNgn);
  const monthlyRate = Number(raw.monthlyInterestRatePercent);
  const maxLtv = Number(raw.maxLtvPercent);
  const marginCallLtv = Number(raw.marginCallLtvPercent);
  const liquidationLtv = Number(raw.liquidationLtvPercent);
  const liquidationFee = Number(raw.liquidationFeePercent);
  const graceDays = Number(raw.gracePeriodDays);
  const latePenalty = Number(raw.latePenaltyPercentPerDay);
  const minLoan = Number(raw.minLoanNgn);
  const maxLoan = Number(raw.maxLoanNgn);
  const maxActive = Number(raw.maxActiveLoansPerUser);

  const allowedTenures = Array.isArray(raw.allowedTenuresDays) && raw.allowedTenuresDays.length > 0
    ? Array.from(new Set(raw.allowedTenuresDays.map(Number).filter((d) => Number.isInteger(d) && d > 0 && d <= 365))).sort((a, b) => a - b)
    : DEFAULT_LOAN_SETTINGS.allowedTenuresDays;

  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_LOAN_SETTINGS.enabled,
    approvalMode,
    autoApprovalMaxNgn: Number.isFinite(autoApprovalMaxNgn) && autoApprovalMaxNgn >= 0
      ? round2(autoApprovalMaxNgn)
      : DEFAULT_LOAN_SETTINGS.autoApprovalMaxNgn,
    monthlyInterestRatePercent: Number.isFinite(monthlyRate) && monthlyRate >= 0 && monthlyRate <= 50
      ? round2(monthlyRate)
      : DEFAULT_LOAN_SETTINGS.monthlyInterestRatePercent,
    maxLtvPercent: Number.isFinite(maxLtv) && maxLtv > 0 && maxLtv <= 80
      ? round2(maxLtv)
      : DEFAULT_LOAN_SETTINGS.maxLtvPercent,
    marginCallLtvPercent: Number.isFinite(marginCallLtv) && marginCallLtv > 0 && marginCallLtv <= 100
      ? round2(marginCallLtv)
      : DEFAULT_LOAN_SETTINGS.marginCallLtvPercent,
    liquidationLtvPercent: Number.isFinite(liquidationLtv) && liquidationLtv > 0 && liquidationLtv <= 120
      ? round2(liquidationLtv)
      : DEFAULT_LOAN_SETTINGS.liquidationLtvPercent,
    liquidationFeePercent: Number.isFinite(liquidationFee) && liquidationFee >= 0 && liquidationFee <= 25
      ? round2(liquidationFee)
      : DEFAULT_LOAN_SETTINGS.liquidationFeePercent,
    gracePeriodDays: Number.isInteger(graceDays) && graceDays >= 0 && graceDays <= 30
      ? graceDays
      : DEFAULT_LOAN_SETTINGS.gracePeriodDays,
    latePenaltyPercentPerDay: Number.isFinite(latePenalty) && latePenalty >= 0 && latePenalty <= 10
      ? round2(latePenalty)
      : DEFAULT_LOAN_SETTINGS.latePenaltyPercentPerDay,
    allowedTenuresDays: allowedTenures.length > 0 ? allowedTenures : DEFAULT_LOAN_SETTINGS.allowedTenuresDays,
    minLoanNgn: Number.isFinite(minLoan) && minLoan > 0 ? round2(minLoan) : DEFAULT_LOAN_SETTINGS.minLoanNgn,
    maxLoanNgn: Number.isFinite(maxLoan) && maxLoan > 0 ? round2(maxLoan) : DEFAULT_LOAN_SETTINGS.maxLoanNgn,
    maxActiveLoansPerUser: Number.isInteger(maxActive) && maxActive > 0 && maxActive <= 20
      ? maxActive
      : DEFAULT_LOAN_SETTINGS.maxActiveLoansPerUser,
    requireKyc: raw.requireKyc === true
  };
}

function shouldAutoApproveLoan(settings, principalNgn) {
  const cfg = normalizeLoanSettings(settings);
  if (cfg.approvalMode !== 'automatic') return false;
  if (cfg.autoApprovalMaxNgn > 0 && Number(principalNgn) > cfg.autoApprovalMaxNgn) {
    return false;
  }
  return true;
}

function validateLoanSettingsInput(input = {}) {
  const errors = [];
  if (input.approvalMode !== undefined && !['automatic', 'manual'].includes(input.approvalMode)) {
    errors.push('approvalMode must be "automatic" or "manual"');
  }
  if (input.autoApprovalMaxNgn !== undefined) {
    const cap = Number(input.autoApprovalMaxNgn);
    if (!Number.isFinite(cap) || cap < 0) {
      errors.push('autoApprovalMaxNgn must be zero or a positive number');
    }
  }
  if (input.monthlyInterestRatePercent !== undefined) {
    const rate = Number(input.monthlyInterestRatePercent);
    if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
      errors.push('monthlyInterestRatePercent must be between 0 and 50');
    }
  }
  if (input.maxLtvPercent !== undefined) {
    const ltv = Number(input.maxLtvPercent);
    if (!Number.isFinite(ltv) || ltv <= 0 || ltv > 80) {
      errors.push('maxLtvPercent must be between 1 and 80');
    }
  }
  if (input.liquidationFeePercent !== undefined) {
    const fee = Number(input.liquidationFeePercent);
    if (!Number.isFinite(fee) || fee < 0 || fee > 25) {
      errors.push('liquidationFeePercent must be between 0 and 25');
    }
  }
  if (input.gracePeriodDays !== undefined) {
    const g = Number(input.gracePeriodDays);
    if (!Number.isInteger(g) || g < 0 || g > 30) {
      errors.push('gracePeriodDays must be an integer between 0 and 30');
    }
  }
  if (input.latePenaltyPercentPerDay !== undefined) {
    const p = Number(input.latePenaltyPercentPerDay);
    if (!Number.isFinite(p) || p < 0 || p > 10) {
      errors.push('latePenaltyPercentPerDay must be between 0 and 10');
    }
  }
  const nextMaxLtv = Number(input.maxLtvPercent ?? DEFAULT_LOAN_SETTINGS.maxLtvPercent);
  const nextMargin = Number(input.marginCallLtvPercent ?? DEFAULT_LOAN_SETTINGS.marginCallLtvPercent);
  const nextLiq = Number(input.liquidationLtvPercent ?? DEFAULT_LOAN_SETTINGS.liquidationLtvPercent);
  if (input.marginCallLtvPercent !== undefined && (!Number.isFinite(nextMargin) || nextMargin <= nextMaxLtv || nextMargin > 100)) {
    errors.push('marginCallLtvPercent must be greater than maxLtvPercent and at most 100');
  }
  if (input.liquidationLtvPercent !== undefined && (!Number.isFinite(nextLiq) || nextLiq <= nextMargin || nextLiq > 120)) {
    errors.push('liquidationLtvPercent must be greater than marginCallLtvPercent and at most 120');
  }
  return errors;
}

async function getLoanSettings() {
  try {
    const { data } = await supabase
      .from('operational_settings')
      .select('value')
      .eq('key', 'loans')
      .maybeSingle();
    return normalizeLoanSettings(data?.value || {});
  } catch (err) {
    logger.warn('Failed to fetch loan settings, using defaults:', err.message);
    return { ...DEFAULT_LOAN_SETTINGS };
  }
}

function computeLoanQuote({
  collateralSymbol,
  collateralAmount,
  requestedPrincipalNgn,
  tenureDays,
  unitPriceNgn,
  settings
}) {
  const symbol = String(collateralSymbol || '').toLowerCase();
  const amount = Number(collateralAmount);
  const price = Number(unitPriceNgn);
  const tenure = parseInt(tenureDays, 10);
  const cfg = normalizeLoanSettings(settings);

  if (!['btc', 'eth', 'usdt'].includes(symbol)) {
    throw new Error('Unsupported collateral asset');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Collateral amount must be greater than zero');
  }
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('Collateral market price unavailable');
  }
  if (!Number.isInteger(tenure) || tenure <= 0) {
    throw new Error('Invalid loan tenure');
  }

  const collateralValueNgn = round2(amount * price);
  const maxBorrowableNgn = round2((collateralValueNgn * cfg.maxLtvPercent) / 100);
  const principalNgn = requestedPrincipalNgn !== undefined && requestedPrincipalNgn !== null && requestedPrincipalNgn !== ''
    ? round2(Number(requestedPrincipalNgn))
    : maxBorrowableNgn;

  if (!Number.isFinite(principalNgn) || principalNgn <= 0) {
    throw new Error('Loan amount must be greater than zero');
  }

  const initialLtvPercent = round2((principalNgn / collateralValueNgn) * 100);
  const interestNgn = round2(principalNgn * (cfg.monthlyInterestRatePercent / 100) * (tenure / 30));
  const totalRepayableNgn = round2(principalNgn + interestNgn);
  const dueDate = new Date(Date.now() + tenure * 24 * 60 * 60 * 1000).toISOString();

  return {
    collateralSymbol: symbol,
    collateralAmount: amount,
    unitPriceNgn: round2(price),
    collateralValueNgn,
    maxLtvPercent: cfg.maxLtvPercent,
    maxBorrowableNgn,
    principalNgn,
    initialLtvPercent,
    monthlyInterestRatePercent: cfg.monthlyInterestRatePercent,
    tenureDays: tenure,
    interestNgn,
    totalRepayableNgn,
    marginCallLtvPercent: cfg.marginCallLtvPercent,
    liquidationLtvPercent: cfg.liquidationLtvPercent,
    liquidationFeePercent: cfg.liquidationFeePercent,
    gracePeriodDays: cfg.gracePeriodDays,
    latePenaltyPercentPerDay: cfg.latePenaltyPercentPerDay,
    approvalMode: shouldAutoApproveLoan(cfg, principalNgn) ? 'automatic' : 'manual',
    estimatedDueDate: dueDate
  };
}

function enrichLoanWithLiveMetrics(loan, baseRates = {}, settings = DEFAULT_LOAN_SETTINGS) {
  const cfg = normalizeLoanSettings(settings);
  const symbol = String(loan.collateral_symbol || '').toLowerCase();
  const collateralAmount = Number(loan.collateral_amount || 0);
  const livePrice = Number(baseRates[symbol]) || Number(loan.collateral_price_ngn || 0);
  const currentCollateralValueNgn = round2(collateralAmount * livePrice);
  const totalRepayable = Number(loan.total_repayable_ngn || 0);
  const amountRepaid = Number(loan.amount_repaid_ngn || 0);
  const remainingBalanceNgn = Math.max(0, round2(totalRepayable - amountRepaid));
  const currentLtvPercent = currentCollateralValueNgn > 0 && remainingBalanceNgn > 0
    ? round2((remainingBalanceNgn / currentCollateralValueNgn) * 100)
    : 0;
  const healthFactor = currentLtvPercent > 0
    ? round2(cfg.liquidationLtvPercent / currentLtvPercent)
    : null;

  const dueMs = loan.due_date ? new Date(loan.due_date).getTime() : null;
  const nowMs = Date.now();
  const isOverdue = loan.status === 'active' && dueMs !== null ? dueMs < nowMs : false;
  const overdueDays = isOverdue ? Math.max(1, Math.floor((nowMs - dueMs) / (24 * 60 * 60 * 1000))) : 0;
  const penaltyDays = Math.max(0, overdueDays - cfg.gracePeriodDays);
  const inGracePeriod = isOverdue && penaltyDays === 0;
  const estimatedLatePenaltyNgn = penaltyDays > 0
    ? round2(remainingBalanceNgn * (cfg.latePenaltyPercentPerDay / 100) * penaltyDays)
    : 0;
  const isPastGrace = penaltyDays > 0;

  let healthStatus = 'healthy';
  if (loan.status === 'active') {
    if (currentLtvPercent >= cfg.liquidationLtvPercent || isPastGrace) {
      healthStatus = 'liquidatable';
    } else if (currentLtvPercent >= cfg.marginCallLtvPercent || inGracePeriod) {
      healthStatus = 'margin_call';
    }
  } else if (loan.status === 'liquidated') {
    healthStatus = 'liquidated';
  }

  return {
    ...loan,
    currentCollateralPriceNgn: round2(livePrice),
    currentCollateralValueNgn,
    remainingBalanceNgn,
    currentLtvPercent,
    healthFactor,
    isOverdue,
    overdueDays,
    inGracePeriod,
    estimatedLatePenaltyNgn,
    healthStatus,
    marginCallLtvPercent: cfg.marginCallLtvPercent,
    liquidationLtvPercent: cfg.liquidationLtvPercent,
    liquidationFeePercent: cfg.liquidationFeePercent,
    gracePeriodDays: cfg.gracePeriodDays
  };
}

async function checkLoanMarginCalls({ io } = {}) {
  const summary = { checked: 0, marginCallsSent: 0, dueRemindersSent: 0, skipped: 0 };

  try {
    const settings = await getLoanSettings();
    const { data: activeLoans, error } = await supabase
      .from('crypto_loans')
      .select('*')
      .eq('status', 'active');

    if (error) {
      logger.warn('Margin call monitor query failed:', error.message);
      return summary;
    }

    if (!activeLoans || activeLoans.length === 0) {
      return summary;
    }

    const cryptoSettings = await getCryptoSettings();
    const { baseRates } = await getResolvedMarketRates(cryptoSettings);
    const now = Date.now();

    for (const loan of activeLoans) {
      summary.checked += 1;
      const enriched = enrichLoanWithLiveMetrics(loan, baseRates, settings);

      // 1. Margin Call Alert
      if (enriched.currentLtvPercent >= settings.marginCallLtvPercent) {
        const lastAlertMs = loan.last_margin_call_at ? new Date(loan.last_margin_call_at).getTime() : 0;
        if (!lastAlertMs || now - lastAlertMs >= MARGIN_CALL_COOLDOWN_MS) {
          await supabase
            .from('crypto_loans')
            .update({ last_margin_call_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() })
            .eq('id', loan.id);

          const isCritical = enriched.currentLtvPercent >= settings.liquidationLtvPercent;
          await createNotification(loan.user_id, {
            type: 'loan_margin_call',
            title: isCritical ? 'Urgent: Loan Liquidation Warning' : 'Margin Call Alert',
            message: `Your loan ${loan.reference} LTV has reached ${enriched.currentLtvPercent}% (collateral: ${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()}). Repay or top up collateral to avoid liquidation at ${settings.liquidationLtvPercent}% LTV.`,
            priority: isCritical ? 'urgent' : 'high',
            channels: { inApp: true, email: true, sms: false, push: true },
            relatedTo: { type: 'crypto_loan', id: loan.id },
            metadata: {
              loanReference: loan.reference,
              currentLtvPercent: enriched.currentLtvPercent,
              remainingBalanceNgn: enriched.remainingBalanceNgn
            }
          });

          if (io) {
            io.to(`user:${loan.user_id}`).emit('loan_margin_call', {
              loanId: loan.id,
              reference: loan.reference,
              currentLtvPercent: enriched.currentLtvPercent,
              healthStatus: enriched.healthStatus
            });
            if (isCritical) {
              io.to('admin').emit('loan_liquidatable', {
                loanId: loan.id,
                reference: loan.reference,
                currentLtvPercent: enriched.currentLtvPercent,
                remainingBalanceNgn: enriched.remainingBalanceNgn
              });
            }
          }

          summary.marginCallsSent += 1;
        } else {
          summary.skipped += 1;
        }
      }

      // 2. Due-Date Reminder (<= 3 days remaining)
      if (loan.due_date) {
        const msUntilDue = new Date(loan.due_date).getTime() - now;
        if (msUntilDue > 0 && msUntilDue <= DUE_REMINDER_WINDOW_MS) {
          const lastReminderMs = loan.last_due_reminder_at ? new Date(loan.last_due_reminder_at).getTime() : 0;
          if (!lastReminderMs || now - lastReminderMs >= DUE_REMINDER_COOLDOWN_MS) {
            await supabase
              .from('crypto_loans')
              .update({ last_due_reminder_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() })
              .eq('id', loan.id);

            const hoursLeft = Math.max(1, Math.round(msUntilDue / (60 * 60 * 1000)));
            const label = hoursLeft <= 24 ? `${hoursLeft} hour(s)` : `${Math.ceil(hoursLeft / 24)} day(s)`;

            await createNotification(loan.user_id, {
              type: 'loan_due_reminder',
              title: 'Loan Repayment Reminder',
              message: `Your loan ${loan.reference} (₦${enriched.remainingBalanceNgn.toLocaleString()} remaining) is due in ${label}. Repay on time to unlock your collateral and avoid late penalties.`,
              priority: hoursLeft <= 24 ? 'high' : 'normal',
              channels: { inApp: true, email: true, sms: false, push: true },
              relatedTo: { type: 'crypto_loan', id: loan.id }
            });

            summary.dueRemindersSent += 1;
          }
        }
      }
    }
  } catch (err) {
    logger.warn('Loan margin call check failed:', err.message);
  }

  return summary;
}

module.exports = {
  DEFAULT_LOAN_SETTINGS,
  MARGIN_CALL_COOLDOWN_MS,
  DUE_REMINDER_COOLDOWN_MS,
  normalizeLoanSettings,
  shouldAutoApproveLoan,
  validateLoanSettingsInput,
  getLoanSettings,
  computeLoanQuote,
  enrichLoanWithLiveMetrics,
  checkLoanMarginCalls
};
