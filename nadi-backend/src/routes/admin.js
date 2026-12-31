const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');

const supabase = require('../utils/supabase');
const { auth, authorize } = require('../middleware/auth');
const { createNotification, sendBulkNotifications } = require('../services/notification');
const logger = require('../utils/logger');
const { DEFAULT_CRYPTO_SETTINGS, getCryptoSettings, getResolvedMarketRates } = require('../services/cryptoPricing');
const { DEFAULT_CARD_SETTINGS } = require('../services/virtualCards');
const {
  DEFAULT_LOAN_SETTINGS,
  normalizeLoanSettings,
  validateLoanSettingsInput,
  getLoanSettings,
  enrichLoanWithLiveMetrics
} = require('../services/loanMonitor');

async function logAdminAction(req, action, targetType, targetId, details = {}, { critical = false } = {}) {
  try {
    const { error } = await supabase.from('admin_audit_logs').insert({
      admin_id: req.user?.id || null,
      admin_email: req.user?.email || null,
      action,
      target_type: targetType || null,
      target_id: targetId ? String(targetId) : null,
      details,
      ip_address: req.ip || req.headers?.['x-forwarded-for'] || null
    });
    if (error) throw error;
  } catch (err) {
    logger.error(`Audit log write failed (${action}):`, err.message);
    if (critical && process.env.NODE_ENV === 'production') {
      throw new Error('Mandatory security audit logging failed');
    }
  }
}

const DEFAULT_OPERATIONAL_SETTINGS = {
  giftcards: {
    rates: {
      amazon: { USD: 850, GBP: 950, EUR: 890 },
      apple: { USD: 880, GBP: 980 },
      itunes: { USD: 880, GBP: 980 },
      'google-play': { USD: 820 },
      steam: { USD: 800 },
      netflix: { USD: 900 },
      spotify: { USD: 870 },
      xbox: { USD: 810 },
      playstation: { USD: 830 }
    }
  },
  fuel: {
    fuel: {
      pms: { price: 617, unit: 'per litre', name: 'Premium Motor Spirit (Petrol)' },
      ago: { price: 1100, unit: 'per litre', name: 'Automotive Gas Oil (Diesel)' }
    },
    gas: {
      '3kg': { price: 3500, name: '3kg Cylinder' },
      '6kg': { price: 6500, name: '6kg Cylinder' },
      '12.5kg': { price: 12500, name: '12.5kg Cylinder' },
      '25kg': { price: 24000, name: '25kg Cylinder' },
      '50kg': { price: 47000, name: '50kg Cylinder' }
    },
    deliveryFee: 1500
  },
  platform: {
    maintenanceMode: false,
    registrationEnabled: true,
    minTransferAmount: 100,
    maxTransferAmount: 5000000
  },
  loans: { ...DEFAULT_LOAN_SETTINGS },
  cards: { ...DEFAULT_CARD_SETTINGS },
  crypto: { ...DEFAULT_CRYPTO_SETTINGS }
};

async function readOperationalSettings() {
  const { data, error } = await supabase
    .from('operational_settings')
    .select('key,value');

  if (error) {
    logger.warn('Admin settings table unavailable, using defaults:', error.message);
    return DEFAULT_OPERATIONAL_SETTINGS;
  }

  return (data || []).reduce((settings, row) => {
    settings[row.key] = row.value;
    return settings;
  }, { ...DEFAULT_OPERATIONAL_SETTINGS });
}

function appendTrackingLog(entity, status, message, actorId, note) {
  const tracking = entity.tracking || {};
  const logs = Array.isArray(tracking.logs) ? tracking.logs : [];
  return {
    ...tracking,
    status,
    logs: [
      ...logs,
      {
        status,
        message,
        note: note || null,
        actorId,
        timestamp: new Date().toISOString()
      }
    ]
  };
}

const FUEL_TERMINAL_STATUSES = ['cancelled', 'delivered'];
const FUEL_STATUS_TRANSITIONS = {
  pending: ['accepted', 'cancelled'],
  accepted: ['dispatched', 'cancelled'],
  dispatched: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: []
};

function isValidFuelTransition(currentStatus, nextStatus) {
  const allowed = FUEL_STATUS_TRANSITIONS[currentStatus] || [];
  return allowed.includes(nextStatus);
}

function fuelStatusMessage(status, orderNumber) {
  switch (status) {
    case 'accepted':
      return `Your fuel/gas order ${orderNumber} has been accepted and assigned for fulfillment.`;
    case 'dispatched':
      return `Your fuel/gas order ${orderNumber} is on the way.`;
    case 'delivered':
      return `Your fuel/gas order ${orderNumber} has been delivered.`;
    case 'cancelled':
      return `Your fuel/gas order ${orderNumber} has been cancelled.`;
    default:
      return `Your fuel/gas order ${orderNumber} was updated.`;
  }
}

function adminReference(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

function normalizeAdminText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parsePositiveNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

function sanitizeSupportTicket(ticket) {
  if (!ticket) return ticket;
  return {
    ...ticket,
    user: ticket.user || null,
    reply_count: Array.isArray(ticket.replies) ? ticket.replies.length : 0
  };
}

// All admin routes require authentication + admin/super_admin role + MFA in production
router.use(auth);
router.use(authorize('admin', 'super_admin'));
router.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && process.env.ENFORCE_ADMIN_MFA !== 'false') {
    if (!req.user?.two_factor_auth?.enabled) {
      return res.status(403).json({
        success: false,
        code: 'ADMIN_MFA_REQUIRED',
        message: 'Two-factor authentication must be enabled on your administrator account before accessing admin controls.'
      });
    }
  }
  next();
});

router.use('/assisted-crypto-orders', require('./assistedCrypto').adminRouter);

function sanitizePostgrestSearch(value) {
  return String(value || '').replace(/[,().*%\\]/g, ' ').trim().slice(0, 100);
}

// @route   GET /api/v1/admin/users
// @desc    Get all users (paginated)
// @access  Admin
router.get('/users', async (req, res) => {
  try {
    const { page = 1, limit = 20, search, status, kycStatus } = req.query;
    let query = supabase.from('users').select('*', { count: 'exact' });

    if (search) {
      const safeSearch = sanitizePostgrestSearch(search);
      if (safeSearch) {
        query = query.or(`first_name.ilike.%${safeSearch}%,last_name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%,phone.ilike.%${safeSearch}%`);
      }
    }
    if (status === 'active') query = query.eq('is_active', true);
    if (status === 'inactive') query = query.eq('is_active', false);
    if (kycStatus) query = query.eq('kyc_status', kycStatus);

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const startIdx = (pageNum - 1) * limitNum;
    const endIdx = startIdx + limitNum - 1;

    const { data: users, count: total, error } = await query
      .order('created_at', { ascending: false })
      .range(startIdx, endIdx);

    if (error) throw error;

    res.json({
      success: true,
      users: users.map(user => {
        // Remove secrets and sensitive PII
        delete user.transaction_pin;
        delete user.two_factor_auth;
        delete user.bvn_number;
        return user;
      }),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    });
  } catch (error) {
    logger.error('Admin get users error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch users' });
  }
});

// @route   GET /api/v1/admin/users/:id
// @desc    Get user details
// @access  Admin
router.get('/users/:id', async (req, res) => {
  try {
    const { data: user, error: userErr } = await supabase
      .from('users')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (userErr || !user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Remove secrets while preserving safe boolean indicators
    const hasBvn = /^\d{11}$/.test(user.bvn_number || '');
    const bvnLast4 = hasBvn ? String(user.bvn_number).slice(-4) : null;
    const twoFactorEnabled = Boolean(user.two_factor_auth?.enabled);
    const hasTransactionPin = Boolean(user.transaction_pin);
    delete user.transaction_pin;
    delete user.two_factor_auth;
    delete user.bvn_number;

    const [walletRes, txRes, loansRes, ticketsRes] = await Promise.all([
      supabase.from('wallets').select('*').eq('user_id', user.id).maybeSingle(),
      supabase.from('transactions').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(25),
      supabase.from('crypto_loans').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(20),
      supabase.from('support_tickets').select('id, reference, subject, category, priority, status, created_at, updated_at').eq('user_id', user.id).order('updated_at', { ascending: false }).limit(10)
    ]);

    const wallet = walletRes.data || null;
    const recentTransactions = txRes.data || [];
    const loans = loansRes.error ? [] : (loansRes.data || []);
    const supportTickets = ticketsRes.error ? [] : (ticketsRes.data || []);

    const kycDocuments = await Promise.all((Array.isArray(user.kyc_documents) ? user.kyc_documents : []).map(async (document) => {
      if (!document.documentPath?.startsWith(`${user.id}/`)) return document;
      const { data } = await supabase.storage.from('kyc-documents').createSignedUrl(document.documentPath, 300);
      return { ...document, documentUrl: data?.signedUrl || null };
    }));

    res.json({
      success: true,
      user: {
        ...user,
        kyc_documents: kycDocuments,
        has_bvn: hasBvn,
        bvn_last4: bvnLast4,
        two_factor_enabled: twoFactorEnabled,
        has_transaction_pin: hasTransactionPin
      },
      wallet,
      recentTransactions,
      loans,
      supportTickets
    });
  } catch (error) {
    logger.error('Admin get user error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch user' });
  }
});

