const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const axios = require('axios');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');

const supabase = require('../utils/supabase');
const { auth, authorize } = require('../middleware/auth');
const what3words = require('../services/what3words');
const { createNotification } = require('../services/notification');
const quidaxService = require('../services/quidax');
const logger = require('../utils/logger');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { validateSafeAssetRef } = require('../utils/uploadGuard');

router.get('/place-suggestions', auth, rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }), async (req, res) => {
  const input = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (input.length < 3 || input.length > 120) {
    return res.status(400).json({ success: false, message: 'Enter at least three address characters.' });
  }
  const key = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!key) return res.status(503).json({ success: false, message: 'Live place suggestions are not configured.' });
  try {
    const response = await axios.post('https://places.googleapis.com/v1/places:autocomplete', {
      input,
      includedRegionCodes: ['ng'],
      languageCode: 'en'
    }, {
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'suggestions.placePrediction.text.text', 'Content-Type': 'application/json' },
      timeout: 8000
    });
    const suggestions = (response.data?.suggestions || [])
      .map(item => item.placePrediction?.text?.text)
      .filter(value => typeof value === 'string' && value.trim())
      .slice(0, 5);
    return res.json({ success: true, suggestions });
  } catch (error) {
    logger.warn('Place suggestions unavailable:', error.response?.status || error.message);
    return res.status(503).json({ success: false, message: 'Live place suggestions are temporarily unavailable.' });
  }
});

const DISPATCHABLE_STATUSES = ['accepted', 'picked_up', 'in_transit', 'delivered', 'cancelled'];
const TERMINAL_STATUSES = ['cancelled', 'delivered'];
const STATUS_FLOW = {
  pending: ['accepted', 'cancelled'],
  order_created: ['accepted', 'cancelled'],
  accepted: ['picked_up', 'in_transit', 'cancelled'],
  picked_up: ['in_transit', 'delivered'],
  in_transit: ['delivered'],
  delivered: [],
  cancelled: []
};

function sanitizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeScheduledDate(scheduledDate) {
  if (!scheduledDate) return null;
  const parsed = new Date(scheduledDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function buildTrackingLog(status, message, extra = {}) {
  return {
    status,
    timestamp: new Date().toISOString(),
    message,
    ...extra
  };
}

function appendTrackingEvent(tracking, status, message, extra = {}) {
  const existingLogs = Array.isArray(tracking?.logs) ? tracking.logs : [];
  return {
    ...(tracking || {}),
    status,
    logs: [...existingLogs, buildTrackingLog(status, message, extra)]
  };
}

function isValidTransition(currentStatus, nextStatus) {
  const allowed = STATUS_FLOW[currentStatus] || [];
  return allowed.includes(nextStatus);
}

function buildShipmentPaymentSummary({
  paymentMethod,
  reference,
  amount,
  cryptoCoin,
  cryptoQty
}) {
  return {
    method: paymentMethod,
    reference,
    status: 'completed',
    amount,
    currency: paymentMethod === 'crypto' ? cryptoCoin.toUpperCase() : 'NGN',
    cryptoCoin: paymentMethod === 'crypto' ? cryptoCoin : null,
    cryptoQty: paymentMethod === 'crypto' ? cryptoQty : 0
  };
}

// Helper function to resolve addresses (checking for what3words format)
async function resolveAddress(addressStr) {
  if (!addressStr) return null;
  const trimmed = addressStr.trim();
  // Check if it starts with /// or matches the three-word pattern "word.word.word"
  const isW3W = trimmed.startsWith('///') || (/^[a-zA-Z\u00C0-\u017F]+[.\u2022][a-zA-Z\u00C0-\u017F]+[.\u2022][a-zA-Z\u00C0-\u017F]+$/.test(trimmed));
  
  if (isW3W) {
    try {
      const coords = await what3words.convertToCoordinates(trimmed);
      return {
        address: trimmed,
        coordinates: { lat: coords.lat, lng: coords.lng },
        nearestPlace: coords.nearestPlace,
        country: coords.country,
        isWhat3words: true
      };
    } catch (err) {
      logger.warn(`Failed to resolve what3words address: "${trimmed}". Storing as raw text.`);
    }
  }

  return {
    address: trimmed,
    coordinates: null,
    isWhat3words: false
  };
}

// @route   POST /api/v1/logistics/shipments
// @desc    Create a new shipment & charge wallet (Naira or Crypto)
// @access  Private
router.post('/shipments', auth, [
  body('pickupAddress').trim().notEmpty().withMessage('Pickup address is required'),
  body('deliveryAddress').trim().notEmpty().withMessage('Delivery address is required'),
  body('recipientName').trim().notEmpty().withMessage('Recipient name is required'),
  body('recipientPhone').trim().notEmpty().withMessage('Recipient phone is required'),
  body('itemDescription').trim().notEmpty().withMessage('Item description is required'),
  body('weight').isFloat({ min: 0.1 }).withMessage('Weight must be at least 0.1kg'),
  body('serviceType').optional().isIn(['standard', 'express', 'sameDay']).withMessage('Invalid service type'),
  body('paymentMethod').optional().isIn(['wallet', 'crypto']).withMessage('Invalid payment method'),
  body('cryptoCoin').optional().isIn(['btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb', 'BTC', 'ETH', 'USDT', 'USDC', 'SOL', 'BNB']).withMessage('Unsupported cryptocurrency')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      pickupAddress,
      deliveryAddress,
      recipientName,
      recipientPhone,
      itemDescription,
      weight,
      serviceType = 'standard',
      insuranceOptIn = false,
      paymentMethod = 'wallet',
      cryptoCoin = 'usdt',
      deliveryCategory = 'parcel',
      deliveryMode = 'door_to_door',
      scheduledDate = null,
      transactionPin
    } = req.body;

    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }

    const normalizedPickupAddress = sanitizeText(pickupAddress);
    const normalizedDeliveryAddress = sanitizeText(deliveryAddress);
    const normalizedRecipientName = sanitizeText(recipientName);
    const normalizedRecipientPhone = sanitizeText(recipientPhone);
    const normalizedItemDescription = sanitizeText(itemDescription);
    const normalizedScheduledDate = normalizeScheduledDate(scheduledDate);

    if (!normalizedPickupAddress || !normalizedDeliveryAddress || !normalizedRecipientName || !normalizedRecipientPhone || !normalizedItemDescription) {
      return res.status(400).json({
        success: false,
        message: 'Shipment details must not be empty'
      });
    }

    if (scheduledDate && !normalizedScheduledDate) {
      return res.status(400).json({
        success: false,
        message: 'Scheduled delivery date is invalid'
      });
    }

    const weightNum = parseFloat(weight);
    if (Number.isNaN(weightNum) || weightNum < 0.1) {
      return res.status(400).json({
        success: false,
        message: 'Weight must be at least 0.1kg'
      });
    }

    const baseRate = Math.max(1500, weightNum * 500);
    let amount = baseRate;
    if (serviceType === 'express') amount = baseRate * 1.5;
    if (serviceType === 'sameDay') amount = baseRate * 2.5;

    // Apply adjustments based on mode/category
    if (deliveryMode === 'interstate') amount += 3000;
    if (deliveryCategory === 'document') amount = Math.max(1000, amount - 500);

    // Resolve what3words addresses
    const resolvedPickup = await resolveAddress(normalizedPickupAddress);
    const resolvedDelivery = await resolveAddress(normalizedDeliveryAddress);

    const reference = `LOG-TX-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    let debitResult, debitError;
    let cryptoQty = 0;
    const selectedCoin = cryptoCoin.toLowerCase();

    if (paymentMethod === 'crypto') {
      // Fetch current live price (fail closed if provider unavailable)
      let rates;
      try {
        rates = await quidaxService.getLiveRates();
      } catch (rateErr) {
        logger.error('Crypto rate lookup failed for logistics shipment:', rateErr.message);
        return res.status(503).json({ success: false, message: 'Crypto market rates are temporarily unavailable. Please try again.' });
      }
      const price = rates?.[selectedCoin];
      if (!price || price <= 0) {
        return res.status(400).json({ success: false, message: 'Failed to retrieve market conversion price' });
      }

      cryptoQty = Number((amount / price).toFixed(8));

      // Atomic debit from crypto wallet
      const dbRes = await supabase.rpc('execute_crypto_debit', {
        p_user_id: req.user.id,
        p_symbol: selectedCoin,
        p_amount_crypto: cryptoQty,
        p_amount_naira: amount,
        p_ref: reference,
        p_type: 'logistics_payment',
        p_category: 'logistics',
        p_description: `Delivery charge paid with ${selectedCoin.toUpperCase()}: ${normalizedItemDescription}`,
        p_metadata: { serviceType, weight, paymentMethod, cryptoCoin: selectedCoin, deliveryCategory, deliveryMode, scheduledDate: normalizedScheduledDate },
        p_details: {
          pickup: resolvedPickup,
          delivery: { ...resolvedDelivery, recipientName: normalizedRecipientName, recipientPhone: normalizedRecipientPhone }
        }
      });
      debitResult = dbRes.data;
      debitError = dbRes.error;
    } else {
      // Atomic debit from sender Naira wallet
      const dbRes = await supabase.rpc('execute_wallet_debit', {
        p_user_id: req.user.id,
        p_amount: amount,
        p_ref: reference,
        p_type: 'logistics_payment',
        p_category: 'logistics',
        p_description: `Delivery charge: ${normalizedItemDescription}`,
        p_metadata: { serviceType, weight, paymentMethod, deliveryCategory, deliveryMode, scheduledDate: normalizedScheduledDate },
        p_details: {
          pickup: resolvedPickup,
          delivery: { ...resolvedDelivery, recipientName: normalizedRecipientName, recipientPhone: normalizedRecipientPhone }
        }
      });
      debitResult = dbRes.data;
      debitError = dbRes.error;
    }

    if (debitError || !debitResult?.success) {
      logger.error('Logistics wallet debit failed:', debitError);
      return res.status(400).json({
        success: false,
        message: debitError ? debitError.message : 'Debit failed. Check your balance.'
      });
    }

    const txId = debitResult.tx_id;
    const orderNumber = `NADI-LOG-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    try {
      // 2. Insert into logistics_orders
      const { data: order, error: orderError } = await supabase
        .from('logistics_orders')
        .insert({
          order_number: orderNumber,
          user_id: req.user.id,
          transaction_id: txId,
          pickup: resolvedPickup,
          delivery: {
            address: resolvedDelivery.address,
            coordinates: resolvedDelivery.coordinates,
            isWhat3words: resolvedDelivery.isWhat3words,
            recipientName: normalizedRecipientName,
            recipientPhone: normalizedRecipientPhone
          },
          items: [{ description: normalizedItemDescription, weight: weightNum, category: deliveryCategory }],
          package: { weight: weightNum, serviceType, deliveryCategory, deliveryMode, scheduledDate: normalizedScheduledDate },
          pricing: { baseAmount: amount, insurance: 0, total: amount, paymentMethod, cryptoCoin: paymentMethod === 'crypto' ? selectedCoin : null, cryptoQty },
          insurance: { optedIn: insuranceOptIn },
          status: 'pending',
          tracking: {
            status: 'order_created',
            logs: [{ status: 'order_created', timestamp: new Date().toISOString(), message: 'Shipment request received' }]
          }
        })
        .select()
        .single();

      if (orderError || !order) {
        throw orderError || new Error('Failed to create order row');
      }

      // 3. Mark transaction as completed
      await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString()
        })
        .eq('id', txId);

      // Create notification
      await createNotification({
        user_id: req.user.id,
        type: 'order',
        title: 'Shipment Created',
        message: `Your shipment order ${orderNumber} has been successfully created.`,
        related_to: { table: 'logistics_orders', id: order.id }
      }).catch(err => logger.error('Logistics order notification error:', err));

      res.status(201).json({
        success: true,
        message: 'Shipment order created successfully',
        order: {
          ...order,
          reference: order.order_number,
          initialStatus: 'pending'
        },
        payment: buildShipmentPaymentSummary({
          paymentMethod,
          reference,
          amount,
          cryptoCoin: paymentMethod === 'crypto' ? selectedCoin : null,
          cryptoQty
        })
      });
    } catch (dbErr) {
      logger.error('Logistics order insertion failed, initiating refund:', dbErr);

      // Refund the wallet debit (crypto or Naira)
      if (paymentMethod === 'crypto') {
        await supabase.rpc('refund_crypto_debit', {
          p_tx_id: txId,
          p_user_id: req.user.id,
          p_symbol: selectedCoin,
          p_amount_crypto: cryptoQty,
          p_reason: 'Database insertion failure during order creation'
        });
      } else {
        await supabase.rpc('refund_wallet_debit', {
          p_tx_id: txId,
          p_user_id: req.user.id,
          p_amount: amount,
          p_reason: 'Database insertion failure during order creation'
        });
      }

      res.status(500).json({
        success: false,
        message: 'Failed to complete shipment order. Wallet refunded.'
      });
    }
  } catch (error) {
    logger.error('Create shipment error:', error);
    res.status(500).json({ success: false, message: 'Failed to create shipment' });
  }
});

