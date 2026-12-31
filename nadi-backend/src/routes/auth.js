const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const crypto = require('crypto');
const axios = require('axios');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const bcrypt = require('bcryptjs');

const supabase = require('../utils/supabase');
const { auth } = require('../middleware/auth');
const { approveSession } = require('../services/mfaSession');
const { sendEmail } = require('../services/email');
const { sendSMS } = require('../services/sms');
const { createNotification } = require('../services/notification');
const logger = require('../utils/logger');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { encryptSecret, decryptSecret } = require('../utils/cryptoVault');
const { validateSafeAssetRef } = require('../utils/uploadGuard');

// Anon-key client: MUST be used for all user-facing auth operations
// (signInWithPassword, updateUser, etc.) so Supabase enforces credential
// validation through the standard Auth API instead of the admin bypass.
const { createClient } = require('@supabase/supabase-js');
const createAnonClient = () => createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const rejectInvalidLogin = async (res, anonSupabase) => {
  await Promise.resolve(anonSupabase.auth.signOut()).catch(() => undefined);
  return res.status(401).json({
    success: false,
    message: 'Invalid email or password'
  });
};

const hashBackupCode = (code) => crypto
  .createHash('sha256')
  .update(String(code).trim().toUpperCase())
  .digest('hex');

const createRecoveryClient = (accessToken) => createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  }
);

async function getPlatformSettings() {
  try {
    const result = await supabase
      .from('operational_settings')
      .select('value')
      .eq('key', 'platform')
      .maybeSingle();
    return result?.data?.value || {};
  } catch {
    return {};
  }
}

// @route   POST /api/v1/auth/register
// @desc    Register new user
// @access  Public
router.post('/register', [
  body('firstName').trim().notEmpty().withMessage('First name is required'),
  body('lastName').trim().notEmpty().withMessage('Last name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('phone').matches(/^\+?[1-9]\d{1,14}$/).withMessage('Valid phone number is required'),
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/[A-Z]/).withMessage('Must contain at least one uppercase letter')
    .matches(/[a-z]/).withMessage('Must contain at least one lowercase letter')
    .matches(/[0-9]/).withMessage('Must contain at least one number')
    .matches(/[!@#$%^&*(),.?":{}|<>]/).withMessage('Must contain at least one special character'),
  body('referralCode').optional().trim()
], async (req, res) => {
  const anonSupabase = createAnonClient();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { firstName, lastName, email, phone, password, referralCode } = req.body;

    const platformSettings = await getPlatformSettings();
    if (platformSettings.registrationEnabled === false) {
      return res.status(403).json({
        success: false,
        message: 'New customer registration is temporarily disabled.'
      });
    }

    // Check if user exists in public.users
    const { data: existingUser, error: lookupError } = await supabase
      .from('users')
      .select('id')
      .or(`email.eq.${email},phone.eq.${phone}`)
      .maybeSingle();
    if (lookupError) throw lookupError;

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'User with this email or phone already exists'
      });
    }

    // Handle referrer
    let referredBy = null;
    if (referralCode) {
      const { data: referrer, error: referralError } = await supabase
        .from('users')
        .select('id')
        .eq('referral_code', referralCode)
        .maybeSingle();
      if (referralError) throw referralError;
      if (!referrer) return res.status(400).json({ success: false, message: 'Invalid referral code' });
      referredBy = referrer.id;
    }

    // Create user in Supabase Auth (which triggers pg trigger to create public user profile + wallet)
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password,
      phone,
      email_confirm: true,
      user_metadata: { firstName, lastName, phone }
    });

    if (authError || !authData?.user) {
      return res.status(400).json({
        success: false,
        message: authError ? authError.message : 'Registration failed'
      });
    }

    const userId = authData.user.id;

    const { data: profile, error: profileError } = await supabase
      .from('users').select('id').eq('id', userId).maybeSingle();
    const { data: wallet, error: walletError } = await supabase
      .from('wallets').select('id').eq('user_id', userId).maybeSingle();
    if (profileError || walletError || !profile || !wallet) {
      logger.error('Registration provisioning failed:', profileError || walletError || 'Missing profile or wallet');
      const { error: cleanupError } = await supabase.auth.admin.deleteUser(userId);
      if (cleanupError) logger.error('Failed to clean up incomplete registration:', cleanupError);
      return res.status(503).json({ success: false, message: 'Account setup could not be completed. Please contact support before trying again.' });
    }

    // Update referred_by if applicable
    if (referredBy) {
      await supabase
        .from('users')
        .update({ referred_by: referredBy })
        .eq('id', userId);

      // Call stored procedure to atomically append referral record and prevent race conditions
      const { error: rpcError } = await supabase.rpc('append_user_referral', {
        p_referrer_id: referredBy,
        p_referred_id: userId
      });
      
      if (rpcError) {
        logger.error('Failed to append user referral atomically:', rpcError);
      }
    }

    // Sign in user using anon client to get token (NOT service-role — must validate credentials)
    const { data: signInData, error: signInError } = await anonSupabase.auth.signInWithPassword({
      email,
      password
    });

    if (signInError || signInData?.user?.id !== userId || !signInData?.session?.access_token || !signInData?.session?.refresh_token) {
      logger.error('Sign-in error after registration:', signInError);
      return res.status(201).json({
        success: true,
        message: 'Registration successful. Please login.',
        user: {
          id: userId,
          firstName,
          lastName,
          email,
          phone,
          isEmailVerified: false
        }
      });
    }

    logger.info(`New user registered and authenticated: ${email}`);

    res.status(201).json({
      success: true,
      message: 'Registration successful',
      token: signInData.session.access_token,
      refreshToken: signInData.session.refresh_token,
      user: {
        id: userId,
        firstName,
        lastName,
        email,
        phone,
        isEmailVerified: false
      }
    });
  } catch (error) {
    logger.error('Registration error:', error);
    res.status(500).json({
      success: false,
      message: 'Registration failed. Please try again.'
    });
  }
});