// @route   PUT /api/v1/admin/users/:id
// @desc    Update user (admin)
// @access  Admin
router.put('/users/:id', async (req, res) => {
  try {
    const updates = {};

    if (req.body.firstName !== undefined) updates.first_name = String(req.body.firstName).trim();
    if (req.body.lastName !== undefined) updates.last_name = String(req.body.lastName).trim();
    if (req.body.phone !== undefined) updates.phone = String(req.body.phone).trim();
    if (req.body.isActive !== undefined) updates.is_active = Boolean(req.body.isActive);
    if (req.body.isEmailVerified !== undefined) updates.is_email_verified = Boolean(req.body.isEmailVerified);
    if (req.body.isPhoneVerified !== undefined) updates.is_phone_verified = Boolean(req.body.isPhoneVerified);
    if (req.body.kycStatus) {
      updates.kyc_status = req.body.kycStatus;
      if (req.body.kycStatus === 'rejected') {
        updates.bvn_verified = false;
      } else if (req.body.kycStatus === 'verified') {
        const { data: existingUser } = await supabase
          .from('users')
          .select('bvn_number')
          .eq('id', req.params.id)
          .maybeSingle();
        if (/^\d{11}$/.test(existingUser?.bvn_number || '')) {
          updates.bvn_verified = true;
        }
      }
    }
    const { data: targetUser, error: targetErr } = await supabase
      .from('users')
      .select('id, role')
      .eq('id', req.params.id)
      .maybeSingle();
    if (targetErr || !targetUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    if (['admin', 'super_admin'].includes(targetUser.role) && req.user.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Access denied: Only a super admin can modify administrative accounts' });
    }
    if (req.params.id === req.user.id && (req.body.role !== undefined || req.body.isActive === false)) {
      return res.status(400).json({ success: false, message: 'You cannot change your own role or deactivate your own account' });
    }

    if (req.body.role) {
      if (!['user', 'driver', 'admin', 'super_admin'].includes(req.body.role)) {
        return res.status(400).json({ success: false, message: 'Invalid role specified' });
      }
      updates.role = req.body.role;
    }
    if (req.body.accountType) updates.account_type = req.body.accountType;
    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString();
    }

    // Secure role promotion: Only super_admin can set/demote role to super_admin or admin
    if (updates.role) {
      // Get current user role from DB to be absolutely safe (prevent token bypass)
      const { data: adminUser } = await supabase
        .from('users')
        .select('role')
        .eq('id', req.user.id)
        .single();

      if (adminUser?.role !== 'super_admin') {
        return res.status(403).json({
          success: false,
          message: 'Access denied: Only a super admin can alter administrative roles'
        });
      }
    }

    let user = null;
    if (Object.keys(updates).length > 0) {
      const { data: updatedUser, error } = await supabase
        .from('users')
        .update(updates)
        .eq('id', req.params.id)
        .select()
        .single();

      if (error || !updatedUser) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      user = updatedUser;
    } else {
      const { data: existing, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', req.params.id)
        .maybeSingle();
      if (error || !existing) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      user = existing;
    }

    // Optional wallet freeze / limits updates
    const walletUpdates = {};
    if (req.body.walletFrozen !== undefined) {
      walletUpdates.is_frozen = Boolean(req.body.walletFrozen);
      walletUpdates.freeze_reason = req.body.walletFrozen ? (req.body.freezeReason || 'Frozen by administrator') : null;
    }
    if (req.body.limits && typeof req.body.limits === 'object' && !Array.isArray(req.body.limits)) {
      walletUpdates.limits = req.body.limits;
    }
    if (Object.keys(walletUpdates).length > 0) {
      walletUpdates.updated_at = new Date().toISOString();
      await supabase
        .from('wallets')
        .update(walletUpdates)
        .eq('user_id', req.params.id);
    }

    delete user.transaction_pin;
    delete user.two_factor_auth;
    delete user.bvn_number;

    logger.info(`Admin ${req.user.email} updated user ${user.email}: ${JSON.stringify({ ...updates, ...walletUpdates })}`);
    void logAdminAction(req, 'user.update', 'user', user.id, { updates, walletUpdates });

    // Dispatch real-time user notification on status / role / KYC changes
    if (updates.kyc_status) {
      await createNotification({
        user: user.id,
        type: 'account',
        title: `KYC Status: ${updates.kyc_status.toUpperCase()}`,
        message: updates.kyc_status === 'verified'
          ? 'Your KYC verification has been approved. You now have full platform access.'
          : `Your KYC status has been updated to ${updates.kyc_status}.`,
        relatedTo: { table: 'users', id: user.id }
      }).catch(err => logger.error('User KYC update notification error:', err));
    }

    if (updates.is_active !== undefined) {
      await createNotification({
        user: user.id,
        type: 'account',
        title: updates.is_active ? 'Account Activated' : 'Account Deactivated',
        message: updates.is_active
          ? 'Your Kerma account has been activated.'
          : 'Your Kerma account has been deactivated by administrator.',
        relatedTo: { table: 'users', id: user.id }
      }).catch(err => logger.error('User status update notification error:', err));
    }

    if (walletUpdates.is_frozen !== undefined) {
      await createNotification({
        user: user.id,
        type: 'wallet',
        title: walletUpdates.is_frozen ? 'Wallet Frozen' : 'Wallet Unfrozen',
        message: walletUpdates.is_frozen
          ? `Your wallet has been frozen. Reason: ${walletUpdates.freeze_reason}`
          : 'Your wallet has been unfrozen by an administrator.',
        relatedTo: { table: 'users', id: user.id }
      }).catch(err => logger.error('User wallet freeze notification error:', err));
    }

    res.json({ success: true, message: 'User updated', user });
  } catch (error) {
    logger.error('Admin update user error:', error);
    res.status(500).json({ success: false, message: 'Failed to update user' });
  }
});

const { syncUserCryptoDeposits } = require('../services/cryptoDepositSync');

// -------------------------------------------------------------
// RIDER / DRIVER FLEET MANAGEMENT
// -------------------------------------------------------------

// @route   GET /api/v1/admin/drivers
// @desc    List all registered riders/drivers with live duty status and active/completed workload
// @access  Admin
router.get('/drivers', async (req, res) => {
  try {
    const { data: drivers, error } = await supabase
      .from('users')
      .select('id, first_name, last_name, email, phone, role, is_active, preferences, created_at, updated_at')
      .eq('role', 'driver')
      .order('created_at', { ascending: false });

    if (error) throw error;

    const list = drivers || [];
    const identifiers = list.flatMap((d) => [d.id, d.email]).filter(Boolean);

    const activeMap = new Map();
    const completedMap = new Map();
    const terminalStatuses = new Set(['delivered', 'completed', 'cancelled', 'failed']);

    if (identifiers.length > 0) {
      const [logisticsRes, fuelRes] = await Promise.all([
        supabase
          .from('logistics_orders')
          .select('id, assigned_to, status')
          .in('assigned_to', identifiers),
        supabase
          .from('fuel_orders')
          .select('id, assigned_driver, status')
          .in('assigned_driver', identifiers)
      ]);

      const countOrder = (assignee, status) => {
        if (!assignee) return;
        const matched = list.find((d) => d.id === assignee || d.email === assignee);
        if (!matched) return;
        if (terminalStatuses.has(String(status || '').toLowerCase())) {
          if (['delivered', 'completed'].includes(String(status || '').toLowerCase())) {
            completedMap.set(matched.id, (completedMap.get(matched.id) || 0) + 1);
          }
        } else {
          activeMap.set(matched.id, (activeMap.get(matched.id) || 0) + 1);
        }
      };

      (logisticsRes.data || []).forEach((o) => countOrder(o.assigned_to, o.status));
      (fuelRes.data || []).forEach((o) => countOrder(o.assigned_driver, o.status));
    }

    const enriched = list.map((d) => {
      const profile = d.preferences?.driverProfile || {};
      return {
        id: d.id,
        first_name: d.first_name,
        last_name: d.last_name,
        email: d.email,
        phone: d.phone,
        is_active: d.is_active !== false,
        availabilityStatus: profile.availabilityStatus || 'offline',
        vehicleType: profile.vehicleType || 'Bike',
        vehiclePlate: profile.vehiclePlate || '',
        zone: profile.zone || '',
        emergencyContactName: profile.emergencyContactName || '',
        emergencyContactPhone: profile.emergencyContactPhone || '',
        onboardingCompleted: profile.onboardingCompleted !== false,
        mustChangePassword: Boolean(profile.mustChangePassword),
        onboardingCompletedAt: profile.onboardingCompletedAt || null,
        licensePhotoUrl: profile.licensePhotoUrl || null,
        lastActiveAt: profile.lastActiveAt || d.updated_at || d.created_at,
        activeRuns: activeMap.get(d.id) || 0,
        completedRuns: completedMap.get(d.id) || 0,
        created_at: d.created_at
      };
    });

    res.json({ success: true, drivers: enriched });
  } catch (error) {
    logger.error('Admin list drivers error:', error);
    res.status(500).json({ success: false, message: 'Failed to load riders' });
  }
});

// @route   POST /api/v1/admin/drivers
// @desc    Onboard/create a new rider/driver account directly from Admin
// @access  Admin
router.post('/drivers', async (req, res) => {
  try {
    const firstName = String(req.body.firstName || req.body.first_name || '').trim();
    const lastName = String(req.body.lastName || req.body.last_name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '').trim();
    const vehicleType = String(req.body.vehicleType || 'Bike').trim();
    const vehiclePlate = String(req.body.vehiclePlate || '').trim().toUpperCase();
    const zone = String(req.body.zone || '').trim();
    const emergencyContactName = String(req.body.emergencyContactName || '').trim();
    const emergencyContactPhone = String(req.body.emergencyContactPhone || '').trim();
    const rawLicensePhoto = req.body.licensePhotoUrl || null;

    if (!firstName || !lastName || !email || !phone) {
      return res.status(400).json({ success: false, message: 'First name, last name, email, and phone are required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Temporary password must be at least 8 characters' });
    }

    const isBike = vehicleType.toLowerCase() === 'bike';
    if (!isBike && !rawLicensePhoto) {
      return res.status(400).json({
        success: false,
        message: "Driver's license photo is required when onboarding Car, Van, or Truck riders."
      });
    }

    let safeLicenseUrl = null;
    if (rawLicensePhoto) {
      const { validateSafeAssetRef } = require('../utils/uploadGuard');
      const check = validateSafeAssetRef(rawLicensePhoto, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!check.ok) {
        return res.status(400).json({ success: false, message: `Driver's license upload invalid: ${check.message}` });
      }
      safeLicenseUrl = check.value;
    }

    const { data: existing } = await supabase
      .from('users')
      .select('id, role')
      .eq('email', email)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({
        success: false,
        message: 'A user with this email already exists. You can promote them to Driver from User Management.'
      });
    }

    const driverProfile = {
      availabilityStatus: 'offline',
      vehicleType,
      vehiclePlate,
      zone,
      emergencyContactName,
      emergencyContactPhone,
      licensePhotoUrl: safeLicenseUrl,
      onboardingCompleted: false,
      mustChangePassword: true,
      onboardedByAdminAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString()
    };

    const { data: authData, error: authErr } = await supabase.auth.admin.createUser({
      email,
      password,
      phone,
      email_confirm: true,
      user_metadata: { firstName, lastName, phone, role: 'driver' }
    });

    if (authErr || !authData?.user) {
      return res.status(400).json({
        success: false,
        message: authErr?.message || 'Failed to create rider auth account'
      });
    }

    const createdId = authData.user.id;
    const { data: created, error: createErr } = await supabase
      .from('users')
      .update({
        first_name: firstName,
        last_name: lastName,
        phone,
        role: 'driver',
        is_email_verified: true,
        is_active: true,
        preferences: {
          currency: 'NGN',
          language: 'en',
          notifications: { email: true, sms: true, push: true, marketing: false },
          driverProfile
        },
        updated_at: new Date().toISOString()
      })
      .eq('id', createdId)
      .select('id, first_name, last_name, email, phone, role, is_active, preferences, created_at')
      .single();

    if (createErr) {
      await supabase.auth.admin.deleteUser(createdId).catch(() => undefined);
      throw createErr;
    }

    await logAdminAction(req, 'driver_onboarded', 'user', created.id, {
      email,
      vehicleType,
      vehiclePlate,
      zone
    });

    res.status(201).json({
      success: true,
      message: `Rider ${firstName} ${lastName} onboarded successfully`,
      driver: {
        id: created.id,
        first_name: created.first_name,
        last_name: created.last_name,
        email: created.email,
        phone: created.phone,
        is_active: created.is_active !== false,
        ...driverProfile,
        activeRuns: 0,
        completedRuns: 0,
        created_at: created.created_at
      }
    });
  } catch (error) {
    logger.error('Admin create driver error:', error);
    res.status(500).json({ success: false, message: 'Failed to create rider account' });
  }
});