// @route   GET /api/v1/logistics/shipments
// @desc    Get user's shipments
// @access  Private
router.get('/shipments', auth, async (req, res) => {
  try {
    const { data: shipments, error } = await supabase
      .from('logistics_orders')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({
      success: true,
      shipments
    });
  } catch (error) {
    logger.error('Get shipments error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch shipments' });
  }
});

// @route   GET /api/v1/logistics/track/:trackingNumber
// @desc    Track a shipment
// @access  Private
router.get('/track/:trackingNumber', auth, async (req, res) => {
  try {
    const { trackingNumber } = req.params;
    const isOpsUser = ['admin', 'super_admin'].includes(req.user?.role);

    let query = supabase
      .from('logistics_orders')
      .select('*')
      .eq('order_number', trackingNumber);

    if (!isOpsUser) {
      query = query.eq('user_id', req.user.id);
    }

    const { data: shipment, error } = await query.maybeSingle();

    if (error || !shipment) {
      return res.status(404).json({
        success: false,
        message: 'Shipment order not found'
      });
    }

    res.json({
      success: true,
      shipment
    });
  } catch (error) {
    logger.error('Track shipment error:', error);
    res.status(500).json({ success: false, message: 'Failed to track shipment' });
  }
});

// @route   POST /api/v1/logistics/calculate-rate
// @desc    Calculate shipping rate
// @access  Private
router.post('/calculate-rate', auth, [
  body('pickupLocation').notEmpty().withMessage('Pickup location is required'),
  body('deliveryLocation').notEmpty().withMessage('Delivery location is required'),
  body('weight').isFloat({ min: 0.1 }).withMessage('Weight must be at least 0.1kg')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      weight,
      serviceType = 'standard',
      deliveryCategory = 'parcel',
      deliveryMode = 'door_to_door'
    } = req.body;
    const weightNum = parseFloat(weight);
    const baseRate = Math.max(1500, weightNum * 500);
    const standard = Math.max(1500, baseRate + (deliveryMode === 'interstate' ? 3000 : 0) + (deliveryCategory === 'document' ? -500 : 0));
    const express = Math.max(1500, baseRate * 1.5 + (deliveryMode === 'interstate' ? 3000 : 0) + (deliveryCategory === 'document' ? -500 : 0));
    const sameDay = Math.max(1500, baseRate * 2.5 + (deliveryMode === 'interstate' ? 3000 : 0) + (deliveryCategory === 'document' ? -500 : 0));

    const serviceRate = serviceType === 'express' ? express : serviceType === 'sameDay' ? sameDay : standard;

    res.json({
      success: true,
      rate: {
        standard,
        express,
        sameDay,
        total: serviceRate,
        serviceType,
        deliveryCategory,
        deliveryMode,
        currency: 'NGN'
      }
    });
  } catch (error) {
    logger.error('Calculate rate error:', error);
    res.status(500).json({ success: false, message: 'Failed to calculate rate' });
  }
});