// @route   POST /api/v1/auth/register-driver
// @desc    Self-registration for Kerma delivery riders/drivers (requires Driver's License for non-Bike vehicles)
// @access  Public
router.post('/register-driver', [
  body('firstName').trim().notEmpty().withMessage('First name is required'),
  body('lastName').trim().notEmpty().withMessage('Last name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('phone').trim().notEmpty().withMessage('Phone number is required'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  body('vehicleType').trim().notEmpty().withMessage('Valid vehicle type is required'),
  body('vehiclePlate').trim().notEmpty().withMessage('Vehicle plate number is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: errors.array()[0]?.msg || 'Invalid registration details',
        errors: errors.array()
      });
    }

    const {
      firstName,
      lastName,
      email,
      phone,
      password,
      vehicleType,
      vehiclePlate,
      zone = '',
      emergencyContactName = '',
      emergencyContactPhone = '',
      licensePhotoUrl,
      profilePhotoUrl,
      acceptedAgreement
    } = req.body;

    if (!['Bike', 'Car', 'Van', 'Truck'].includes(String(vehicleType || '').trim())) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle type must be Bike, Car, Van, or Truck'
      });
    }

    if (acceptedAgreement !== true) {
      return res.status(400).json({
        success: false,
        message: 'You must accept the Kerma Rider Safety & Delivery Agreement'
      });
    }

    const isBike = String(vehicleType).trim().toLowerCase() === 'bike';
    if (!isBike && !licensePhotoUrl) {
      return res.status(400).json({
        success: false,
        message: "Driver's license photo is required for Car, Van, and Truck riders."
      });
    }

    let safeLicenseUrl = null;
    if (licensePhotoUrl) {
      const check = validateSafeAssetRef(licensePhotoUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!check.ok) {
        return res.status(400).json({ success: false, message: `Driver's license upload invalid: ${check.message}` });
      }
      safeLicenseUrl = check.value;
    }

    let safeProfileUrl = null;
    if (profilePhotoUrl) {
      const check = validateSafeAssetRef(profilePhotoUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!check.ok) {
        return res.status(400).json({ success: false, message: `Profile photo invalid: ${check.message}` });
      }
      safeProfileUrl = check.value;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const { data: existingUser, error: lookupError } = await supabase
      .from('users')
      .select('id')
      .or(`email.eq.${normalizedEmail},phone.eq.${phone}`)
      .maybeSingle();
    if (lookupError) throw lookupError;

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email or phone already exists'
      });
    }

    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email: normalizedEmail,
      password,
      phone,
      email_confirm: true,
      user_metadata: { firstName, lastName, phone, role: 'driver' }
    });

    if (authError || !authData?.user) {
      return res.status(400).json({
        success: false,
        message: authError ? authError.message : 'Rider registration failed'
      });
    }

    const userId = authData.user.id;
    const driverProfile = {
      availabilityStatus: 'online',
      vehicleType: String(vehicleType).trim(),
      vehiclePlate: String(vehiclePlate).trim().toUpperCase(),
      zone: String(zone || '').trim(),
      emergencyContactName: String(emergencyContactName || '').trim(),
      emergencyContactPhone: String(emergencyContactPhone || '').trim(),
      licensePhotoUrl: safeLicenseUrl,
      profilePhotoUrl: safeProfileUrl,
      selfRegistered: true,
      onboardingCompleted: true,
      mustChangePassword: false,
      acceptedAgreementAt: new Date().toISOString(),
      onboardingCompletedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString()
    };

    const { error: updateErr } = await supabase
      .from('users')
      .update({
        first_name: firstName,
        last_name: lastName,
        phone,
        role: 'driver',
        is_active: true,
        ...(safeProfileUrl ? { avatar: safeProfileUrl } : {}),
        preferences: {
          currency: 'NGN',
          language: 'en',
          notifications: { email: true, sms: true, push: true, marketing: false },
          driverProfile
        },
        updated_at: new Date().toISOString()
      })
      .eq('id', userId);

    if (updateErr) {
      logger.error('Failed to configure driver profile on self-registration:', updateErr);
      await supabase.auth.admin.deleteUser(userId).catch(() => undefined);
      return res.status(500).json({ success: false, message: 'Failed to finalize rider profile' });
    }

    const anonSupabase = createAnonClient();
    const { data: signInData } = await anonSupabase.auth.signInWithPassword({
      email: normalizedEmail,
      password
    });

    res.status(201).json({
      success: true,
      message: 'Rider account registered! Welcome to Kerma Dispatch.',
      accessToken: signInData?.session?.access_token || null,
      refreshToken: signInData?.session?.refresh_token || null,
      user: {
        id: userId,
        firstName,
        lastName,
        email: normalizedEmail,
        phone,
        role: 'driver'
      }
    });
  } catch (error) {
    logger.error('Register driver error:', error);
    res.status(500).json({ success: false, message: 'Rider registration failed' });
  }
});