// @route   PATCH /api/v1/admin/drivers/:id
// @desc    Update rider vehicle profile, availability, or active status
// @access  Admin
router.patch('/drivers/:id', async (req, res) => {
  try {
    const { data: driver, error: fetchErr } = await supabase
      .from('users')
      .select('id, role, is_active, phone, preferences')
      .eq('id', req.params.id)
      .maybeSingle();

    if (fetchErr || !driver) {
      return res.status(404).json({ success: false, message: 'Rider not found' });
    }

    const prefs = driver.preferences && typeof driver.preferences === 'object' ? { ...driver.preferences } : {};
    const currentProfile = prefs.driverProfile && typeof prefs.driverProfile === 'object' ? { ...prefs.driverProfile } : {};

    if (req.body.vehicleType !== undefined) currentProfile.vehicleType = String(req.body.vehicleType).trim();
    if (req.body.vehiclePlate !== undefined) currentProfile.vehiclePlate = String(req.body.vehiclePlate).trim().toUpperCase();
    if (req.body.zone !== undefined) currentProfile.zone = String(req.body.zone).trim();
    if (['online', 'busy', 'offline'].includes(req.body.availabilityStatus)) {
      currentProfile.availabilityStatus = req.body.availabilityStatus;
      currentProfile.lastActiveAt = new Date().toISOString();
    }

    prefs.driverProfile = currentProfile;

    const updates = {
      preferences: prefs,
      updated_at: new Date().toISOString()
    };
    if (typeof req.body.isActive === 'boolean') updates.is_active = req.body.isActive;
    if (typeof req.body.phone === 'string' && req.body.phone.trim()) updates.phone = req.body.phone.trim();

    const { error: saveErr } = await supabase
      .from('users')
      .update(updates)
      .eq('id', driver.id);

    if (saveErr) throw saveErr;

    await logAdminAction(req, 'driver_updated', 'user', driver.id, {
      availabilityStatus: currentProfile.availabilityStatus,
      vehicleType: currentProfile.vehicleType,
      isActive: updates.is_active
    });

    res.json({ success: true, message: 'Rider profile updated', driverProfile: currentProfile });
  } catch (error) {
    logger.error('Admin update driver error:', error);
    res.status(500).json({ success: false, message: 'Failed to update rider' });
  }
});

// @route   POST /api/v1/admin/users/:id/sync-crypto-deposits
// @desc    Reconcile a customer's confirmed Quidax deposits & sub-account wallet balances
// @access  Admin
router.post('/users/:id/sync-crypto-deposits', async (req, res) => {
  try {
    const summary = await syncUserCryptoDeposits(req.params.id);
    res.json(summary);
  } catch (error) {
    logger.error('Admin sync crypto deposits error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to sync customer crypto deposits'
    });
  }
});

// @route   POST /api/v1/admin/users/:id/reset-pin
// @desc    Clear user's transaction PIN so they can set a new one
// @access  Admin
router.post('/users/:id/reset-pin', async (req, res) => {
  try {
    const { data: targetUser } = await supabase.from('users').select('id, role').eq('id', req.params.id).maybeSingle();
    if (!targetUser) return res.status(404).json({ success: false, message: 'User not found' });
    if (['admin', 'super_admin'].includes(targetUser.role) && req.user.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Access denied: Only a super admin can reset an admin PIN' });
    }

    const { data: user, error } = await supabase
      .from('users')
      .update({ transaction_pin: null, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select('id, email')
      .maybeSingle();

    if (error || !user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await createNotification({
      user: user.id,
      type: 'security',
      title: 'Transaction PIN Reset',
      message: 'An administrator has reset your Transaction PIN. Please set a new 4-digit PIN in Settings before transacting.',
      relatedTo: { table: 'users', id: user.id }
    }).catch(() => undefined);

    logger.info(`Admin ${req.user.email} reset transaction PIN for ${user.email}`);
    void logAdminAction(req, 'user.pin_reset', 'user', user.id, { email: user.email });
    res.json({ success: true, message: 'Transaction PIN cleared. Customer can now set a new PIN.' });
  } catch (error) {
    logger.error('Admin reset user PIN error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset transaction PIN' });
  }
});

// @route   POST /api/v1/admin/users/:id/notify
// @desc    Send direct notification to a user
// @access  Admin
router.post('/users/:id/notify', async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    const message = String(req.body.message || '').trim();
    if (!title || !message) {
      return res.status(400).json({ success: false, message: 'Title and message are required' });
    }

    const result = await createNotification({
      user: req.params.id,
      type: req.body.type || 'account',
      title,
      message,
      relatedTo: { table: 'users', id: req.params.id },
      channels: {
        inApp: true,
        email: Boolean(req.body.sendEmail),
        sms: Boolean(req.body.sendSms)
      }
    });

    if (!result?.success) {
      return res.status(400).json({ success: false, message: result?.error || 'Failed to send notification' });
    }

    res.json({ success: true, message: 'Notification sent to customer' });
  } catch (error) {
    logger.error('Admin notify user error:', error);
    res.status(500).json({ success: false, message: 'Failed to send notification' });
  }
});

// @route   POST /api/v1/admin/users/:id/suspend
// @desc    Suspend user
// @access  Admin
router.post('/users/:id/suspend', async (req, res) => {
  try {
    if (req.params.id === req.user.id) {
      return res.status(400).json({ success: false, message: 'You cannot suspend your own account' });
    }
    const { data: targetUser } = await supabase.from('users').select('id, role').eq('id', req.params.id).maybeSingle();
    if (!targetUser) return res.status(404).json({ success: false, message: 'User not found' });
    if (['admin', 'super_admin'].includes(targetUser.role) && req.user.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Access denied: Only a super admin can suspend an administrative account' });
    }

    const { reason } = req.body;
    
    const { data: user, error } = await supabase
      .from('users')
      .update({ is_active: false })
      .eq('id', req.params.id)
      .select()
      .single();

    if (error || !user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    logger.info(`Admin ${req.user.email} suspended user ${user.email}: ${reason || 'No reason provided'}`);
    void logAdminAction(req, 'user.suspend', 'user', user.id, { reason: reason || 'No reason provided' });

    await createNotification({
      user_id: user.id,
      type: 'account',
      title: 'Account Suspended',
      message: `Your account has been suspended. Reason: ${reason || 'Administrative review'}`,
      related_to: { table: 'users', id: user.id }
    }).catch(err => logger.error('User suspension notification error:', err));

    res.json({ success: true, message: 'User suspended' });
  } catch (error) {
    logger.error('Admin suspend user error:', error);
    res.status(500).json({ success: false, message: 'Failed to suspend user' });
  }
});

// @route   POST /api/v1/admin/users/:id/wallet-adjust
// @desc    Manually credit or debit a user's wallet with audit trail
// @access  Admin
router.post('/users/:id/wallet-adjust', authorize('super_admin'), async (req, res) => {
  try {
    if (req.params.id === req.user.id) {
      return res.status(400).json({ success: false, message: 'Administrators cannot adjust their own wallet balance' });
    }
    const { type, amount, reason } = req.body;
    const numericAmount = parsePositiveNumber(amount);
    const normalizedType = normalizeAdminText(type).toLowerCase();
    const explanation = normalizeAdminText(reason);

    if (!['credit', 'debit'].includes(normalizedType)) {
      return res.status(400).json({ success: false, message: 'Adjustment type must be credit or debit' });
    }
    if (!numericAmount || numericAmount <= 0) {
      return res.status(400).json({ success: false, message: 'A positive adjustment amount is required' });
    }
    if (!explanation) {
      return res.status(400).json({ success: false, message: 'A reason for wallet adjustment is required' });
    }

    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id,email,first_name,last_name')
      .eq('id', req.params.id)
      .maybeSingle();

    if (userError || !user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const reference = adminReference('NADI-ADJ-ADMIN');
    let rpcResult = null;

    if (normalizedType === 'credit') {
      const { data, error } = await supabase.rpc('execute_wallet_credit', {
        p_user_id: user.id,
        p_amount: numericAmount,
        p_ref: reference,
        p_type: 'admin_adjustment',
        p_category: 'wallet',
        p_description: `Admin Credit: ${explanation}`,
        p_details: {
          adjustedBy: req.user.id,
          adminEmail: req.user.email,
          reason: explanation,
          type: 'credit'
        }
      });
      if (error || !data?.success) {
        return res.status(400).json({ success: false, message: error?.message || 'Failed to credit user wallet' });
      }
      rpcResult = data;
    } else {
      const { data, error } = await supabase.rpc('execute_wallet_debit', {
        p_user_id: user.id,
        p_amount: numericAmount,
        p_ref: reference,
        p_type: 'admin_adjustment',
        p_category: 'wallet',
        p_description: `Admin Debit: ${explanation}`,
        p_details: {
          adjustedBy: req.user.id,
          adminEmail: req.user.email,
          reason: explanation,
          type: 'debit'
        }
      });
      if (error || !data?.success) {
        return res.status(400).json({ success: false, message: error?.message || 'Failed to debit user wallet. Insufficient balance.' });
      }
      rpcResult = data;
    }

    // Mark transaction completed
    if (rpcResult?.tx_id) {
      await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString()
        })
        .eq('id', rpcResult.tx_id);
    }

    // Notify the user
    await createNotification({
      user_id: user.id,
      type: 'wallet',
      title: normalizedType === 'credit' ? 'Wallet Credited' : 'Wallet Debited',
      message: `Your wallet was ${normalizedType}ed with ₦${numericAmount.toLocaleString()}. Reason: ${explanation}`,
      related_to: { table: 'transactions', id: rpcResult.tx_id }
    }).catch(err => logger.error('Wallet adjust notification error:', err));

    logger.info(`Admin ${req.user.email} adjusted wallet for ${user.email} (${normalizedType} ₦${numericAmount}): ${explanation}`);
    await logAdminAction(req, 'user.wallet_adjust', 'user', user.id, { type: normalizedType, amount: numericAmount, reason: explanation, reference }, { critical: true });

    res.json({
      success: true,
      message: `User wallet successfully ${normalizedType}ed`,
      reference,
      transactionId: rpcResult.tx_id,
      balance: rpcResult.balance
    });
  } catch (error) {
    logger.error('Admin wallet adjustment error:', error);
    res.status(500).json({ success: false, message: 'Failed to adjust user wallet' });
  }
});

// @route   GET /api/v1/admin/transactions
// @desc    Get all transactions
// @access  Admin
router.get('/transactions', async (req, res) => {
  try {
    const { page = 1, limit = 20, status, type, category, search } = req.query;
    let query = supabase.from('transactions').select('*, user:users(first_name, last_name, email, phone)', { count: 'exact' });

    if (status && status !== 'all') query = query.eq('status', status);
    if (type && type !== 'all') query = query.eq('type', type);
    if (category && category !== 'all') query = query.eq('category', category);
    if (search) {
      const needle = sanitizePostgrestSearch(search);
      if (needle) {
        query = query.or(`reference.ilike.%${needle}%,description.ilike.%${needle}%`);
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const startIdx = (pageNum - 1) * limitNum;
    const endIdx = startIdx + limitNum - 1;

    const { data: transactions, count: total, error } = await query
      .order('created_at', { ascending: false })
      .range(startIdx, endIdx);

    if (error) throw error;

    res.json({
      success: true,
      transactions,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    });
  } catch (error) {
    logger.error('Admin get transactions error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch transactions' });
  }
});

// @route   GET /api/v1/admin/transactions/:id
// @desc    Get transaction details
// @access  Admin
router.get('/transactions/:id', async (req, res) => {
  try {
    const { data: transaction, error } = await supabase
      .from('transactions')
      .select('*, user:users(first_name, last_name, email, phone)')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error || !transaction) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }

    res.json({ success: true, transaction });
  } catch (error) {
    logger.error('Admin get transaction error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch transaction' });
  }
});