// @route   POST /api/v1/logistics/shipments/:id/assign
// @desc    Assign shipment to dispatcher/admin workflow
// @access  Admin
router.post('/shipments/:id/assign', auth, authorize('admin', 'super_admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const assignedTo = sanitizeText(req.body.assignedTo || req.body.assigned_to);
    const notes = sanitizeText(req.body.notes);

    if (!assignedTo) {
      return res.status(400).json({
        success: false,
        message: 'Assigned dispatcher is required'
      });
    }

    const { data: order, error } = await supabase
      .from('logistics_orders')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !order) {
      return res.status(404).json({
        success: false,
        message: 'Shipment order not found'
      });
    }

    if (!['pending', 'order_created', 'created', 'accepted', 'picked_up'].includes(order.status)) {
      return res.status(400).json({
        success: false,
        message: `Shipment cannot be assigned because its status is already: ${order.status}`
      });
    }

    // Best-effort lookup of the assigned rider to enrich tracking & notify them
    let riderUser = null;
    try {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assignedTo);
      const { data: foundRider } = await supabase
        .from('users')
        .select('id, first_name, last_name, email, phone, preferences')
        .eq(isUuid ? 'id' : 'email', assignedTo)
        .maybeSingle();
      if (foundRider?.id) riderUser = foundRider;
    } catch {
      // Non-blocking lookup
    }

    const riderDisplayName = riderUser
      ? `${riderUser.first_name || ''} ${riderUser.last_name || ''}`.trim() || riderUser.email
      : assignedTo;
    const isReassignment = Boolean(order.assigned_to && order.assigned_to !== assignedTo);
    const nextStatus = order.status === 'picked_up' ? 'picked_up' : 'accepted';

    const tracking = appendTrackingEvent(
      order.tracking,
      nextStatus,
      notes || (isReassignment ? `Shipment reassigned to ${riderDisplayName}` : `Shipment assigned to ${riderDisplayName}`),
      {
        assigned_to: assignedTo,
        riderName: riderDisplayName,
        riderPhone: riderUser?.phone || null,
        vehicleType: riderUser?.preferences?.driverProfile?.vehicleType || null,
        vehiclePlate: riderUser?.preferences?.driverProfile?.vehiclePlate || null,
        actor: req.user?.role || 'admin'
      }
    );

    const updates = {
      assigned_to: assignedTo,
      status: nextStatus,
      tracking,
      updated_at: new Date().toISOString()
    };

    const { data: changed, error: updateError } = await supabase
      .from('logistics_orders')
      .update(updates)
      .eq('id', id)
      .eq('status', order.status)
      .select('id')
      .maybeSingle();
    if (updateError) throw updateError;
    if (!changed) return res.status(409).json({ success: false, message: 'Order changed. Refresh and retry.' });

    const shipment = {
      ...order,
      ...updates
    };

    await createNotification({
      user_id: order.user_id,
      type: 'order',
      title: isReassignment ? 'Rider Reassigned' : 'Shipment Assigned',
      message: `Your shipment order ${order.order_number} has been assigned to ${riderDisplayName} and is awaiting pickup.`,
      related_to: { table: 'logistics_orders', id: order.id }
    }).catch(err => logger.error('Shipment assignment notification error:', err));

    if (riderUser?.id) {
      await createNotification({
        user_id: riderUser.id,
        type: 'logistics',
        title: isReassignment ? 'Delivery Reassigned to You' : 'New Delivery Assigned',
        message: `Order ${order.order_number} (${order.delivery?.address || 'See address'}) has been assigned to you.`,
        related_to: { table: 'logistics_orders', id: order.id }
      }).catch(err => logger.warn('Rider assignment notification warning:', err));
    }

    res.json({
      success: true,
      message: isReassignment ? 'Shipment reassigned successfully' : 'Shipment assigned successfully',
      shipment
    });
  } catch (error) {
    logger.error('Assign shipment error:', error);
    res.status(500).json({ success: false, message: 'Failed to assign shipment' });
  }
});