// @route   POST /api/v1/auth/oauth/sync
// @desc    Ensure Google/OAuth user has a public.users profile & public.wallets row
// @access  Private (Supabase OAuth access token)
router.post('/oauth/sync', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ success: false, message: 'OAuth access token required' });
    }

    const { data: { user: authUser }, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !authUser) {
      return res.status(401).json({ success: false, message: authErr?.message || 'Invalid OAuth session' });
    }

    const meta = authUser.user_metadata || {};
    const fullName = String(meta.full_name || meta.name || '').trim();
    const nameParts = fullName ? fullName.split(/\s+/) : [];
    const derivedFirst = String(meta.given_name || meta.firstName || nameParts[0] || 'Kerma').trim();
    const derivedLast = String(meta.family_name || meta.lastName || nameParts.slice(1).join(' ') || 'User').trim();
    const avatarUrl = meta.avatar_url || meta.picture || null;
    const email = String(authUser.email || '').trim().toLowerCase();

    const { data: existing } = await supabase
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    let userRow = existing;
    if (!userRow) {
      const referralCode = `KRM${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
      const { data: inserted, error: insertErr } = await supabase
        .from('users')
        .insert({
          id: authUser.id,
          email,
          first_name: derivedFirst,
          last_name: derivedLast,
          phone: authUser.phone || meta.phone || '',
          avatar: avatarUrl,
          role: 'user',
          is_email_verified: true,
          is_active: true,
          referral_code: referralCode
        })
        .select('*')
        .single();
      if (insertErr) throw insertErr;
      userRow = inserted;
    } else {
      const patch = {};
      if (!userRow.first_name && derivedFirst) patch.first_name = derivedFirst;
      if (!userRow.last_name && derivedLast) patch.last_name = derivedLast;
      if (!userRow.avatar && avatarUrl) patch.avatar = avatarUrl;
      if (!userRow.is_email_verified) patch.is_email_verified = true;
      if (Object.keys(patch).length > 0) {
        patch.updated_at = new Date().toISOString();
        const { data: updated } = await supabase
          .from('users')
          .update(patch)
          .eq('id', authUser.id)
          .select('*')
          .maybeSingle();
        if (updated) userRow = updated;
      }
    }

    // Ensure wallet row exists
    const { data: existingWallet } = await supabase
      .from('wallets')
      .select('id')
      .eq('user_id', authUser.id)
      .maybeSingle();
    if (!existingWallet) {
      await supabase.from('wallets').insert({ user_id: authUser.id }).catch(() => undefined);
    }

    res.json({
      success: true,
      user: {
        id: userRow.id,
        firstName: userRow.first_name,
        lastName: userRow.last_name,
        email: userRow.email,
        phone: userRow.phone || '',
        role: userRow.role || 'user',
        avatar: userRow.avatar || avatarUrl,
        isEmailVerified: Boolean(userRow.is_email_verified),
        kycStatus: userRow.kyc_status || 'unverified'
      }
    });
  } catch (error) {
    logger.error('OAuth sync error:', error);
    res.status(500).json({ success: false, message: 'Failed to sync Google account' });
  }
});

// @route   POST /api/v1/auth/login
// @desc    Login user
// @access  Public
router.post('/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').notEmpty()
], async (req, res) => {
  const anonSupabase = createAnonClient();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { email, password, twoFactorCode } = req.body;

    // Fetch user profile from public.users to check account status and 2FA
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('*')
      .eq('email', email)
      .maybeSingle();

    if (userError || !user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password'
      });
    }

    // Authenticate with Supabase Auth via anon client first so unauthenticated callers
    // cannot enumerate deactivated, locked, or admin-only maintenance accounts.
    const { data: authData, error: authError } = await anonSupabase.auth.signInWithPassword({
      email,
      password
    });

    if (authError) {
      // Increment login attempts in database
      const attempts = (user.login_attempts || 0) + 1;
      const updates = { login_attempts: attempts };
      if (attempts >= 5) {
        updates.lock_until = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(); // 2 hours
      }
      await supabase.from('users').update(updates).eq('id', user.id);

      return res.status(401).json({
        success: false,
        message: 'Invalid email or password'
      });
    }

    if (user.is_active === false) {
      await Promise.resolve(anonSupabase.auth.signOut()).catch(() => undefined);
      return res.status(403).json({
        success: false,
        message: 'Account has been deactivated'
      });
    }

    const platformSettings = await getPlatformSettings();
    if (platformSettings.maintenanceMode === true && !['admin', 'super_admin'].includes(user.role)) {
      await Promise.resolve(anonSupabase.auth.signOut()).catch(() => undefined);
      return res.status(503).json({
        success: false,
        message: 'Platform is currently undergoing scheduled maintenance. Please try again shortly.'
      });
    }

    // Check lock status
    if (user.lock_until && new Date(user.lock_until) > new Date()) {
      await Promise.resolve(anonSupabase.auth.signOut()).catch(() => undefined);
      return res.status(423).json({
        success: false,
        message: 'Account is temporarily locked. Please try again later.'
      });
    }

    if (
      !authData?.user?.id ||
      authData.user.id !== user.id ||
      !authData?.session?.access_token ||
      !authData?.session?.refresh_token
    ) {
      return rejectInvalidLogin(res, anonSupabase);
    }

    const userId = authData.user.id;

    // Check 2FA if enabled
    const twoFactor = user.two_factor_auth || {};
    if (twoFactor.enabled) {
      if (!twoFactorCode) {
        // Sign out right away to prevent unauthorized session
        await anonSupabase.auth.signOut();
        return res.status(403).json({
          success: false,
          message: 'Two-factor authentication required',
          requires2FA: true
        });
      }

      const totpSecret = decryptSecret(twoFactor.secret);
      let verified = speakeasy.totp.verify({
        secret: totpSecret,
        encoding: 'base32',
        token: twoFactorCode,
        window: 1
      });

      if (verified && typeof supabase.rpc === 'function') {
        const currentStep = Math.floor(Date.now() / 1000 / 30);
        const { data: stepAccepted, error: stepError } = await supabase.rpc('consume_totp_step', {
          p_user_id: user.id,
          p_step: currentStep
        });
        if (!stepError && stepAccepted === false) {
          verified = false;
        }
      }

      let usedBackupCode = false;
      if (!verified && Array.isArray(twoFactor.backupCodes) && twoFactorCode) {
        const hashedBackupCode = hashBackupCode(twoFactorCode);
        const { data: consumed, error: consumeError } = await supabase.rpc('consume_backup_code', {
          p_user_id: user.id, p_hash: hashedBackupCode
        });
        if (consumeError) throw consumeError;
        usedBackupCode = consumed === true;
      }

      if (!verified && !usedBackupCode) {
        await anonSupabase.auth.signOut();
        const attempts = (user.login_attempts || 0) + 1;
        const updates = { login_attempts: attempts };
        if (attempts >= 5) {
          updates.lock_until = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        }
        await supabase.from('users').update(updates).eq('id', user.id);
        return res.status(401).json({
          success: false,
          message: attempts >= 5
            ? 'Account temporarily locked due to too many failed 2FA attempts.'
            : 'Invalid 2FA code'
        });
      }
    }

    if (twoFactor.enabled) await approveSession(authData.session.access_token, user.id);

    // Reset login attempts and set last login details
    await supabase.from('users').update({
      login_attempts: 0,
      lock_until: null,
      last_login: {
        ip: req.ip,
        device: req.headers['user-agent'],
        timestamp: new Date().toISOString()
      }
    }).eq('id', userId);

    logger.info(`User logged in: ${email}`);

    res.json({
      success: true,
      token: authData.session.access_token,
      refreshToken: authData.session.refresh_token,
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        phone: user.phone,
        isEmailVerified: user.is_email_verified,
        isPhoneVerified: user.is_phone_verified,
        kycStatus: user.kyc_status,
        role: user.role,
        twoFactorEnabled: twoFactor.enabled,
        referralCode: user.referral_code
      }
    });
  } catch (error) {
    logger.error('Login error:', error);
    res.status(500).json({
      success: false,
      message: 'Login failed. Please try again.'
    });
  }
});

// @route   POST /api/v1/auth/logout
// @desc    Logout user (Session handles token revocation natively in Supabase)
// @access  Private
router.post('/logout', auth, async (req, res) => {
  try {
    // Supabase handles session token invalidation natively via signout
    await supabase.auth.admin.signOut(req.token, 'local');
    logger.info(`User logged out: ${req.user.email}`);
    
    res.json({
      success: true,
      message: 'Logged out successfully'
    });
  } catch (error) {
    logger.error('Logout error:', error);
    res.status(500).json({
      success: false,
      message: 'Logout failed'
    });
  }
});

function sanitizePublicPreferences(prefs) {
  if (!prefs || typeof prefs !== 'object') return {};
  return {
    currency: prefs.currency || 'NGN',
    language: prefs.language || 'en',
    notifications: prefs.notifications || { email: true, sms: true, push: true, marketing: false }
  };
}

// @route   GET /api/v1/auth/profile
// @desc    Get user profile and wallet
// @access  Private
router.get('/profile', auth, async (req, res) => {
  try {
    const { data: wallet } = await supabase
      .from('wallets')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    res.json({
      success: true,
      user: {
        id: req.user.id,
        firstName: req.user.first_name,
        lastName: req.user.last_name,
        email: req.user.email,
        phone: req.user.phone,
        avatar: req.user.avatar,
        dateOfBirth: req.user.date_of_birth,
        address: req.user.address,
        kycStatus: req.user.kyc_status,
        bvnVerified: Boolean(req.user.bvn_verified),
        hasBvn: Boolean(req.user.bvn_number),
        kycDocuments: Array.isArray(req.user.kyc_documents) ? req.user.kyc_documents : [],
        role: req.user.role,
        isEmailVerified: req.user.is_email_verified,
        isPhoneVerified: req.user.is_phone_verified,
        twoFactorEnabled: req.user.two_factor_auth?.enabled || false,
        referralCode: req.user.referral_code,
        preferences: sanitizePublicPreferences(req.user.preferences),
        createdAt: req.user.created_at,
        wallet: wallet
      }
    });
  } catch (error) {
    logger.error('Get profile error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get profile'
    });
  }
});

// @route   PUT /api/v1/auth/profile
// @desc    Update user profile
// @access  Private
router.put('/profile', auth, async (req, res) => {
  try {
    const updates = {};
    
    // Explicitly validate fields to prevent prototype pollution / injection (Issue M-1)
    if (req.body.firstName) updates.first_name = String(req.body.firstName).trim();
    if (req.body.lastName) updates.last_name = String(req.body.lastName).trim();
    if (req.body.phone !== undefined) {
      const cleanPhone = String(req.body.phone).trim();
      const currentPhone = String(req.user.phone || '').trim();
      if (cleanPhone && cleanPhone !== currentPhone) {
        return res.status(400).json({
          success: false,
          message: 'Phone number cannot be changed directly from profile settings. Contact support to complete verified phone change.'
        });
      }
    }
    if (req.body.dateOfBirth) updates.date_of_birth = req.body.dateOfBirth;

    if (req.body.avatar !== undefined) {
      if (req.body.avatar === null || req.body.avatar === '') {
        updates.avatar = null;
      } else {
        const { validateSafeAssetRef } = require('../utils/uploadGuard');
        const check = validateSafeAssetRef(req.body.avatar, { allowDataImage: true, maxBytes: 512 * 1024 });
        if (!check.ok) {
          return res.status(400).json({ success: false, message: check.message });
        }
        updates.avatar = check.value;
      }
    }
    
    if (req.body.address) {
      const { street, city, state, country, zipCode } = req.body.address;
      updates.address = { street, city, state, country, zipCode };
    }

    if (req.body.preferences) {
      const { currency, language, notifications } = req.body.preferences;
      updates.preferences = {
        ...(req.user.preferences || {}),
        currency: currency || 'NGN',
        language: language || 'en',
        notifications: {
          email: notifications?.email !== false,
          sms: notifications?.sms !== false,
          push: notifications?.push !== false,
          marketing: !!notifications?.marketing
        }
      };
    }

    const { data: user, error } = await supabase
      .from('users')
      .update(updates)
      .eq('id', req.user.id)
      .select()
      .single();

    if (error) throw error;

    res.json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        avatar: user.avatar,
        preferences: sanitizePublicPreferences(user.preferences)
      }
    });
  } catch (error) {
    logger.error('Update profile error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update profile'
    });
  }
});

// @route   POST /api/v1/auth/change-password
// @desc    Change password
// @access  Private
router.post('/change-password', auth, [
  body('currentPassword').notEmpty(),
  body('newPassword')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/[A-Z]/).withMessage('Must contain at least one uppercase letter')
    .matches(/[a-z]/).withMessage('Must contain at least one lowercase letter')
    .matches(/[0-9]/).withMessage('Must contain at least one number')
    .matches(/[!@#$%^&*(),.?":{}|<>]/).withMessage('Must contain at least one special character')
], async (req, res) => {
  const anonSupabase = createAnonClient();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { currentPassword, newPassword } = req.body;

    // Verify current password by logging in again via anon client (NOT service-role)
    const { error: verifyError } = await anonSupabase.auth.signInWithPassword({
      email: req.user.email,
      password: currentPassword
    });

    if (verifyError) {
      return res.status(401).json({
        success: false,
        message: 'Current password is incorrect'
      });
    }

    // Update password in Supabase Auth (using the user's client session via pre-instantiated anonSupabase)
    const { error: updateError } = await anonSupabase.auth.updateUser(
      { password: newPassword },
      { global: { headers: { Authorization: `Bearer ${req.token}` } } }
    );

    if (updateError) {
      return res.status(400).json({
        success: false,
        message: updateError.message
      });
    }

    // Revoke all sessions to force re-login (handled by admin API)
    await supabase.auth.admin.signOut(req.token, 'global');
    await Promise.resolve(supabase.from('verified_mfa_sessions').delete().eq('user_id', req.user.id)).catch(() => undefined);

    // Send email notification (SendGrid)
    await sendEmail({
      to: req.user.email,
      subject: 'Password Changed - Kerma',
      template: 'password-changed',
      data: { name: req.user.first_name }
    });

    res.json({
      success: true,
      message: 'Password changed successfully. Please login again.'
    });
  } catch (error) {
    logger.error('Change password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to change password'
    });
  }
});

// @route   POST /api/v1/auth/transaction-pin
// @desc    Set or change transaction PIN
// @access  Private
router.post('/transaction-pin', auth, [
  body('newPin').isLength({ min: 4, max: 4 }).matches(/^\d{4}$/).withMessage('New PIN must be exactly 4 digits'),
  body('currentPin').optional().isLength({ min: 4, max: 4 }).matches(/^\d{4}$/).withMessage('Current PIN must be exactly 4 digits')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { currentPin, newPin } = req.body;
    const { data: profile, error: profileError } = await supabase
      .from('users')
      .select('transaction_pin')
      .eq('id', req.user.id)
      .maybeSingle();

    if (profileError || !profile) {
      return res.status(404).json({ success: false, message: 'User profile not found' });
    }

    if (profile.transaction_pin) {
      if (!currentPin) {
        return res.status(400).json({ success: false, message: 'Current PIN is required to change your transaction PIN' });
      }

      const pinCheck = await verifyUserTransactionPin(req.user.id, currentPin);
      if (!pinCheck.ok) {
        return res.status(pinCheck.status).json({
          success: false,
          message: pinCheck.status === 401 ? 'Current transaction PIN is incorrect' : pinCheck.message
        });
      }
    }

    const hashedPin = await bcrypt.hash(newPin, 12);
    const { error: updateError } = await supabase
      .from('users')
      .update({ transaction_pin: hashedPin, updated_at: new Date().toISOString() })
      .eq('id', req.user.id);

    if (updateError) throw updateError;

    res.json({
      success: true,
      message: profile.transaction_pin ? 'Transaction PIN changed successfully' : 'Transaction PIN set successfully'
    });
  } catch (error) {
    logger.error('Update transaction PIN error:', error);
    res.status(500).json({ success: false, message: 'Failed to update transaction PIN' });
  }
});

// @route   GET /api/v1/auth/transaction-pin/status
// @desc    Check if user has set a transaction PIN
// @access  Private
router.get('/transaction-pin/status', auth, async (req, res) => {
  try {
    const { data: profile } = await supabase
      .from('users')
      .select('transaction_pin')
      .eq('id', req.user.id)
      .maybeSingle();

    res.json({
      success: true,
      hasPin: Boolean(profile?.transaction_pin)
    });
  } catch (error) {
    logger.error('Check transaction PIN status error:', error);
    res.status(500).json({ success: false, message: 'Failed to check PIN status' });
  }
});

// @route   POST /api/v1/auth/transaction-pin/verify
// @desc    Verify transaction PIN for sensitive operations
// @access  Private
router.post('/transaction-pin/verify', auth, [
  body('pin').isLength({ min: 4, max: 4 }).matches(/^\d{4}$/).withMessage('PIN must be 4 digits')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { pin } = req.body;
    const pinCheck = await verifyUserTransactionPin(req.user.id, pin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }

    res.json({ success: true, message: 'PIN verified successfully' });
  } catch (error) {
    logger.error('Verify transaction PIN error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify PIN' });
  }
});

// @route   POST /api/v1/auth/transaction-pin/reset-request
// @desc    Request OTP to reset forgotten transaction PIN
// @access  Private
router.post('/transaction-pin/reset-request', auth, async (req, res) => {
  try {
    const otp = crypto.randomInt(100000, 1000000).toString();
    const codeHash = crypto.createHash('sha256').update(`${req.user.id}:${otp}`).digest('hex');
    const { data: accepted, error: challengeError } = await supabase.rpc('request_pin_reset', {
      p_user_id: req.user.id, p_code_hash: codeHash
    });
    if (challengeError) throw challengeError;
    if (!accepted) return res.status(429).json({ success: false, message: 'Please wait before requesting another reset code.' });

    const { data: userProfile, error: profileError } = await supabase
      .from('users')
      .select('email, phone, first_name')
      .eq('id', req.user.id)
      .maybeSingle();
    if (profileError || !userProfile) throw profileError || new Error('Profile missing');

    // Send OTP via Email & SMS
    const delivery = [sendEmail({
      to: req.user.email,
      subject: 'Transaction PIN Reset OTP - Kerma',
      template: 'notification',
      data: {
        title: 'Transaction PIN Reset Request',
        message: `Your one-time authorization code to reset your Kerma Transaction PIN is: ${otp}. Valid for 10 minutes. Do not share this code with anyone.`
      }
    })];

    if (userProfile?.phone) {
      delivery.push(sendSMS({
        to: userProfile.phone,
        message: `Your Kerma Transaction PIN Reset code is: ${otp}. Valid for 10 mins.`
      }));
    }
    const results = await Promise.allSettled(delivery);
    if (!results.some(result => result.status === 'fulfilled' && result.value !== false && result.value?.success !== false)) {
      return res.status(503).json({ success: false, message: 'Could not deliver the reset code. Please try again later.' });
    }
    res.json({ success: true, message: 'Reset code sent to a registered contact method' });
  } catch (error) {
    logger.error('PIN reset request error:', error);
    res.status(500).json({ success: false, message: 'Failed to initiate PIN reset' });
  }
});

// @route   POST /api/v1/auth/transaction-pin/reset-confirm
// @desc    Confirm OTP and set new transaction PIN
// @access  Private
router.post('/transaction-pin/reset-confirm', auth, [
  body('otp').isLength({ min: 6, max: 6 }).withMessage('Valid 6-digit OTP is required'),
  body('newPin').isLength({ min: 4, max: 4 }).matches(/^\d{4}$/).withMessage('New PIN must be 4 digits')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { otp, newPin } = req.body;
    const hashedPin = await bcrypt.hash(newPin, 12);
    const codeHash = crypto.createHash('sha256').update(`${req.user.id}:${otp}`).digest('hex');
    const { data: confirmed, error: confirmError } = await supabase.rpc('confirm_pin_reset', {
      p_user_id: req.user.id, p_code_hash: codeHash, p_pin_hash: hashedPin
    });
    if (confirmError) throw confirmError;
    if (!confirmed) return res.status(400).json({ success: false, message: 'Invalid or expired OTP code' });

    res.json({ success: true, message: 'Transaction PIN has been reset successfully' });
  } catch (error) {
    logger.error('PIN reset confirm error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset PIN' });
  }
});

// @route   POST /api/v1/auth/2fa/setup
// @desc    Setup 2FA
// @access  Private
router.post('/2fa/setup', auth, async (req, res) => {
  try {
    if (req.user.two_factor_auth?.enabled) {
      return res.status(409).json({ success: false, message: 'Disable existing two-factor authentication before setting it up again.' });
    }
    // Generate secret
    const secret = speakeasy.generateSecret({
      name: `Kerma (${req.user.email})`
    });

    // Generate QR code
    const qrCodeUrl = await QRCode.toDataURL(secret.otpauth_url);

    // Save encrypted secret temporarily in public.users (not enabled until verified)
    const twoFactor = req.user.two_factor_auth || {};
    twoFactor.secret = encryptSecret(secret.base32);
    twoFactor.enabled = false;

    await supabase
      .from('users')
      .update({ two_factor_auth: twoFactor })
      .eq('id', req.user.id);

    res.json({
      success: true,
      secret: secret.base32,
      qrCode: qrCodeUrl
    });
  } catch (error) {
    logger.error('2FA setup error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to setup 2FA'
    });
  }
});

// @route   POST /api/v1/auth/2fa/verify
// @desc    Verify and enable 2FA
// @access  Private
router.post('/2fa/verify', auth, async (req, res) => {
  try {
    const { code } = req.body;
    const twoFactor = req.user.two_factor_auth || {};
    const prefs = req.user.preferences && typeof req.user.preferences === 'object' ? req.user.preferences : {};

    if (prefs.mfaLockUntil && new Date(prefs.mfaLockUntil) > new Date()) {
      return res.status(423).json({
        success: false,
        message: 'Too many failed 2FA attempts. Please try again later.'
      });
    }

    if (!twoFactor.secret) {
      return res.status(400).json({
        success: false,
        message: '2FA setup has not been initialized'
      });
    }
    
    const verified = speakeasy.totp.verify({
      secret: decryptSecret(twoFactor.secret),
      encoding: 'base32',
      token: code,
      window: 1
    });

    if (!verified) {
      const attempts = Number(prefs.mfaAttempts || 0) + 1;
      await supabase.from('users').update({
        preferences: {
          ...prefs,
          mfaAttempts: attempts >= 5 ? 0 : attempts,
          mfaLockUntil: attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null
        }
      }).eq('id', req.user.id);
      return res.status(attempts >= 5 ? 423 : 400).json({
        success: false,
        message: attempts >= 5 ? 'Too many failed 2FA attempts. Locked for 15 minutes.' : 'Invalid verification code'
      });
    }

    // Enable 2FA and generate 64-bit backup codes
    twoFactor.enabled = true;
    
    const rawBackupCodes = Array.from({ length: 10 }, () => 
      crypto.randomBytes(8).toString('hex').toUpperCase()
    );
    
    twoFactor.backupCodes = rawBackupCodes.map(code => 
      crypto.createHash('sha256').update(code).digest('hex')
    );
    
    await approveSession(req.token, req.user.id);
    const { error: enableError } = await supabase.from('users')
      .update({ two_factor_auth: twoFactor }).eq('id', req.user.id);
    if (enableError) throw enableError;

    res.json({
      success: true,
      message: 'Two-factor authentication enabled',
      backupCodes: rawBackupCodes
    });
  } catch (error) {
    logger.error('2FA verify error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to verify 2FA'
    });
  }
});

// @route   POST /api/v1/auth/2fa/disable
// @desc    Disable 2FA
// @access  Private
router.post('/2fa/disable', auth, async (req, res) => {
  const anonSupabase = createAnonClient();
  try {
    const { code, password } = req.body;
    const twoFactor = req.user.two_factor_auth || {};
    const prefs = req.user.preferences && typeof req.user.preferences === 'object' ? req.user.preferences : {};

    if (!password || typeof password !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Current password is required to disable two-factor authentication'
      });
    }

    if (prefs.mfaLockUntil && new Date(prefs.mfaLockUntil) > new Date()) {
      return res.status(423).json({
        success: false,
        message: 'Too many failed 2FA attempts. Please try again later.'
      });
    }
    
    if (!twoFactor.enabled) {
      return res.status(400).json({
        success: false,
        message: '2FA is not enabled'
      });
    }

    const { error: pwError } = await anonSupabase.auth.signInWithPassword({
      email: req.user.email,
      password
    });
    await Promise.resolve(anonSupabase.auth.signOut()).catch(() => undefined);
    if (pwError) {
      return res.status(401).json({
        success: false,
        message: 'Current password is incorrect'
      });
    }

    const verified = speakeasy.totp.verify({
      secret: decryptSecret(twoFactor.secret),
      encoding: 'base32',
      token: code,
      window: 1
    });

    if (!verified) {
      const attempts = Number(prefs.mfaAttempts || 0) + 1;
      await supabase.from('users').update({
        preferences: {
          ...prefs,
          mfaAttempts: attempts >= 5 ? 0 : attempts,
          mfaLockUntil: attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null
        }
      }).eq('id', req.user.id);
      return res.status(attempts >= 5 ? 423 : 400).json({
        success: false,
        message: attempts >= 5 ? 'Too many failed 2FA attempts. Locked for 15 minutes.' : 'Invalid verification code'
      });
    }

    // Disable 2FA and revoke existing MFA-approved sessions
    await supabase
      .from('users')
      .update({ two_factor_auth: { enabled: false } })
      .eq('id', req.user.id);
    await Promise.resolve(supabase.from('verified_mfa_sessions').delete().eq('user_id', req.user.id)).catch(() => undefined);

    res.json({
      success: true,
      message: 'Two-factor authentication disabled'
    });
  } catch (error) {
    logger.error('2FA disable error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to disable 2FA'
    });
  }
});

// @route   POST /api/v1/auth/forgot-password
// @desc    Forgot password
// @access  Public
router.post('/forgot-password', [
  body('email').isEmail().normalizeEmail()
], async (req, res) => {
  try {
    const { email } = req.body;
    
    // Check if user exists in our DB
    const { data: user } = await supabase
      .from('users')
      .select('id, first_name')
      .eq('email', email)
      .maybeSingle();

    if (!user) {
      // Don't reveal account existence for security
      return res.json({
        success: true,
        message: 'If an account exists, a reset link has been sent'
      });
    }

    // Trigger Supabase Auth Password Reset
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password`
    });

    if (error) throw error;

    res.json({
      success: true,
      message: 'If an account exists, a reset link has been sent'
    });
  } catch (error) {
    logger.error('Forgot password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to process request'
    });
  }
});