// @route   PATCH /api/v1/admin/transactions/:id/status
// @desc    Update/resolve transaction status
// @access  Admin
router.patch('/transactions/:id/status', async (req, res) => {
  try {
    const { status, note } = req.body;
    const allowed = ['completed', 'failed', 'reversed', 'pending'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid transaction status' });
    }

    const { data: tx, error: fetchErr } = await supabase
      .from('transactions')
      .select('*, user:users(id, email, first_name, last_name)')
      .eq('id', req.params.id)
      .maybeSingle();

    if (fetchErr || !tx) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }

    if (status !== tx.status) {
      return res.status(409).json({ success:false, message:'Use the order or provider reconciliation workflow to change a financial transaction.' });
    }
    const updates = {
      status,
      metadata: {
        ...(tx.metadata || {}),
        resolvedBy: req.user.id,
        resolvedAt: new Date().toISOString(),
        adminNote: note || null
      },
      updated_at: new Date().toISOString()
    };

    if (status === 'completed' && !tx.completed_at) {
      updates.completed_at = new Date().toISOString();
    }

    const { data: updated, error: updateErr } = await supabase
      .from('transactions')
      .update(updates)
      .eq('id', tx.id)
      .select('*, user:users(first_name, last_name, email, phone)')
      .single();

    if (updateErr) throw updateErr;

    // Send user notification on transaction resolution
    if (tx.user_id) {
      await createNotification({
        user_id: tx.user_id,
        type: 'transaction',
        title: `Transaction ${status.toUpperCase()}`,
        message: `Your transaction ${tx.reference || tx.id} for ₦${Number(tx.amount || 0).toLocaleString()} is now marked as ${status}.`,
        related_to: { table: 'transactions', id: tx.id }
      }).catch(err => logger.error('Transaction resolution notification error:', err));
    }

    logger.info(`Admin ${req.user.email} updated transaction ${tx.reference || tx.id} to ${status}: ${note || ''}`);

    res.json({ success: true, message: `Transaction status updated to ${status}`, transaction: updated });
  } catch (error) {
    logger.error('Admin update transaction status error:', error);
    res.status(500).json({ success: false, message: 'Failed to update transaction status' });
  }
});

// @route   GET /api/v1/admin/orders
// @desc    Get manual-operations orders across gift card sales, logistics, and fuel
// @access  Admin
router.get('/orders', async (req, res) => {
  try {
    const [giftcardsRes, logisticsRes, fuelRes] = await Promise.all([
      supabase
        .from('user_giftcards')
        .select('*, user:users(first_name,last_name,email,phone)')
        .eq('type', 'sell')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('logistics_orders')
        .select('*, user:users(first_name,last_name,email,phone)')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('fuel_orders')
        .select('*, user:users(first_name,last_name,email,phone)')
        .order('created_at', { ascending: false })
        .limit(50)
    ]);

    const firstError = giftcardsRes.error || logisticsRes.error || fuelRes.error;
    if (firstError) throw firstError;

    const orders = [
      ...(giftcardsRes.data || []).map(order => ({
        id: order.id,
        module: 'giftcards',
        type: 'Gift Card Sale',
        status: order.status,
        amount: Number(order.payout_amount || 0),
        user: order.user,
        created_at: order.created_at,
        raw: order
      })),
      ...(logisticsRes.data || []).map(order => ({
        id: order.id,
        module: 'logistics',
        type: 'Delivery',
        status: order.status,
        amount: Number(order.pricing?.total || order.pricing?.totalAmount || 0),
        user: order.user,
        created_at: order.created_at,
        raw: order
      })),
      ...(fuelRes.data || []).map(order => ({
        id: order.id,
        module: 'fuel',
        type: order.order_type === 'gas' ? 'Gas Delivery' : 'Fuel Delivery',
        status: order.status,
        amount: Number(order.pricing?.total || 0),
        user: order.user,
        created_at: order.created_at,
        raw: order
      }))
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    res.json({ success: true, orders });
  } catch (error) {
    logger.error('Admin get orders error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch operation orders' });
  }
});

router.get('/giftcards/sales', async (req, res) => {
  try {
    const { status } = req.query;
    let query = supabase
      .from('user_giftcards')
      .select('*, user:users(first_name,last_name,email,phone)')
      .eq('type', 'sell')
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);

    const { data: sales, error } = await query;
    if (error) throw error;

    res.json({ success: true, sales: sales || [] });
  } catch (error) {
    logger.error('Admin get gift card sales error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch gift card sales' });
  }
});

router.post('/giftcards/sales', async (req, res) => {
  try {
    const {
      userId,
      cardType,
      cardValue,
      cardCurrency = 'USD',
      rate,
      cardCode,
      cardPin,
      cardImage,
      note
    } = req.body;

    const targetUserId = normalizeAdminText(userId);
    const normalizedCardType = normalizeAdminText(cardType).toLowerCase();
    const numericValue = parsePositiveNumber(cardValue);

    if (!targetUserId || !normalizedCardType || !numericValue) {
      return res.status(400).json({ success: false, message: 'User, card type and card value are required' });
    }

    const { data: targetUser, error: userError } = await supabase
      .from('users')
      .select('id,email,first_name,last_name')
      .eq('id', targetUserId)
      .maybeSingle();

    if (userError || !targetUser) {
      return res.status(404).json({ success: false, message: 'Target user not found' });
    }

    const settings = await readOperationalSettings();
    const currency = String(cardCurrency || 'USD').toUpperCase();
    const settingsRate = settings.giftcards?.rates?.[normalizedCardType]?.[currency];
    const numericRate = parsePositiveNumber(rate, Number(settingsRate || 0));
    if (!numericRate) {
      return res.status(400).json({ success: false, message: 'A valid gift card rate is required' });
    }

    const payoutAmount = numericValue * numericRate;
    const reference = adminReference('GFT-ADMIN');
    const { data: sale, error } = await supabase
      .from('user_giftcards')
      .insert({
        user_id: targetUserId,
        type: 'sell',
        card_type: normalizedCardType,
        card_value: numericValue,
        card_currency: currency,
        card_code: cardCode || null,
        card_pin: cardPin || null,
        card_image: cardImage || null,
        rate: numericRate,
        payout_amount: payoutAmount,
        payout_currency: 'NGN',
        status: 'pending_review',
        review: {
          reference,
          source: 'admin_assisted',
          createdBy: req.user.id,
          createdAt: new Date().toISOString(),
          note: note || null
        }
      })
      .select('*, user:users(first_name,last_name,email,phone)')
      .single();

    if (error) throw error;

    await createNotification({
      user_id: targetUserId,
      type: 'giftcard',
      title: 'Gift Card Trade Submitted',
      message: `An admin submitted your ${currency} ${numericValue} ${normalizedCardType} gift card for review.`,
      related_to: { table: 'user_giftcards', id: sale.id }
    }).catch(err => logger.error('Admin gift card sale notification error:', err));

    res.status(201).json({ success: true, message: 'Gift card sale submitted for review', sale });
  } catch (error) {
    logger.error('Admin create gift card sale error:', error);
    res.status(500).json({ success: false, message: 'Failed to create gift card sale' });
  }
});

router.post('/giftcards/sales/:id/approve', async (req, res) => {
  const { data, error } = await supabase.rpc('review_giftcard_sale', {
    p_card_id:req.params.id, p_actor_id:req.user.id, p_approve:true, p_note:req.body.note || null
  });
  if (error || !data?.success) return res.status(400).json({ success:false, message:error?.message || 'Review failed' });
  return res.json({ ...data, message:'Gift card review completed' });
});

router.post('/giftcards/sales/:id/reject', async (req, res) => {
  const { data, error } = await supabase.rpc('review_giftcard_sale', {
    p_card_id:req.params.id, p_actor_id:req.user.id, p_approve:false, p_note:req.body.note || req.body.reason || null
  });
  if (error || !data?.success) return res.status(400).json({ success:false, message:error?.message || 'Review failed' });
  void logAdminAction(req, 'giftcard.reject', 'user_giftcards', req.params.id, { note: req.body.note || req.body.reason || null });
  return res.json({ ...data, message:'Gift card review completed' });
});

router.put('/giftcards/rates/:cardType', authorize('super_admin'), async (req, res) => {
  try {
    const { cardType } = req.params;
    const { rate, currency = 'USD' } = req.body;
    const numericRate = Number(rate);

    if (!numericRate || numericRate <= 0) {
      return res.status(400).json({ success: false, message: 'A positive rate is required' });
    }

    const settings = await readOperationalSettings();
    const giftcards = settings.giftcards || DEFAULT_OPERATIONAL_SETTINGS.giftcards;
    const rates = giftcards.rates || {};
    const cardRates = rates[cardType] || {};

    const nextGiftcards = {
      ...giftcards,
      rates: {
        ...rates,
        [cardType]: {
          ...cardRates,
          [String(currency).toUpperCase()]: numericRate
        }
      }
    };

    const { error } = await supabase
      .from('operational_settings')
      .upsert({
        key: 'giftcards',
        value: nextGiftcards,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      }, { onConflict: 'key' });

    if (error) throw error;

    res.json({ success: true, message: 'Gift card rate updated', giftcards: nextGiftcards });
  } catch (error) {
    logger.error('Admin update gift card rate error:', error);
    res.status(500).json({ success: false, message: 'Failed to update gift card rate' });
  }
});

router.get('/fuel/orders', async (req, res) => {
  try {
    const { status } = req.query;
    let query = supabase
      .from('fuel_orders')
      .select('*, user:users(first_name,last_name,email,phone)')
      .order('created_at', { ascending: false });

    if (status) query = query.eq('status', status);

    const { data: orders, error } = await query;
    if (error) throw error;

    res.json({ success: true, orders: orders || [] });
  } catch (error) {
    logger.error('Admin get fuel orders error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch fuel orders' });
  }
});