// @route   PATCH /api/v1/logistics/shipments/:id/status
// @desc    Update shipment status, notes and proof
// @access  Admin
router.patch('/shipments/:id/status', auth, authorize('admin', 'super_admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const nextStatus = sanitizeText(req.body.status);
    const notes = sanitizeText(req.body.notes);
    const rawProof = req.body.proof ?? req.body.deliveryProof ?? null;
    let proof = null;
    if (rawProof) {
      const proofCheck = validateSafeAssetRef(rawProof, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!proofCheck.ok) {
        return res.status(400).json({ success: false, message: proofCheck.message });
      }
      proof = proofCheck.value;
    }

    if (!DISPATCHABLE_STATUSES.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid shipment status'
      });
    }

    const { data: order, error } = await supabase
      .from('logistics_orders')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !order) {
      return res.status(404).json({
        success: false,
        message: 'Shipment order not found'
      });
    }

    if (!isValidTransition(order.status, nextStatus)) {
      return res.status(400).json({
        success: false,
        message: `Shipment cannot transition from ${order.status} to ${nextStatus}`
      });
    }

    const refundResult = null;
    if (nextStatus === 'cancelled') {
      const { data, error } = await supabase.rpc('cancel_fulfillment_order', {
        p_kind: 'logistics', p_order_id: order.id, p_actor_id: req.user.id,
        p_reason: notes || 'Order cancelled by administrator'
      });
      if (error || !data?.success) return res.status(400).json({ success: false, message: error?.message || 'Cancellation failed' });
      return res.json({ ...data, shipment: data.order, message: 'Order cancelled and funds refunded' });
    }

    const tracking = appendTrackingEvent(
      order.tracking,
      nextStatus,
      notes || `Shipment status updated to ${nextStatus.replaceAll('_', ' ')}`,
      {
        actor: req.user?.role || 'admin',
        proof: proof || undefined
      }
    );

    const updates = {
      status: nextStatus,
      tracking,
      updated_at: new Date().toISOString()
    };

    if (proof) {
      updates.delivery_proof = proof;
    }

    if (nextStatus === 'cancelled') {
      updates.cancellation = {
        ...(order.cancellation || {}),
        cancelledBy: req.user.id,
        cancelledAt: new Date().toISOString(),
        reason: notes || 'Cancelled by admin',
        refund: refundResult
      };
    }

    const { data: changed, error: updateError } = await supabase
      .from('logistics_orders').update(updates).eq('id',id).eq('status',order.status).select('id').maybeSingle();
    if (updateError) throw updateError;
    if (!changed) return res.status(409).json({ success:false, message:'Order changed. Refresh and retry.' });

    const shipment = {
      ...order,
      ...updates
    };

    await createNotification({
      user_id: order.user_id,
      type: 'order',
      title: `Shipment ${nextStatus.replaceAll('_', ' ')}`,
      message: nextStatus === 'cancelled'
        ? `Your shipment order ${order.order_number} has been cancelled.`
        : `Your shipment order ${order.order_number} is now ${nextStatus.replaceAll('_', ' ')}.`,
      related_to: { table: 'logistics_orders', id: order.id }
    }).catch(err => logger.error('Shipment status notification error:', err));

    res.json({
      success: true,
      message: nextStatus === 'cancelled' ? 'Shipment cancelled and refunded' : 'Shipment status updated successfully',
      shipment,
      refund: refundResult
    });
  } catch (error) {
    logger.error('Update shipment status error:', error);
    res.status(500).json({ success: false, message: 'Failed to update shipment status' });
  }
});

// @route   POST /api/v1/logistics/shipments/:id/cancel
// @desc    Cancel a pending shipment and refund wallet
// @access  Private
router.post('/shipments/:id/cancel', auth, async (req, res) => {
  try {
    const { data, error } = await supabase.rpc('cancel_fulfillment_order', {
      p_kind: 'logistics', p_order_id: req.params.id, p_actor_id: req.user.id,
      p_reason: 'Order cancelled by customer'
    });
    if (error || !data?.success) return res.status(400).json({ success: false, message: error?.message || 'Cancellation failed' });
    return res.json({ ...data, message: 'Order cancelled and funds refunded' });
  } catch (error) {
    logger.error('Cancellation failed:', error);
    return res.status(500).json({ success: false, message: 'Cancellation failed. Please retry.' });
  }
});