// @route   POST /api/v1/auth/reset-password
// @desc    Reset password (Supabase Auth flow handles reset password verification natively via frontend session)
// @access  Public
router.post('/reset-password', [
  body('password')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .matches(/[A-Z]/).withMessage('Must contain at least one uppercase letter')
    .matches(/[a-z]/).withMessage('Must contain at least one lowercase letter')
    .matches(/[0-9]/).withMessage('Must contain at least one number')
    .matches(/[!@#$%^&*(),.?":{}|<>]/).withMessage('Must contain at least one special character')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { password, token, refreshToken } = req.body;
    const bearerToken = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : null;
    const accessToken = token || bearerToken;

    if (!accessToken) {
      return res.status(400).json({
        success: false,
        message: 'Reset token is required'
      });
    }

    const recoveryClient = createRecoveryClient(accessToken);

    if (refreshToken) {
      const { error: sessionError } = await recoveryClient.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken
      });
      if (sessionError) {
        return res.status(400).json({ success: false, message: 'Invalid or expired reset token' });
      }
    }

    const { data: authUserData, error: authUserError } = await recoveryClient.auth.getUser(accessToken);
    if (authUserError || !authUserData?.user?.id) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset token' });
    }

    const { error: updateError } = await recoveryClient.auth.updateUser({ password });
    if (updateError) throw updateError;

    await Promise.resolve(supabase.auth.admin?.signOut?.(accessToken, 'global')).catch(() => undefined);
    await Promise.resolve(recoveryClient.auth.signOut()).catch(() => undefined);
    await Promise.resolve(supabase.from?.('verified_mfa_sessions')?.delete?.()?.eq?.('user_id', authUserData.user.id)).catch(() => undefined);

    res.json({
      success: true,
      message: 'Password reset successful. Please login with your new password.'
    });
  } catch (error) {
    logger.error('Reset password error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to reset password'
    });
  }
});