router.post('/logistics/shipments', async (req, res) => {
  try {
    const {
      userId,
      pickupAddress,
      deliveryAddress,
      recipientName,
      recipientPhone,
      itemDescription,
      weight,
      serviceType = 'standard',
      deliveryCategory = 'parcel',
      deliveryMode = 'door_to_door',
      scheduledDate,
      assignedTo,
      notes
    } = req.body;

    const targetUserId = normalizeAdminText(userId);
    const pickup = normalizeAdminText(pickupAddress);
    const delivery = normalizeAdminText(deliveryAddress);
    const recipient = normalizeAdminText(recipientName);
    const phone = normalizeAdminText(recipientPhone);
    const description = normalizeAdminText(itemDescription);
    const weightNum = parsePositiveNumber(weight);

    if (!targetUserId || !pickup || !delivery || !recipient || !phone || !description || !weightNum) {
      return res.status(400).json({ success: false, message: 'User, pickup, delivery, recipient, item and weight are required' });
    }

    const { data: targetUser, error: userError } = await supabase
      .from('users')
      .select('id,email,first_name,last_name')
      .eq('id', targetUserId)
      .maybeSingle();

    if (userError || !targetUser) {
      return res.status(404).json({ success: false, message: 'Target user not found' });
    }

    const baseRate = Math.max(1500, weightNum * 500);
    let amount = baseRate;
    if (serviceType === 'express') amount = baseRate * 1.5;
    if (serviceType === 'sameDay') amount = baseRate * 2.5;
    if (deliveryMode === 'interstate') amount += 3000;
    if (deliveryCategory === 'document') amount = Math.max(1000, amount - 500);

    const orderNumber = adminReference('NADI-LOG-ADMIN');
    const status = assignedTo ? 'accepted' : 'pending';
    const { data: order, error } = await supabase
      .from('logistics_orders')
      .insert({
        order_number: orderNumber,
        user_id: targetUserId,
        transaction_id: null,
        pickup: { address: pickup, coordinates: null, isWhat3words: false },
        delivery: { address: delivery, coordinates: null, isWhat3words: false, recipientName: recipient, recipientPhone: phone },
        items: [{ description, weight: weightNum, category: deliveryCategory }],
        package: { weight: weightNum, serviceType, deliveryCategory, deliveryMode, scheduledDate: scheduledDate ? new Date(scheduledDate).toISOString() : null },
        pricing: { baseAmount: amount, insurance: 0, total: amount, paymentMethod: 'admin_created', paymentStatus: 'manual_or_unpaid' },
        insurance: { optedIn: false },
        status,
        assigned_to: assignedTo || null,
        tracking: {
          status,
          logs: [{
            status,
            timestamp: new Date().toISOString(),
            message: assignedTo ? `Admin created and assigned shipment to ${assignedTo}` : 'Admin created delivery request',
            actorId: req.user.id,
            note: notes || null
          }]
        }
      })
      .select('*, user:users(first_name,last_name,email,phone)')
      .single();

    if (error) throw error;

    await createNotification({
      user_id: targetUserId,
      type: 'order',
      title: 'Delivery Request Created',
      message: `An admin created delivery request ${orderNumber} for you.`,
      related_to: { table: 'logistics_orders', id: order.id }
    }).catch(err => logger.error('Admin delivery creation notification error:', err));

    res.status(201).json({ success: true, message: 'Delivery request created', order });
  } catch (error) {
    logger.error('Admin create delivery order error:', error);
    res.status(500).json({ success: false, message: 'Failed to create delivery request' });
  }
});

router.get('/reports/overview', async (req,res) => {
  const days = Math.min(Math.max(Number.parseInt(req.query.days || '90',10) || 90,7),365);
  const {data,error} = await supabase.rpc('admin_report_overview',{ p_since:new Date(Date.now()-days*86400000).toISOString() });
  if (error) return res.status(500).json({success:false,message:'Report unavailable'});
  return res.json({success:true,...data,range:{...data.range,days}});
});

router.post('/fuel/orders', async (req, res) => {
  try {
    const {
      userId,
      type,
      subtype,
      quantity,
      deliveryAddress,
      phoneNumber,
      priority = 'normal',
      scheduledDate,
      customerNotes,
      assignedTo
    } = req.body;

    const targetUserId = normalizeAdminText(userId);
    const normalizedType = normalizeAdminText(type);
    const normalizedSubtype = normalizeAdminText(subtype);
    const qtyNum = parsePositiveNumber(quantity);
    const address = normalizeAdminText(deliveryAddress);

    if (!targetUserId || !['fuel', 'gas'].includes(normalizedType) || !normalizedSubtype || !qtyNum || !address || !normalizeAdminText(phoneNumber)) {
      return res.status(400).json({ success: false, message: 'User, type, subtype, quantity, address and phone number are required' });
    }

    const { data: targetUser, error: userError } = await supabase
      .from('users')
      .select('id,email,first_name,last_name')
      .eq('id', targetUserId)
      .maybeSingle();

    if (userError || !targetUser) {
      return res.status(404).json({ success: false, message: 'Target user not found' });
    }

    const settings = await readOperationalSettings();
    const fuelSettings = settings.fuel || DEFAULT_OPERATIONAL_SETTINGS.fuel;
    const priceRecord = normalizedType === 'fuel'
      ? fuelSettings.fuel?.[normalizedSubtype]
      : fuelSettings.gas?.[normalizedSubtype];

    if (!priceRecord?.price) {
      return res.status(400).json({ success: false, message: 'Invalid fuel/gas subtype' });
    }

    const itemAmount = Number(priceRecord.price) * qtyNum;
    const deliveryFee = Number(fuelSettings.deliveryFee || 0);
    const total = itemAmount + deliveryFee;
    const orderNumber = adminReference('NADI-FUEL-ADMIN');
    const status = assignedTo ? 'accepted' : 'pending';

    const { data: order, error } = await supabase
      .from('fuel_orders')
      .insert({
        order_number: orderNumber,
        user_id: targetUserId,
        transaction_id: null,
        order_type: normalizedType,
        fuel_details: normalizedType === 'fuel' ? { subtype: normalizedSubtype, quantity: qtyNum, unitPrice: Number(priceRecord.price) } : null,
        gas_details: normalizedType === 'gas' ? { subtype: normalizedSubtype, quantity: qtyNum, unitPrice: Number(priceRecord.price) } : null,
        delivery_address: { address, coordinates: null, isWhat3words: false },
        contact_phone: phoneNumber,
        pricing: { itemAmount, deliveryFee, total, paymentMethod: 'admin_created', paymentStatus: 'manual_or_unpaid' },
        status,
        priority,
        assigned_driver: assignedTo || null,
        scheduled_date: scheduledDate ? new Date(scheduledDate).toISOString() : null,
        customer_notes: customerNotes || null,
        admin_notes: `Created by admin ${req.user.email || req.user.id}`,
        tracking: {
          status,
          logs: [{
            status,
            timestamp: new Date().toISOString(),
            message: assignedTo ? `Admin created and assigned order to ${assignedTo}` : 'Admin created fuel/gas request',
            actorId: req.user.id
          }]
        }
      })
      .select('*, user:users(first_name,last_name,email,phone)')
      .single();

    if (error) throw error;

    await createNotification({
      user_id: targetUserId,
      type: 'order',
      title: 'Fuel/Gas Request Created',
      message: `An admin created fuel/gas request ${orderNumber} for you.`,
      related_to: { table: 'fuel_orders', id: order.id }
    }).catch(err => logger.error('Admin fuel creation notification error:', err));

    res.status(201).json({ success: true, message: 'Fuel/gas request created', order });
  } catch (error) {
    logger.error('Admin create fuel order error:', error);
    res.status(500).json({ success: false, message: 'Failed to create fuel/gas request' });
  }
});

router.patch('/fuel/orders/:id/status', async (req, res) => {
  try {
    const { status, note, assignedTo, proofUrl } = req.body;
    const allowed = ['accepted', 'dispatched', 'delivered', 'cancelled'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid fuel order status' });
    }

    const { data: order, error: orderError } = await supabase
      .from('fuel_orders')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (orderError || !order) return res.status(404).json({ success: false, message: 'Fuel order not found' });
    if (FUEL_TERMINAL_STATUSES.includes(order.status)) {
      return res.status(400).json({ success: false, message: `Order is already ${order.status}` });
    }
    if (!isValidFuelTransition(order.status, status)) {
      return res.status(400).json({
        success: false,
        message: `Fuel order cannot transition from ${order.status} to ${status}`
      });
    }
    if (status === 'dispatched' && !(assignedTo || order.assigned_driver)) {
      return res.status(400).json({ success: false, message: 'Assign an operator before dispatching this order' });
    }

    const refundResult = null;
    if (status === 'cancelled') {
      const { data, error } = await supabase.rpc('cancel_fulfillment_order', {
        p_kind: 'fuel', p_order_id: order.id, p_actor_id: req.user.id,
        p_reason: note || 'Order cancelled by administrator'
      });
      if (error || !data?.success) return res.status(400).json({ success: false, message: error?.message || 'Cancellation failed' });
      return res.json({ ...data, order: data.order, message: 'Order cancelled and funds refunded' });
    }

    let safeProofUrl = null;
    if (proofUrl) {
      const { validateSafeAssetRef } = require('../utils/uploadGuard');
      const proofCheck = validateSafeAssetRef(proofUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!proofCheck.ok) {
        return res.status(400).json({ success: false, message: proofCheck.message });
      }
      safeProofUrl = proofCheck.value;
    }

    const proof = safeProofUrl ? {
      ...(order.delivery_proof || {}),
      url: safeProofUrl,
      proofUrl: safeProofUrl,
      recordedBy: req.user.id,
      recordedAt: new Date().toISOString()
    } : order.delivery_proof;

    const tracking = appendTrackingLog(
      order,
      status,
      note || `Fuel order marked ${status.replaceAll('_', ' ')}`,
      req.user.id,
      note
    );

    const updates = {
      status,
      assigned_driver: assignedTo || order.assigned_driver || null,
      delivery_proof: proof,
      admin_notes: note || order.admin_notes || null,
      tracking,
      updated_at: new Date().toISOString()
    };

    if (status === 'cancelled') {
      updates.cancellation = {
        ...(order.cancellation || {}),
        cancelledBy: req.user.id,
        cancelledAt: new Date().toISOString(),
        reason: note || 'Cancelled by admin',
        refund: refundResult
      };
    }

    const { data: updated, error: updateError } = await supabase
      .from('fuel_orders')
      .update(updates)
      .eq('id', order.id)
      .eq('status', order.status)
      .select()
      .single();

    if (updateError) throw updateError;

    await createNotification({
      user_id: order.user_id,
      type: 'order',
      title: `Fuel Order ${status.replaceAll('_', ' ')}`,
      message: fuelStatusMessage(status, order.order_number),
      related_to: { table: 'fuel_orders', id: order.id }
    }).catch(err => logger.error('Fuel admin status notification error:', err));

    // Notify assigned rider if newly assigned or reassigned
    const effectiveDriver = assignedTo || null;
    if (effectiveDriver && effectiveDriver !== order.assigned_driver) {
      try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveDriver);
        const { data: riderRow } = await supabase
          .from('users')
          .select('id')
          .eq(isUuid ? 'id' : 'email', effectiveDriver)
          .maybeSingle();

        if (riderRow?.id) {
          await createNotification({
            user_id: riderRow.id,
            type: 'logistics',
            title: 'New Fuel Delivery Assigned',
            message: `Fuel/Gas order ${order.order_number} has been assigned to you. Open the Rider Portal to proceed.`,
            related_to: { table: 'fuel_orders', id: order.id }
          }).catch(() => undefined);
        }
      } catch {
        // Non-blocking rider notification lookup
      }
    }

    res.json({
      success: true,
      message: status === 'cancelled' ? 'Fuel order cancelled and refunded' : 'Fuel order status updated',
      order: updated,
      refund: refundResult
    });
  } catch (error) {
    logger.error('Admin update fuel order status error:', error);
    res.status(500).json({ success: false, message: 'Failed to update fuel order status' });
  }
});