// @route   GET /api/v1/logistics/driver/tasks
// @desc    Get delivery and fuel fulfillment tasks assigned to driver
// @access  Private (Driver / Admin)
router.get('/driver/tasks', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const userIdentifier = req.user.id;
    const userEmail = req.user.email;


    // Query logistics shipments and fuel orders
    const [shipmentsRes, fuelRes] = await Promise.all([
      supabase
        .from('logistics_orders')
        .select('*, user:users(first_name, last_name, email, phone)')
        .in('assigned_to', [userIdentifier, userEmail].filter(Boolean))
        .order('created_at', { ascending: false }),
      supabase
        .from('fuel_orders')
        .select('*, user:users(first_name, last_name, email, phone)')
        .in('assigned_driver', [userIdentifier, userEmail].filter(Boolean))
        .order('created_at', { ascending: false })
    ]);

    if (shipmentsRes.error || fuelRes.error) throw shipmentsRes.error || fuelRes.error;
    const tasks = [
      ...(shipmentsRes.data || []).map(s => ({
        id: s.id,
        orderNumber: s.tracking_number || s.order_number || s.id,
        module: 'logistics',
        title: `${s.package?.deliveryCategory || s.delivery_category || 'Parcel'} Delivery (${s.package?.serviceType || s.service_type || 'Standard'})`,
        status: s.status,
        customerName: s.delivery?.recipientName || (s.user ? `${s.user.first_name || ''} ${s.user.last_name || ''}`.trim() : s.recipient_name || 'Customer'),
        customerPhone: s.delivery?.recipientPhone || s.recipient_phone || s.user?.phone || '',
        pickupAddress: s.pickup?.address || 'Warehouse / Hub',
        deliveryAddress: s.delivery?.address || 'Address provided',
        what3words: (s.delivery?.isWhat3words ? s.delivery.address : '') || s.delivery_what3words || s.what3words || '',
        amount: s.pricing?.total || s.amount || s.fee || 0,
        notes: s.notes || s.special_instructions || '',
        createdAt: s.created_at,
        proofOfDelivery: s.delivery_proof || null
      })),
      ...(fuelRes.data || []).map(f => ({
        id: f.id,
        orderNumber: f.order_number || f.id,
        module: 'fuel',
        title: `${(f.fuel_details?.subtype || f.gas_details?.cylinderSize || f.fuel_type || f.type || 'Fuel').toString().toUpperCase()} Delivery (${f.fuel_details?.quantity || f.gas_details?.quantity || f.quantity || 1} units)`,
        status: f.status,
        customerName: f.user ? `${f.user.first_name || ''} ${f.user.last_name || ''}`.trim() : 'Customer',
        customerPhone: f.contact_phone || f.user?.phone || '',
        pickupAddress: 'Depot / Station',
        deliveryAddress: typeof f.delivery_address === 'string' ? f.delivery_address : f.delivery_address?.street || f.delivery_address?.address || 'Address provided',
        what3words: (f.delivery_address?.isWhat3words ? f.delivery_address.address : '') || f.what3words || '',
        amount: f.pricing?.total || f.total_price || f.amount || 0,
        notes: f.customer_notes || f.delivery_instructions || '',
        createdAt: f.created_at,
        proofOfDelivery: f.delivery_proof || null
      }))
    ];

    // Sort by creation descending
    tasks.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Fetch rider availability/profile + daily stats (non-blocking)
    let driverProfile = { availabilityStatus: 'online', vehicleType: 'Bike', vehiclePlate: '', zone: '' };
    try {
      const { data: meRow } = await supabase
        .from('users')
        .select('preferences')
        .eq('id', req.user.id)
        .maybeSingle();
      if (meRow?.preferences?.driverProfile) {
        driverProfile = { ...driverProfile, ...meRow.preferences.driverProfile };
      }
    } catch {
      // Keep default profile
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const activeCount = tasks.filter((t) => !['delivered', 'completed', 'cancelled', 'failed'].includes(t.status)).length;
    const completedAll = tasks.filter((t) => ['delivered', 'completed'].includes(t.status));
    const completedToday = completedAll.filter((t) => new Date(t.proofOfDelivery?.submittedAt || t.createdAt) >= startOfToday).length;

    res.json({
      success: true,
      tasks,
      profile: driverProfile,
      stats: {
        activeCount,
        completedToday,
        totalCompleted: completedAll.length
      }
    });
  } catch (error) {
    logger.error('Driver tasks fetch error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch driver tasks' });
  }
});

// @route   GET /api/v1/logistics/driver/profile
// @desc    Get rider duty status and vehicle profile
// @access  Private (Driver / Admin)
router.get('/driver/profile', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { data: userRow, error } = await supabase
      .from('users')
      .select('id, first_name, last_name, email, phone, preferences')
      .eq('id', req.user.id)
      .maybeSingle();

    if (error) throw error;
    const profile = userRow?.preferences?.driverProfile || {
      availabilityStatus: 'online',
      vehicleType: 'Bike',
      vehiclePlate: '',
      zone: ''
    };
    res.json({ success: true, profile });
  } catch (error) {
    logger.error('Get driver profile error:', error);
    res.status(500).json({ success: false, message: 'Failed to load rider profile' });
  }
});

// @route   PATCH /api/v1/logistics/driver/profile
// @desc    Update rider duty status (online/busy/offline) and vehicle details
// @access  Private (Driver / Admin)
router.patch('/driver/profile', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { availabilityStatus, vehicleType, vehiclePlate, zone } = req.body;
    if (availabilityStatus && !['online', 'busy', 'offline'].includes(availabilityStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid availability status' });
    }

    const { data: userRow, error: fetchErr } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .single();

    if (fetchErr) throw fetchErr;

    const prefs = userRow?.preferences && typeof userRow.preferences === 'object' ? { ...userRow.preferences } : {};
    const nextProfile = {
      ...(prefs.driverProfile || {}),
      ...(availabilityStatus ? { availabilityStatus } : {}),
      ...(vehicleType !== undefined ? { vehicleType: sanitizeText(vehicleType) } : {}),
      ...(vehiclePlate !== undefined ? { vehiclePlate: sanitizeText(vehiclePlate).toUpperCase() } : {}),
      ...(zone !== undefined ? { zone: sanitizeText(zone) } : {}),
      lastActiveAt: new Date().toISOString()
    };

    prefs.driverProfile = nextProfile;
    const { error: saveErr } = await supabase
      .from('users')
      .update({ preferences: prefs, updated_at: new Date().toISOString() })
      .eq('id', req.user.id);

    if (saveErr) throw saveErr;

    res.json({ success: true, message: 'Duty status updated', profile: nextProfile });
  } catch (error) {
    logger.error('Update driver profile error:', error);
    res.status(500).json({ success: false, message: 'Failed to update rider profile' });
  }
});