// @route   POST /api/v1/auth/kyc/bvn
// @desc    Submit or verify 11-digit BVN for virtual account unlocking
// @access  Private
router.post('/kyc/bvn', auth, [
  body('bvn').trim().matches(/^\d{11}$/).withMessage('BVN must be exactly 11 digits')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    const { bvn } = req.body;
    let bvnVerified = false;
    let kycStatus = req.user.kyc_status === 'verified' ? 'verified' : 'in_review';

    if (process.env.FLUTTERWAVE_BVN_VERIFY_ENABLED === 'true' && process.env.FLUTTERWAVE_SECRET_KEY) {
      try {
        const flwRes = await axios.get(`https://api.flutterwave.com/v3/kyc/bvns/${bvn}`, {
          headers: { Authorization: `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}` },
          timeout: 15000
        });
        if (flwRes.data?.status === 'success' && flwRes.data?.data) {
          const bvnData = flwRes.data.data;
          const normalizeName = (val) => String(val || '').trim().toLowerCase();
          const bvnFirst = normalizeName(bvnData.first_name);
          const bvnLast = normalizeName(bvnData.last_name);
          const userFirst = normalizeName(req.user.first_name);
          const userLast = normalizeName(req.user.last_name);
          if (!bvnFirst || !bvnLast || bvnFirst !== userFirst || bvnLast !== userLast) {
            return res.status(400).json({
              success: false,
              message: 'BVN identity does not match your registered profile name.'
            });
          }
          bvnVerified = true;
          kycStatus = 'verified';
        } else {
          return res.status(400).json({ success: false, message: 'BVN verification failed with provider.' });
        }
      } catch (flwError) {
        logger.warn('Flutterwave BVN verification error:', flwError.response?.data || flwError.message);
        const providerMessage = String(flwError.response?.data?.message || '');
        const accessRestricted = /IP whitelisting|not enabled|not authorized/i.test(providerMessage) || flwError.response?.status === 403;
        return res.status(accessRestricted ? 503 : 502).json({
          success: false,
          code: accessRestricted ? 'BVN_PROVIDER_ACCESS_REQUIRED' : 'BVN_PROVIDER_UNAVAILABLE',
          message: accessRestricted
            ? 'BVN verification is temporarily unavailable. Please contact support; no verification was completed.'
            : 'BVN verification could not be completed. Please try again later.'
        });
      }
    }

    const { error } = await supabase
      .from('users')
      .update({
        bvn_number: bvn,
        bvn_verified: bvnVerified,
        kyc_status: kycStatus,
        updated_at: new Date().toISOString()
      })
      .eq('id', req.user.id);

    if (error) throw error;

    await createNotification({
      user: req.user.id,
      type: 'account',
      title: bvnVerified ? 'BVN Verified' : 'BVN Submitted',
      message: bvnVerified
        ? 'Your BVN has been verified. You can now generate a dedicated virtual bank account.'
        : 'Your BVN has been submitted and is currently under review.',
      relatedTo: { table: 'users', id: req.user.id }
    }).catch(() => undefined);

    res.json({
      success: true,
      bvnVerified,
      kycStatus,
      message: bvnVerified
        ? 'BVN verified successfully. Virtual accounts are now unlocked.'
        : 'BVN submitted for review. You will be notified once verified.'
    });
  } catch (error) {
    logger.error('Submit BVN error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit BVN' });
  }
});