router.get('/support/tickets', async (req, res) => {
  try {
    const { status, priority, category, search, limit = 100 } = req.query;
    let query = supabase
      .from('support_tickets')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(Math.min(100, Math.max(1, parseInt(limit, 10) || 100)));

    if (status && status !== 'all') query = query.eq('status', status);
    if (priority && priority !== 'all') query = query.eq('priority', priority);
    if (category && category !== 'all') query = query.eq('category', category);
    if (search) {
      const needle = sanitizePostgrestSearch(search);
      if (needle) {
        query = query.or(`reference.ilike.%${needle}%,subject.ilike.%${needle}%,message.ilike.%${needle}%`);
      }
    }

    const { data: tickets, error } = await query;
    if (error) throw error;

    const rows = tickets || [];
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const userIds = Array.from(new Set(
      rows.flatMap((t) => [
        t.user_id,
        t.assigned_to && uuidRegex.test(String(t.assigned_to)) ? String(t.assigned_to) : null
      ]).filter(Boolean)
    ));

    const userMap = new Map();
    if (userIds.length > 0) {
      try {
        const { data: relatedUsers } = await supabase
          .from('users')
          .select('id, first_name, last_name, email, phone, role')
          .in('id', userIds);
        for (const u of relatedUsers || []) {
          userMap.set(u.id, u);
        }
      } catch (lookupErr) {
        logger.warn('Support ticket user enrichment skipped:', lookupErr.message);
      }
    }

    const enriched = rows.map((t) => {
      const customer = userMap.get(t.user_id) || null;
      const assignedUser = t.assigned_to && uuidRegex.test(String(t.assigned_to)) ? userMap.get(String(t.assigned_to)) : null;
      const assignedLabel = assignedUser
        ? (`${assignedUser.first_name || ''} ${assignedUser.last_name || ''}`.trim() || assignedUser.email)
        : t.assigned_to;
      return sanitizeSupportTicket({
        ...t,
        user: customer,
        assigned_to_label: assignedLabel || null,
        assigned_to_email: assignedUser?.email || (t.assigned_to && String(t.assigned_to).includes('@') ? String(t.assigned_to) : null)
      });
    });

    res.json({
      success: true,
      tickets: enriched
    });
  } catch (error) {
    logger.error('Admin get support tickets error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch support tickets' });
  }
});

async function attachSupportTicketUsers(ticket) {
  if (!ticket) return ticket;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ids = [ticket.user_id];
  if (ticket.assigned_to && uuidRegex.test(String(ticket.assigned_to))) {
    ids.push(String(ticket.assigned_to));
  }
  const map = new Map();
  try {
    const { data: usersRows } = await supabase
      .from('users')
      .select('id, first_name, last_name, email, phone, role')
      .in('id', Array.from(new Set(ids.filter(Boolean))));
    for (const u of usersRows || []) {
      map.set(u.id, u);
    }
  } catch (_) {
    // Non-blocking enrichment
  }
  const customer = map.get(ticket.user_id) || null;
  const assignedUser = ticket.assigned_to && uuidRegex.test(String(ticket.assigned_to)) ? map.get(String(ticket.assigned_to)) : null;
  const assignedLabel = assignedUser
    ? (`${assignedUser.first_name || ''} ${assignedUser.last_name || ''}`.trim() || assignedUser.email)
    : ticket.assigned_to;
  return sanitizeSupportTicket({
    ...ticket,
    user: customer,
    assigned_to_label: assignedLabel || null,
    assigned_to_email: assignedUser?.email || (ticket.assigned_to && String(ticket.assigned_to).includes('@') ? String(ticket.assigned_to) : null)
  });
}

router.patch('/support/tickets/:id', async (req, res) => {
  try {
    const allowedStatuses = ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'];
    const allowedPriorities = ['low', 'normal', 'high', 'urgent'];
    const updates = {};

    const { data: existing, error: existingErr } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (existingErr || !existing) {
      return res.status(404).json({ success: false, message: 'Support ticket not found' });
    }

    if (req.body.status) {
      if (!allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid support ticket status' });
      }
      updates.status = req.body.status;
      if (req.body.status === 'closed') updates.closed_at = new Date().toISOString();
    }

    if (req.body.priority) {
      if (!allowedPriorities.includes(req.body.priority)) {
        return res.status(400).json({ success: false, message: 'Invalid support ticket priority' });
      }
      updates.priority = req.body.priority;
    }

    let resolvedAssignedUuid = null;
    if (req.body.assignedTo !== undefined) {
      const rawAssigned = String(req.body.assignedTo || '').trim();
      updates.assigned_to = rawAssigned || null;
      if (rawAssigned) {
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (uuidRegex.test(rawAssigned)) {
          resolvedAssignedUuid = rawAssigned;
        } else if (rawAssigned.includes('@')) {
          const { data: staffRow } = await supabase
            .from('users')
            .select('id')
            .eq('email', rawAssigned.toLowerCase())
            .maybeSingle();
          resolvedAssignedUuid = staffRow?.id || req.user.id;
        } else {
          resolvedAssignedUuid = req.user.id;
        }
      }
    }
    if (req.body.adminNotes !== undefined) updates.admin_notes = String(req.body.adminNotes || '').trim() || null;

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No ticket updates provided' });
    }

    updates.updated_at = new Date().toISOString();

    let { data: ticket, error } = await supabase
      .from('support_tickets')
      .update(updates)
      .eq('id', existing.id)
      .select('*')
      .maybeSingle();

    // Resilient fallback if live DB has UUID assigned_to column
    if (error && (error.code === '22P02' || error.code === '23503' || String(error.message || '').includes('assigned_to'))) {
      logger.warn('Support ticket update retrying with UUID assigned_to:', { code: error.code, message: error.message });
      const retryUpdates = { ...updates, assigned_to: resolvedAssignedUuid };
      const retryRes = await supabase
        .from('support_tickets')
        .update(retryUpdates)
        .eq('id', existing.id)
        .select('*')
        .maybeSingle();
      ticket = retryRes.data;
      error = retryRes.error;
    }

    if (error || !ticket) {
      logger.error('Admin update support ticket DB error:', error);
      return res.status(500).json({ success: false, message: error?.message || 'Failed to update support ticket' });
    }

    if (updates.status && updates.status !== existing.status) {
      await createNotification({
        user: ticket.user_id,
        type: 'support',
        title: 'Support Ticket Updated',
        message: `Your support ticket ${ticket.reference} is now ${ticket.status.replaceAll('_', ' ')}.`,
        relatedTo: { table: 'support_tickets', id: ticket.id }
      }).catch(err => logger.error('Support ticket update notification error:', err));
    }

    const enrichedTicket = await attachSupportTicketUsers(ticket);
    res.json({ success: true, message: 'Support ticket updated', ticket: enrichedTicket });
  } catch (error) {
    logger.error('Admin update support ticket error:', error);
    res.status(500).json({ success: false, message: 'Failed to update support ticket' });
  }
});

// @route   POST /api/v1/admin/support/tickets/:id/transfer
// @desc    Transfer a support ticket or live chat session to another staff member
// @access  Private (Admin)
router.post('/support/tickets/:id/transfer', async (req, res) => {
  try {
    const targetStaffId = String(req.body.staffId || '').trim();
    const note = String(req.body.note || '').trim();
    const notifyCustomer = req.body.notifyCustomer !== false;

    if (!targetStaffId) {
      return res.status(400).json({ success: false, message: 'Please select a staff member to transfer to' });
    }

    const { data: existing, error: existingErr } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (existingErr || !existing) {
      return res.status(404).json({ success: false, message: 'Support ticket not found' });
    }

    const { data: targetStaff, error: staffErr } = await supabase
      .from('users')
      .select('id, first_name, last_name, email, role')
      .eq('id', targetStaffId)
      .in('role', ['admin', 'super_admin'])
      .maybeSingle();

    if (staffErr || !targetStaff) {
      return res.status(404).json({ success: false, message: 'Target staff member not found' });
    }

    const fromName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email || 'Staff';
    const toName = `${targetStaff.first_name || ''} ${targetStaff.last_name || ''}`.trim() || targetStaff.email;
    const timestamp = new Date().toISOString();

    const transferLogLine = `[${new Date().toLocaleString('en-NG')}] Transferred from ${fromName} to ${toName}${note ? `: ${note}` : ''}`;
    const nextNotes = [existing.admin_notes, transferLogLine].filter(Boolean).join('\n');

    const replies = Array.isArray(existing.replies) ? [...existing.replies] : [];
    if (notifyCustomer && existing.category === 'chat') {
      replies.push({
        id: `transfer-${Date.now()}`,
        authorId: 'system-agent',
        authorType: 'agent',
        authorName: 'Kerma Support',
        message: `Your conversation has been transferred to ${toName}, who will continue assisting you shortly.`,
        createdAt: timestamp
      });
    }

    const baseUpdates = {
      assigned_to: targetStaff.email || targetStaff.id,
      admin_notes: nextNotes,
      replies,
      status: existing.status === 'closed' ? 'open' : existing.status,
      updated_at: timestamp
    };

    let { data: ticket, error } = await supabase
      .from('support_tickets')
      .update(baseUpdates)
      .eq('id', existing.id)
      .select('*')
      .maybeSingle();

    if (error && (error.code === '22P02' || error.code === '23503' || String(error.message || '').includes('assigned_to'))) {
      const retryRes = await supabase
        .from('support_tickets')
        .update({ ...baseUpdates, assigned_to: targetStaff.id })
        .eq('id', existing.id)
        .select('*')
        .maybeSingle();
      ticket = retryRes.data;
      error = retryRes.error;
    }

    if (error || !ticket) {
      logger.error('Admin transfer support ticket DB error:', error);
      return res.status(500).json({ success: false, message: error?.message || 'Failed to transfer support ticket' });
    }

    await createNotification({
      user: targetStaff.id,
      type: 'support',
      title: 'Support Chat Transferred to You',
      message: `${fromName} transferred ${ticket.reference} (${ticket.subject}) to you.${note ? ` Note: ${note}` : ''}`,
      relatedTo: { table: 'support_tickets', id: ticket.id }
    }).catch(() => undefined);

    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('support_ticket_transferred', {
        ticketId: ticket.id,
        reference: ticket.reference,
        fromStaff: fromName,
        toStaffId: targetStaff.id,
        toStaffName: toName
      });
    }

    await logAdminAction(req, 'support.ticket.transfer', 'support_ticket', ticket.id, {
      reference: ticket.reference,
      fromStaff: fromName,
      toStaffId: targetStaff.id,
      toStaffEmail: targetStaff.email,
      note
    });

    const enrichedTicket = await attachSupportTicketUsers(ticket);
    res.json({
      success: true,
      message: `Transferred to ${toName}`,
      ticket: enrichedTicket
    });
  } catch (error) {
    logger.error('Admin transfer support ticket error:', error);
    res.status(500).json({ success: false, message: 'Failed to transfer support ticket' });
  }
});