// @route   POST /api/v1/logistics/driver/onboarding/complete
// @desc    Complete rider first-login onboarding (password setup, vehicle/ID verification, agreement)
// @access  Private (Driver / Admin)
router.post('/driver/onboarding/complete', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const {
      currentPassword,
      newPassword,
      phone,
      vehicleType,
      vehiclePlate,
      zone,
      emergencyContactName,
      emergencyContactPhone,
      licensePhotoUrl,
      profilePhotoUrl,
      acceptedAgreement
    } = req.body;

    if (acceptedAgreement !== true) {
      return res.status(400).json({ success: false, message: 'You must accept the Kerma Rider Safety & Delivery Agreement' });
    }
    if (!sanitizeText(phone) || !sanitizeText(vehicleType) || !sanitizeText(vehiclePlate)) {
      return res.status(400).json({ success: false, message: 'Phone number, vehicle type, and plate number are required' });
    }

    const { data: userRow, error: fetchErr } = await supabase
      .from('users')
      .select('id, email, phone, preferences')
      .eq('id', req.user.id)
      .single();

    if (fetchErr || !userRow) {
      return res.status(404).json({ success: false, message: 'Rider account not found' });
    }

    const prefs = userRow.preferences && typeof userRow.preferences === 'object' ? { ...userRow.preferences } : {};
    const currentProfile = prefs.driverProfile && typeof prefs.driverProfile === 'object' ? { ...prefs.driverProfile } : {};

    const isBike = String(vehicleType).trim().toLowerCase() === 'bike';
    if (!isBike && !licensePhotoUrl && !currentProfile.licensePhotoUrl) {
      return res.status(400).json({
        success: false,
        message: "Driver's license photo is required for Car, Van, and Truck riders."
      });
    }

    const updates = {
      phone: sanitizeText(phone),
      updated_at: new Date().toISOString()
    };

    // Require password change via Supabase Auth if mustChangePassword is set or newPassword is supplied
    if (currentProfile.mustChangePassword || newPassword) {
      if (!newPassword || String(newPassword).length < 8) {
        return res.status(400).json({ success: false, message: 'New password must be at least 8 characters' });
      }
      if (!currentPassword) {
        return res.status(400).json({ success: false, message: 'Please enter the temporary password provided by Admin' });
      }
      const { createClient } = require('@supabase/supabase-js');
      const anonClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const { error: verifyErr } = await anonClient.auth.signInWithPassword({
        email: userRow.email,
        password: String(currentPassword)
      });
      if (verifyErr) {
        return res.status(400).json({ success: false, message: 'Current temporary password is incorrect' });
      }
      const { error: pwdErr } = await supabase.auth.admin.updateUserById(req.user.id, {
        password: String(newPassword)
      });
      if (pwdErr) {
        return res.status(400).json({ success: false, message: pwdErr.message || 'Failed to update password' });
      }
    }

    let safeLicenseUrl = currentProfile.licensePhotoUrl || null;
    if (licensePhotoUrl) {
      const check = validateSafeAssetRef(licensePhotoUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!check.ok) {
        return res.status(400).json({ success: false, message: `License/ID photo invalid: ${check.message}` });
      }
      safeLicenseUrl = check.value;
    }

    let safeProfileUrl = currentProfile.profilePhotoUrl || null;
    if (profilePhotoUrl) {
      const check = validateSafeAssetRef(profilePhotoUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!check.ok) {
        return res.status(400).json({ success: false, message: `Profile photo invalid: ${check.message}` });
      }
      safeProfileUrl = check.value;
      updates.avatar = safeProfileUrl;
    }

    const nextProfile = {
      ...currentProfile,
      availabilityStatus: 'online',
      vehicleType: sanitizeText(vehicleType),
      vehiclePlate: sanitizeText(vehiclePlate).toUpperCase(),
      zone: sanitizeText(zone || currentProfile.zone || ''),
      emergencyContactName: sanitizeText(emergencyContactName || currentProfile.emergencyContactName || ''),
      emergencyContactPhone: sanitizeText(emergencyContactPhone || currentProfile.emergencyContactPhone || ''),
      licensePhotoUrl: safeLicenseUrl,
      profilePhotoUrl: safeProfileUrl,
      acceptedAgreementAt: new Date().toISOString(),
      onboardingCompleted: true,
      mustChangePassword: false,
      onboardingCompletedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString()
    };

    prefs.driverProfile = nextProfile;
    updates.preferences = prefs;

    const { error: saveErr } = await supabase
      .from('users')
      .update(updates)
      .eq('id', req.user.id);

    if (saveErr) throw saveErr;

    res.json({
      success: true,
      message: 'Onboarding completed! You are now online and ready to receive deliveries.',
      profile: nextProfile
    });
  } catch (error) {
    logger.error('Driver onboarding completion error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete rider onboarding' });
  }
});