// Files remain in a private bucket; only this authenticated endpoint accepts uploads.
router.post('/kyc/upload', auth, async (req, res) => {
  try {
  const { fileName, mimeType, content } = req.body;
  const extensions = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  if (!extensions[mimeType] || typeof content !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
    return res.status(400).json({ success: false, message: 'Upload a PDF, JPEG, PNG, or WebP file.' });
  }
  const bytes = Buffer.from(content, 'base64');
  const validSignature = mimeType === 'application/pdf' ? bytes.subarray(0, 5).toString() === '%PDF-'
    : mimeType === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : mimeType === 'image/jpeg' ? bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
        : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!validSignature || bytes.length === 0 || bytes.length > 5 * 1024 * 1024) {
    return res.status(400).json({ success: false, message: 'Invalid document or file exceeds 5 MB.' });
  }
  const path = `${req.user.id}/${crypto.randomUUID()}.${extensions[mimeType]}`;
  const { error } = await supabase.storage.from('kyc-documents').upload(path, bytes, { contentType: mimeType, upsert: false });
  if (error) {
    logger.error('KYC upload failed:', error);
    return res.status(503).json({ success: false, message: 'Document upload is unavailable. Please try again.' });
  }
  return res.json({ success: true, documentPath: path, fileName: String(fileName || 'document').slice(0, 120) });
  } catch (error) {
    logger.error('KYC upload error:', error);
    return res.status(503).json({ success: false, message: 'Document upload is unavailable. Please try again.' });
  }
});