router.post('/support/tickets/:id/reply', async (req, res) => {
  try {
    const message = String(req.body.message || '').trim();
    if (!message) {
      return res.status(400).json({ success: false, message: 'Reply message is required' });
    }

    const { data: existing, error: existingError } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (existingError || !existing) {
      return res.status(404).json({ success: false, message: 'Support ticket not found' });
    }

    const replies = Array.isArray(existing.replies) ? existing.replies : [];
    const nextReplies = [
      ...replies,
      {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        authorId: req.user.id,
        authorName: req.user.email || 'Admin',
        authorType: 'admin',
        message,
        createdAt: new Date().toISOString()
      }
    ];

    const nextStatus = req.body.status || (existing.category === 'chat' ? 'open' : 'waiting_customer');
    const allowedReplyStatuses = ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'];
    if (!allowedReplyStatuses.includes(nextStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid ticket status' });
    }

    const assignedValue = req.body.assignedTo || existing.assigned_to || req.user.email || req.user.id;
    const baseUpdate = {
      replies: nextReplies,
      status: nextStatus,
      assigned_to: assignedValue,
      updated_at: new Date().toISOString()
    };

    let { data: ticket, error } = await supabase
      .from('support_tickets')
      .update(baseUpdate)
      .eq('id', existing.id)
      .select('*')
      .single();

    // Resilient fallback if live DB has UUID assigned_to or narrower status CHECK constraint
    if (error) {
      logger.warn('Admin reply primary update failed, attempting schema-compatible fallback:', {
        code: error.code,
        message: error.message,
        details: error.details
      });

      const retryUpdate = { ...baseUpdate };
      if (error.code === '22P02' || error.code === '23503' || String(error.message || '').includes('assigned_to')) {
        retryUpdate.assigned_to = req.user.id;
      }
      if (error.code === '23514' || String(error.message || '').includes('status')) {
        retryUpdate.status = existing.status || 'open';
      }

      const retryRes = await supabase
        .from('support_tickets')
        .update(retryUpdate)
        .eq('id', existing.id)
        .select('*')
        .single();

      if (retryRes.error) {
        // Final fallback: update only replies + updated_at
        const minimalRes = await supabase
          .from('support_tickets')
          .update({
            replies: nextReplies,
            updated_at: new Date().toISOString()
          })
          .eq('id', existing.id)
          .select('*')
          .single();
        ticket = minimalRes.data;
        error = minimalRes.error;
      } else {
        ticket = retryRes.data;
        error = null;
      }
    }

    if (error || !ticket) throw error || new Error('Support ticket update returned no row');

    // Attach customer profile separately to avoid PostgREST FK join ambiguities on UPDATE
    if (ticket.user_id) {
      const { data: customerUser } = await supabase
        .from('users')
        .select('first_name,last_name,email,phone')
        .eq('id', ticket.user_id)
        .maybeSingle();
      ticket.user = customerUser || null;
    }

    await createNotification({
      user_id: ticket.user_id,
      type: 'support',
      title: 'Support Replied',
      message: `Support replied to ticket ${ticket.reference}.`,
      related_to: { table: 'support_tickets', id: ticket.id }
    }).catch(err => logger.error('Support reply notification error:', err));

    const io = req.app?.get?.('io');
    if (io) {
      io.to(`user:${ticket.user_id}`).emit('support_chat_reply', {
        ticketId: ticket.id,
        reference: ticket.reference,
        replies: ticket.replies
      });
    }

    res.json({ success: true, message: 'Support reply sent', ticket: sanitizeSupportTicket(ticket) });
  } catch (error) {
    logger.error('Admin reply support ticket error:', {
      message: error?.message,
      code: error?.code,
      details: error?.details,
      hint: error?.hint
    });
    res.status(500).json({ success: false, message: 'Failed to reply to support ticket' });
  }
});

// @route   GET /api/v1/admin/analytics/dashboard
// @desc    Get dashboard stats
// @access  Admin
router.get('/analytics/dashboard', async (req, res) => {
  try {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [
      { count: totalUsers },
      { count: activeUsers },
      { count: totalTransactions },
      { count: pendingTransactions },
      { data: revenueReport, error: revenueError }
    ] = await Promise.all([
      supabase.from('users').select('*', { head: true, count: 'exact' }),
      supabase.from('users').select('*', { head: true, count: 'exact' }).eq('is_active', true),
      supabase.from('transactions').select('*', { head: true, count: 'exact' }),
      supabase.from('transactions').select('*', { head: true, count: 'exact' }).eq('status', 'pending'),
      supabase.rpc('admin_report_overview', { p_since:startOfMonth.toISOString() })
    ]);

    if (revenueError) throw revenueError;
    const monthlyRevenue = revenueReport.transactions.summary.revenue;

    res.json({
      success: true,
      stats: {
        totalUsers,
        activeUsers,
        totalTransactions,
        pendingTransactions,
        monthlyRevenue
      }
    });
  } catch (error) {
    logger.error('Admin dashboard stats error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch stats' });
  }
});

// @route   GET /api/v1/admin/analytics/revenue
// @desc    Get revenue report
// @access  Admin
router.get('/analytics/revenue', async (req,res) => {
  const since = new Date(req.query.startDate || Date.now()-90*86400000);
  const until = new Date(req.query.endDate || Date.now());
  if (!Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()) || until<=since) return res.status(400).json({success:false,message:'Invalid report dates'});
  const {data,error} = await supabase.rpc('admin_report_overview',{p_since:since.toISOString(),p_until:until.toISOString()});
  if(error) return res.status(500).json({success:false,message:'Report unavailable'});
  return res.json({success:true,currency:'NGN',revenue:data.transactions.daily.map(row=>({_id:row.label,total:row.revenue,count:row.completed}))});
});

// @route   GET /api/v1/admin/settings
// @desc    Get platform settings
// @access  Admin
router.get('/settings', async (req, res) => {
  try {
    const settings = await readOperationalSettings();
    res.json({
      success: true,
      settings
    });
  } catch (error) {
    logger.error('Get settings error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch settings' });
  }
});

// @route   PUT /api/v1/admin/settings
// @desc    Update platform settings
// @access  Super Admin
router.put('/settings', authorize('super_admin'), async (req, res) => {
  try {
    const updates = req.body.settings || req.body;
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return res.status(400).json({ success: false, message: 'Invalid settings payload' });
    }
    if (updates.loans && typeof updates.loans === 'object' && !Array.isArray(updates.loans)) {
      const loanErrors = validateLoanSettingsInput(updates.loans);
      if (loanErrors.length > 0) {
        return res.status(400).json({ success: false, message: loanErrors[0], errors: loanErrors });
      }
      updates.loans = normalizeLoanSettings(updates.loans);
    }

    const entries = Object.entries(updates)
      .filter(([key, value]) => ['platform', 'fuel', 'giftcards', 'crypto', 'loans', 'cards'].includes(key) && value && typeof value === 'object' && !Array.isArray(value))
      .map(([key, value]) => ({
        key,
        value,
        updated_by: req.user.id,
        updated_at: new Date().toISOString()
      }));

    if (entries.length === 0) {
      return res.status(400).json({ success: false, message: 'No supported settings were provided' });
    }

    const { error } = await supabase
      .from('operational_settings')
      .upsert(entries, { onConflict: 'key' });

    if (error) throw error;

    logger.info(`Admin ${req.user.email} updated platform settings: ${JSON.stringify(Object.keys(updates))}`);
    await logAdminAction(req, 'settings.update', 'operational_settings', Object.keys(updates).join(','), { keys: Object.keys(updates) }, { critical: true });
    res.json({ success: true, message: 'Settings updated', settings: await readOperationalSettings() });
  } catch (error) {
    logger.error('Update settings error:', error);
    res.status(500).json({ success: false, message: 'Failed to update settings' });
  }
});

// @route   POST /api/v1/admin/reconcile-pending
// @desc    Trigger reconciliation for stale pending gift cards and list pending transactions
// @access  Super Admin
router.post('/reconcile-pending', authorize('super_admin'), async (req, res) => {
  try {
    const { reconcilePendingTransactions } = require('../services/reconciliation');
    const minAgeMinutes = Math.max(1, parseInt(req.body?.minAgeMinutes, 10) || 5);
    const summary = await reconcilePendingTransactions({ minAgeMinutes });
    void logAdminAction(req, 'transactions.reconcile', 'transactions', 'batch', {
      giftcardsReconciled: summary.giftcardsReconciled,
      staleCount: summary.stalePendingTransactions.length
    });
    res.json({ success: true, summary });
  } catch (error) {
    logger.error('Admin reconcile pending error:', error);
    res.status(500).json({ success: false, message: 'Failed to reconcile pending transactions' });
  }
});