// @route   POST /api/v1/logistics/driver/tasks/:id/decline
// @desc    Release/return an assigned delivery back to the admin dispatch queue before pickup
// @access  Private (Driver / Admin)
router.post('/driver/tasks/:id/decline', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const moduleName = req.body.module === 'fuel' ? 'fuel' : 'logistics';
    const reason = sanitizeText(req.body.reason) || 'Rider unable to fulfill order';

    const table = moduleName === 'fuel' ? 'fuel_orders' : 'logistics_orders';
    const assignmentCol = moduleName === 'fuel' ? 'assigned_driver' : 'assigned_to';

    const { data: order, error: fetchErr } = await supabase
      .from(table)
      .select('*')
      .eq('id', id)
      .in(assignmentCol, [req.user.id, req.user.email].filter(Boolean))
      .maybeSingle();

    if (fetchErr || !order) {
      return res.status(404).json({ success: false, message: 'Assigned task not found' });
    }

    if (!['pending', 'accepted', 'order_created', 'created'].includes(order.status)) {
      return res.status(409).json({
        success: false,
        message: `Cannot release order after it has been ${order.status.replace('_', ' ')}`
      });
    }

    const riderName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
    const updates = {
      [assignmentCol]: null,
      status: 'pending',
      tracking: appendTrackingEvent(order.tracking, 'pending', `Returned to dispatch queue by ${riderName}: ${reason}`, {
        actor: req.user.id,
        declinedBy: riderName,
        reason
      }),
      updated_at: new Date().toISOString()
    };

    const { error: updateErr } = await supabase
      .from(table)
      .update(updates)
      .eq('id', id);

    if (updateErr) throw updateErr;

    res.json({ success: true, message: 'Order returned to dispatch queue' });
  } catch (error) {
    logger.error('Driver decline task error:', error);
    res.status(500).json({ success: false, message: 'Failed to release delivery task' });
  }
});

// @route   PATCH /api/v1/logistics/driver/tasks/:id
// @desc    Update delivery task status and attach Proof of Delivery
// @access  Private (Driver / Admin)
router.patch('/driver/tasks/:id', auth, authorize('driver', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status, note, proofUrl: rawProofUrl, module = 'logistics' } = req.body;
    let proofUrl = null;
    if (rawProofUrl) {
      const proofCheck = validateSafeAssetRef(rawProofUrl, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!proofCheck.ok) {
        return res.status(400).json({ success: false, message: proofCheck.message });
      }
      proofUrl = proofCheck.value;
    }

    if (!['logistics','fuel'].includes(module)) return res.status(400).json({success:false,message:'Invalid module'});
    const allowed = module === 'fuel' ? ['accepted','dispatched','delivered'] : ['accepted','picked_up','in_transit','delivered'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid task status' });
    }

    const table = module === 'fuel' ? 'fuel_orders' : 'logistics_orders';
    const assignment = module === 'fuel' ? 'assigned_driver' : 'assigned_to';
    const { data: order, error: fetchErr } = await supabase
      .from(table)
      .select('*, user:users(id, email, first_name, last_name)')
      .eq('id', id)
      .in(assignment,[req.user.id,req.user.email].filter(Boolean))
      .maybeSingle();

    if (fetchErr || !order) {
      return res.status(404).json({ success: false, message: 'Task order not found' });
    }

    const flow = module === 'fuel' ? { pending:['accepted'], accepted:['dispatched'], dispatched:['delivered'] } : STATUS_FLOW;
    if (!(flow[order.status] || []).includes(status)) return res.status(409).json({success:false,message:'Invalid status transition'});
    const updates = {
      tracking: appendTrackingEvent(order.tracking, status, note || 'Delivery status updated', { actor:req.user.id }),
      status,
      updated_at: new Date().toISOString()
    };

    if (proofUrl || note) {
      updates.delivery_proof = {
        url: proofUrl || null,
        note: note || '',
        submittedAt: new Date().toISOString(),
        driverName: `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim()
      };
    }

    const {data: changed,error: updateError} = await supabase.from(table).update(updates).eq('id',id)
      .eq('status',order.status).in(assignment,[req.user.id,req.user.email].filter(Boolean)).select('id').maybeSingle();
    if(updateError) throw updateError;
    if(!changed) return res.status(409).json({success:false,message:'Order changed. Refresh and retry.'});

    // Notify customer
    const targetUserId = order.user_id || order.user?.id;
    if (targetUserId) {
      await createNotification({
        user: targetUserId,
        type: 'logistics',
        title: `Order Status: ${status.replace('_', ' ').toUpperCase()}`,
        message: `Your ${module === 'fuel' ? 'fuel/gas order' : 'package delivery'} (${order.order_number || order.tracking_number || id}) is now ${status.replace('_', ' ')}.`,
        relatedTo: { table, id },
        channels: { inApp: true, email: true, sms: true }
      }).catch(err => logger.warn('Driver task notification warning:', err));
    }

    res.json({ success: true, message: `Task marked as ${status}`, status });
  } catch (error) {
    logger.error('Driver task update error:', error);
    res.status(500).json({ success: false, message: 'Failed to update task' });
  }
});

module.exports = router;