// @route   POST /api/v1/auth/kyc/submit
// @desc    Submit KYC identity document details for review
// @access  Private
router.post('/kyc/submit', auth, [
  body('idType').trim().notEmpty().withMessage('ID type is required'),
  body('idNumber').trim().isLength({ min: 4, max: 64 }).withMessage('Valid ID number is required'),
  body('documentPath').isString().notEmpty().withMessage('Upload an ID document first')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg, errors: errors.array() });
    }

    const { idType, idNumber, documentPath } = req.body;
    if (!['nin', 'passport', 'drivers_license', 'voters_card'].includes(idType)) {
      return res.status(400).json({ success: false, message: 'Invalid ID type' });
    }
    if (!new RegExp(`^${req.user.id}/[0-9a-f-]{36}\\.(pdf|jpg|png|webp)$`, 'i').test(documentPath)) {
      return res.status(400).json({ success: false, message: 'Invalid document path' });
    }
    const { data: files, error: fileError } = await supabase.storage.from('kyc-documents')
      .list(req.user.id, { search: documentPath.split('/')[1], limit: 1 });
    if (fileError || !files?.some(file => file.name === documentPath.split('/')[1])) {
      return res.status(400).json({ success: false, message: 'Uploaded document not found' });
    }
    const existingDocs = Array.isArray(req.user.kyc_documents) ? req.user.kyc_documents : [];
    const nextDocs = [
      ...existingDocs,
      {
        id: `kyc-${Date.now()}`,
        idType,
        idNumber: idNumber.trim(),
        documentPath,
        status: 'in_review',
        submittedAt: new Date().toISOString()
      }
    ];

    const nextStatus = req.user.kyc_status === 'verified' ? 'verified' : 'in_review';
    const { error } = await supabase
      .from('users')
      .update({
        kyc_documents: nextDocs,
        kyc_status: nextStatus,
        updated_at: new Date().toISOString()
      })
      .eq('id', req.user.id);

    if (error) throw error;

    await createNotification({
      user: req.user.id,
      type: 'account',
      title: 'KYC Documents Submitted',
      message: `Your ${idType.replace('_', ' ').toUpperCase()} details have been received for verification.`,
      relatedTo: { table: 'users', id: req.user.id }
    }).catch(() => undefined);

    res.json({
      success: true,
      kycStatus: nextStatus,
      kycDocuments: nextDocs,
      message: 'KYC details submitted for review.'
    });
  } catch (error) {
    logger.error('Submit KYC error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit KYC details' });
  }
});