// @route   GET /api/v1/admin/export
// @desc    Export transactions, users, or operations as CSV
// @access  Admin
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
router.get('/export', async (req, res) => {
  try {
    const { type = 'transactions' } = req.query;
    const snapshot = new Date().toISOString();
    const readAll = async (table, columns) => {
      const rows = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from(table).select(columns)
          .lte('created_at', snapshot).order('created_at', { ascending: false }).order('id')
          .range(offset, offset + 499);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 500) return rows;
      }
    };
    let header, rows;
    const customer = row => [row.user?.first_name, row.user?.last_name].filter(Boolean).join(' ');
    if (type === 'transactions') {
      header = ['Reference','Customer','Email','Category','Type','Amount','Currency','Status','Created','Description'];
      rows = (await readAll('transactions','*, user:users(first_name,last_name,email)')).map(row =>
        [row.reference,customer(row),row.user?.email,row.category,row.type,row.amount,row.currency,row.status,row.created_at,row.description]);
    } else if (type === 'users') {
      header = ['User ID','First Name','Last Name','Email','Phone','Role','KYC Status','Account Status','Joined'];
      rows = (await readAll('users','id,first_name,last_name,email,phone,role,kyc_status,is_active,created_at')).map(row =>
        [row.id,row.first_name,row.last_name,row.email,row.phone,row.role,row.kyc_status,row.is_active?'Active':'Suspended',row.created_at]);
    } else if (type === 'operations') {
      header = ['Order Number','Module','Customer','Status','Assigned','Created'];
      rows = [];
      for (const [table, module] of [['logistics_orders','Delivery'],['fuel_orders','Fuel & Gas']]) {
        for (const row of await readAll(table,'*, user:users(first_name,last_name,email)')) {
          rows.push([row.order_number,module,customer(row),row.status,row.assigned_to || row.assigned_driver || 'Unassigned',row.created_at]);
        }
      }
    } else return res.status(400).json({ success:false, message:'Unsupported export type' });
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename="nadi_${type}_export_${Date.now()}.csv"`);
    res.send([header,...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
  } catch (error) {
    logger.error('Export CSV error:',error);
    res.status(500).json({ success:false, message:'Failed to export CSV' });
  }
});

// @route   POST /api/v1/admin/notifications/broadcast
// @desc    Broadcast an announcement or alert to a user segment
// @access  Admin
router.post('/notifications/broadcast', async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    const message = String(req.body.message || '').trim();
    const segment = String(req.body.segment || 'all');
    const type = String(req.body.type || 'announcement');

    if (!title || !message) {
      return res.status(400).json({ success: false, message: 'Title and message are required' });
    }

    let query = supabase.from('users').select('id');
    if (segment === 'active') query = query.eq('is_active', true);
    else if (segment === 'kyc_pending') query = query.in('kyc_status', ['pending', 'in_review']);
    else if (segment === 'drivers') query = query.eq('role', 'driver');

    const { data: targets, error } = await query;
    if (error) throw error;

    const userIds = (targets || []).map((u) => u.id);
    if (userIds.length === 0) {
      return res.json({ success: true, count: 0, message: 'No matching users found for this segment.' });
    }

    const result = await sendBulkNotifications({
      users: userIds,
      type,
      title,
      message,
      channels: { inApp: true }
    });

    if (!result?.success) {
      throw new Error(result?.error || 'Failed to send broadcast');
    }

    void logAdminAction(req, 'notifications.broadcast', 'users', segment, { title, count: userIds.length });
    res.json({ success: true, count: userIds.length, message: `Broadcast sent to ${userIds.length} user(s).` });
  } catch (error) {
    logger.error('Broadcast notification error:', error);
    res.status(500).json({ success: false, message: 'Failed to send broadcast notification' });
  }
});

// @route   GET /api/v1/admin/audit-logs
// @desc    Retrieve recent admin audit logs
// @access  Admin
router.get('/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
    const action = req.query.action ? String(req.query.action).trim() : '';

    let query = supabase
      .from('admin_audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (action && action !== 'all') {
      query = query.ilike('action', `${action}%`);
    }

    const { data: logs, error } = await query;
    if (error) throw error;

    res.json({ success: true, logs: logs || [] });
  } catch (error) {
    logger.error('Get audit logs error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch audit logs' });
  }
});

// ==========================================
// Crypto Loan Management (Admin)
// ==========================================

// @route   GET /api/v1/admin/loans
// @desc    List all crypto loans with live LTV/health metrics and KPI summary
// @access  Admin
router.get('/loans', async (req, res) => {
  try {
    const statusFilter = String(req.query.status || 'all').trim();
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 100));

    let query = supabase
      .from('crypto_loans')
      .select('*, user:users!crypto_loans_user_id_fkey(id, first_name, last_name, email, phone, kyc_status)')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (statusFilter && !['all', 'at_risk'].includes(statusFilter)) {
      query = query.eq('status', statusFilter);
    }

    const [settings, loansRes] = await Promise.all([getLoanSettings(), query]);
    if (loansRes.error) throw loansRes.error;

    const rawLoans = loansRes.data || [];
    let baseRates = {};
    if (rawLoans.some((l) => l.status === 'active' || l.status === 'pending_approval')) {
      try {
        const cryptoSettings = await getCryptoSettings();
        const resolved = await getResolvedMarketRates(cryptoSettings);
        baseRates = resolved.baseRates;
      } catch (err) {
        logger.warn('Admin loans: could not fetch live crypto rates:', err.message);
      }
    }

    let loans = rawLoans.map((loan) => enrichLoanWithLiveMetrics(loan, baseRates, settings));
    if (statusFilter === 'at_risk') {
      loans = loans.filter((l) => l.status === 'active' && (l.healthStatus === 'margin_call' || l.healthStatus === 'liquidatable'));
    }

    const repaidCount = loans.filter((l) => l.status === 'repaid').length;
    const liquidatedCount = loans.filter((l) => l.status === 'liquidated').length;
    const closedCount = repaidCount + liquidatedCount;

    const summary = {
      totalCount: loans.length,
      pendingCount: loans.filter((l) => l.status === 'pending_approval').length,
      activeCount: loans.filter((l) => l.status === 'active').length,
      atRiskCount: loans.filter((l) => l.status === 'active' && (l.healthStatus === 'margin_call' || l.healthStatus === 'liquidatable')).length,
      totalActivePrincipalNgn: loans
        .filter((l) => l.status === 'active')
        .reduce((sum, l) => sum + Number(l.principal_ngn || 0), 0),
      totalOutstandingNgn: loans
        .filter((l) => l.status === 'active')
        .reduce((sum, l) => sum + Number(l.remainingBalanceNgn || 0), 0),
      totalLockedCollateralNgn: loans
        .filter((l) => l.status === 'active' || l.status === 'pending_approval')
        .reduce((sum, l) => sum + Number(l.currentCollateralValueNgn || 0), 0),
      totalInterestEarnedNgn: loans
        .filter((l) => l.status === 'repaid')
        .reduce((sum, l) => sum + Number(l.interest_ngn || 0) + Number(l.late_penalty_paid_ngn || 0), 0),
      totalLiquidationFeesNgn: loans
        .filter((l) => l.status === 'liquidated')
        .reduce((sum, l) => sum + Number(l.liquidation_fee_ngn || 0), 0),
      repaymentRatePercent: closedCount > 0 ? Math.round((repaidCount / closedCount) * 100) : 100
    };

    res.json({ success: true, loans, summary, settings });
  } catch (error) {
    logger.error('Admin get loans error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch crypto loans' });
  }
});

// @route   POST /api/v1/admin/loans/:id/approve
// @desc    Approve a pending crypto loan and disburse NGN to borrower's wallet
// @access  Admin
router.post('/loans/:id/approve', async (req, res) => {
  try {
    const note = normalizeAdminText(req.body?.note) || 'Approved by admin';
    const txRef = adminReference('LND');

    const { data: rpcResult, error: rpcError } = await supabase.rpc('approve_crypto_loan', {
      p_loan_id: req.params.id,
      p_admin_id: req.user.id,
      p_note: note,
      p_tx_ref: txRef
    });

    if (rpcError) {
      return res.status(400).json({ success: false, message: rpcError.message || 'Failed to approve loan' });
    }

    const loan = rpcResult.loan;
    void logAdminAction(req, 'loan.approve', 'crypto_loan', loan.id, {
      reference: loan.reference,
      principalNgn: loan.principal_ngn,
      note
    });

    void createNotification(loan.user_id, {
      type: 'loan_disbursed',
      title: 'Crypto Loan Approved!',
      message: `Your loan ${loan.reference} for ₦${Number(loan.principal_ngn).toLocaleString()} has been approved and credited to your Naira wallet.`,
      channels: { inApp: true, email: true, sms: false, push: true },
      relatedTo: { type: 'crypto_loan', id: loan.id }
    });

    res.json({ success: true, message: 'Loan approved and disbursed.', loan });
  } catch (error) {
    logger.error('Admin approve loan error:', error);
    res.status(500).json({ success: false, message: 'Failed to approve loan' });
  }
});

// @route   POST /api/v1/admin/loans/:id/reject
// @desc    Reject a pending crypto loan and unlock collateral back to borrower
// @access  Admin
router.post('/loans/:id/reject', async (req, res) => {
  try {
    const reason = normalizeAdminText(req.body?.reason) || 'Rejected by admin';

    const { data: rpcResult, error: rpcError } = await supabase.rpc('reject_or_cancel_crypto_loan', {
      p_loan_id: req.params.id,
      p_actor_id: req.user.id,
      p_target_status: 'rejected',
      p_reason: reason
    });

    if (rpcError) {
      return res.status(400).json({ success: false, message: rpcError.message || 'Failed to reject loan' });
    }

    const loan = rpcResult.loan;
    void logAdminAction(req, 'loan.reject', 'crypto_loan', loan.id, {
      reference: loan.reference,
      reason
    });

    void createNotification(loan.user_id, {
      type: 'loan_rejected',
      title: 'Loan Request Rejected',
      message: `Your loan request ${loan.reference} was rejected (${reason}). Your ${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()} collateral has been unlocked.`,
      channels: { inApp: true, email: true, sms: false, push: true },
      relatedTo: { type: 'crypto_loan', id: loan.id }
    });

    res.json({ success: true, message: 'Loan rejected and collateral unlocked.', loan });
  } catch (error) {
    logger.error('Admin reject loan error:', error);
    res.status(500).json({ success: false, message: 'Failed to reject loan' });
  }
});

// @route   POST /api/v1/admin/loans/:id/liquidate
// @desc    Liquidate an overdue or underwater active crypto loan
// @access  Admin
router.post('/loans/:id/liquidate', async (req, res) => {
  try {
    const reason = normalizeAdminText(req.body?.reason) || 'Liquidation threshold breached';
    const force = req.body?.force === true;

    const { data: existingLoan, error: fetchError } = await supabase
      .from('crypto_loans')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (fetchError || !existingLoan) {
      return res.status(404).json({ success: false, message: 'Loan not found' });
    }
    if (existingLoan.status !== 'active') {
      return res.status(400).json({ success: false, message: 'Only active loans can be liquidated' });
    }

    const [settings, cryptoSettings] = await Promise.all([getLoanSettings(), getCryptoSettings()]);
    const { baseRates } = await getResolvedMarketRates(cryptoSettings);
    const enriched = enrichLoanWithLiveMetrics(existingLoan, baseRates, settings);

    if (!force && enriched.healthStatus !== 'liquidatable') {
      return res.status(400).json({
        success: false,
        message: `Loan is not yet eligible for liquidation (current LTV: ${enriched.currentLtvPercent}%, threshold: ${settings.liquidationLtvPercent}%, overdue: ${enriched.isOverdue ? 'yes' : 'no'}).`
      });
    }

    const txRef = adminReference('LNL');
    const { data: rpcResult, error: rpcError } = await supabase.rpc('liquidate_crypto_loan', {
      p_loan_id: existingLoan.id,
      p_admin_id: req.user.id,
      p_reason: reason,
      p_liquidation_price_ngn: enriched.currentCollateralPriceNgn,
      p_tx_ref: txRef,
      p_liquidation_fee_percent: settings.liquidationFeePercent ?? 0
    });

    if (rpcError) {
      return res.status(400).json({ success: false, message: rpcError.message || 'Failed to liquidate loan' });
    }

    const loan = rpcResult.loan;
    const feeNgn = Number(rpcResult.liquidation_fee_ngn || 0);
    const surplusNgn = Number(rpcResult.surplus_refunded_ngn || 0);
    void logAdminAction(req, 'loan.liquidate', 'crypto_loan', loan.id, {
      reference: loan.reference,
      reason,
      currentLtvPercent: enriched.currentLtvPercent,
      liquidationPriceNgn: enriched.currentCollateralPriceNgn,
      liquidationFeeNgn: feeNgn,
      surplusRefundedNgn: surplusNgn
    });

    void createNotification(loan.user_id, {
      type: 'loan_liquidated',
      title: 'Loan Collateral Liquidated',
      message: surplusNgn > 0
        ? `Your loan ${loan.reference} collateral (${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()}) was liquidated (${reason}). After debt & ₦${feeNgn.toLocaleString()} fee, ₦${surplusNgn.toLocaleString()} surplus was refunded to your Naira wallet.`
        : `Your loan ${loan.reference} collateral (${loan.collateral_amount} ${String(loan.collateral_symbol).toUpperCase()}) has been liquidated due to: ${reason}.`,
      priority: 'urgent',
      channels: { inApp: true, email: true, sms: false, push: true },
      relatedTo: { type: 'crypto_loan', id: loan.id }
    });

    res.json({
      success: true,
      message: surplusNgn > 0
        ? `Loan liquidated. Surplus of ₦${surplusNgn.toLocaleString()} refunded to borrower.`
        : 'Loan liquidated successfully.',
      loan,
      liquidationFeeNgn: feeNgn,
      surplusRefundedNgn: surplusNgn
    });
  } catch (error) {
    logger.error('Admin liquidate loan error:', error);
    res.status(500).json({ success: false, message: 'Failed to liquidate loan' });
  }
});

module.exports = router;