const EMAIL_VERIFY_SECRET = () => {
  const configured = process.env.EMAIL_VERIFICATION_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('EMAIL_VERIFICATION_SECRET is not configured');
  }
  const fallbackSeed = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!fallbackSeed) throw new Error('EMAIL_VERIFICATION_SECRET is not configured');
  // Domain-separated derived key for non-production environments only
  return crypto.createHmac('sha256', fallbackSeed).update('nadi:email-verification:v1').digest('hex');
};

function signEmailVerifyToken(userId, email, expiresAt) {
  return crypto
    .createHmac('sha256', EMAIL_VERIFY_SECRET())
    .update(`${userId}:${email}:${expiresAt}`)
    .digest('hex');
}

// @route   POST /api/v1/auth/email/send-verification
// @desc    Send email verification link to current user
// @access  Private
router.post('/email/send-verification', auth, async (req, res) => {
  try {
    if (req.user.is_email_verified) {
      return res.json({ success: true, alreadyVerified: true, message: 'Email is already verified.' });
    }

    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    const sig = signEmailVerifyToken(req.user.id, req.user.email, expiresAt);
    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
    const verifyUrl = `${frontendUrl}/dashboard?verifyEmail=${encodeURIComponent(`${req.user.id}.${expiresAt}.${sig}`)}`;

    await sendEmail({
      to: req.user.email,
      template: 'email-verification',
      data: {
        name: req.user.first_name || 'Customer',
        verifyUrl
      }
    });

    res.json({ success: true, message: `Verification email sent to ${req.user.email}` });
  } catch (error) {
    logger.error('Send email verification error:', error);
    res.status(500).json({ success: false, message: 'Failed to send verification email' });
  }
});

// @route   POST /api/v1/auth/email/verify
// @desc    Verify user email with signed token
// @access  Private
router.post('/email/verify', auth, [
  body('token').trim().notEmpty().withMessage('Verification token is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg });
    }

    const parts = String(req.body.token).split('.');
    if (parts.length !== 3) {
      return res.status(400).json({ success: false, message: 'Invalid verification token format' });
    }

    const [userId, expiresStr, sig] = parts;
    const expiresAt = Number(expiresStr);
    if (userId !== req.user.id || !Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      return res.status(400).json({ success: false, message: 'Verification token is invalid or expired' });
    }

    const expectedSig = signEmailVerifyToken(req.user.id, req.user.email, expiresAt);
    if (sig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
      return res.status(400).json({ success: false, message: 'Invalid verification signature' });
    }

    const { error } = await supabase
      .from('users')
      .update({ is_email_verified: true, updated_at: new Date().toISOString() })
      .eq('id', req.user.id);

    if (error) throw error;

    res.json({ success: true, isEmailVerified: true, message: 'Email verified successfully!' });
  } catch (error) {
    logger.error('Verify email error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify email' });
  }
});

module.exports = router;
