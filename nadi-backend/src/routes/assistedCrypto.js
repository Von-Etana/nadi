const express = require('express');
const supabase = require('../utils/supabase');
const { auth } = require('../middleware/auth');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const quidax = require('../services/quidax');
const reloadly = require('../services/reloadly');
const flutterwave = require('../services/flutterwaveBills');
const { reconcileAssistedBill } = require('../services/assistedCryptoBills');
const { createNotification } = require('../services/notification');
const logger = require('../utils/logger');

const adminRouter = express.Router();
const customerRouter = express.Router();
const table = 'assisted_crypto_orders';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const categories = { electricity: 'ELECTRICITY_BILL_PAYMENT', water: 'WATER_BILL_PAYMENT', cable: 'TV_BILL_PAYMENT', internet: 'INTERNET_BILL_PAYMENT' };
const clean = (value, max = 250) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const columns = 'id,kind,details,symbol,quoted_quantity,naira_amount,status,expires_at,created_at,transaction_id,shipment_id';

adminRouter.post('/', async (req, res) => {
  try {
    const { userId, kind, symbol } = req.body;
    if (!uuid.test(userId) || userId === req.user.id || !['delivery','bill'].includes(kind) || !['btc','eth','usdt'].includes(symbol)) {
      return res.status(400).json({ message: 'Select another customer, an order type, and a supported coin.' });
    }
    const { data: user, error: userError } = await supabase.from('users').select('id').eq('id',userId).eq('role','user').eq('is_active',true).maybeSingle();
    if (userError) throw userError;
    if (!user) return res.status(404).json({ message: 'Active customer not found.' });
    let details;
    let amount;
    if (kind === 'delivery') {
      const pickup = clean(req.body.pickup), delivery = clean(req.body.delivery);
      const recipientName = clean(req.body.recipientName, 120), recipientPhone = clean(req.body.recipientPhone, 25);
      const description = clean(req.body.description), weight = Number(req.body.weight);
      if (!pickup || !delivery || !recipientName || !/^\+?[\d ()-]{7,25}$/.test(recipientPhone) || !description || !Number.isFinite(weight) || weight < 0.1 || weight > 1000) {
        return res.status(400).json({ message: 'Enter pickup, destination, recipient, phone, item, and a valid weight.' });
      }
      amount = Math.max(1500, weight * 500);
      details = { pickup: { address: pickup }, delivery: { address: delivery, recipientName, recipientPhone },
        items: [{ description, weight, category: 'parcel' }], package: { weight, serviceType: 'standard', deliveryCategory: 'parcel', deliveryMode: 'door_to_door' } };
    } else {
      const category = clean(req.body.category), provider = clean(req.body.provider);
      const customerReference = clean(req.body.customerReference, 120);
      amount = Number(req.body.amount);
      if (!Object.hasOwn(categories,category) || !customerReference || !Number.isFinite(amount) || amount < 100 || amount > 500000) {
        return res.status(400).json({ message: 'Enter a bill category, account reference, and valid NGN amount.' });
      }
      const biller = flutterwave.parseFlwProviderId(provider) ? await flutterwave.findBillerByProviderId(provider,category)
        : /^\d+$/.test(provider) ? (await reloadly.getBillers('NG')).find(b => String(b.billerId || b.id) === provider && b.type === categories[category]) : null;
      if (!biller || amount < Number(biller.minAmount || biller.minLocalTransactionAmount || 0) ||
          amount > Number(biller.maxAmount || biller.maxLocalTransactionAmount || 500000)) {
        return res.status(400).json({ message: 'Biller unavailable or amount outside its limits.' });
      }
      details = { provider, providerName: biller.name, serviceType: category, customerReference };
    }
    amount = Number(amount.toFixed(2));
    const rate = Number((await quidax.getLiveRates())[symbol]);
    const quantity = (amount / rate).toFixed(8);
    if (!Number.isFinite(rate) || rate <= 0 || Number(quantity) <= 0) return res.status(503).json({ message: 'Crypto quote unavailable.' });
    const { data, error } = await supabase.from(table).insert({
      user_id: userId, created_by: req.user.id, kind, details, symbol, crypto_amount: quantity, naira_amount: amount
    }).select(columns).single();
    if (error) throw error;
    await createNotification({ user_id: userId, type: 'order', title: 'Payment approval requested',
      message: 'Review the exact crypto quote in your Wallet before approving.', related_to: { table, id: data.id } }).catch(() => {});
    res.status(201).json({ success: true, order: data });
  } catch (error) {
    logger.error('Assisted quote creation failed:', error.message);
    res.status(503).json({ message: 'Could not create payment request.' });
  }
});

customerRouter.use(auth);
customerRouter.get('/', async (req,res) => {
  const { data, error } = await supabase.from(table).select(columns).eq('user_id',req.user.id).order('created_at',{ ascending:false }).limit(30);
  if (error) return res.status(503).json({ message: 'Could not load payment requests.' });
  const completedBillIds = data.filter(order => order.kind === 'bill' && order.status === 'completed').map(order => order.transaction_id);
  if (!completedBillIds.length) return res.json({ success:true, orders:data });
  const { data: receipts, error: receiptError } = await supabase.from('transactions').select('id,utility_details').eq('user_id',req.user.id).in('id',completedBillIds);
  if (receiptError) return res.status(503).json({ message:'Could not load payment receipts.' });
  const tokens = new Map(receipts.map(tx => [tx.id, tx.utility_details?.token]));
  res.json({ success:true, orders:data.map(order => ({ ...order, token: tokens.get(order.transaction_id) || null })) });
});

customerRouter.post('/:id/approve', async (req,res) => {
  const { symbol, quantity, transactionPin } = req.body;
  if (!uuid.test(req.params.id) || !['btc','eth','usdt'].includes(symbol) || typeof quantity !== 'string' || !/^\d{1,22}\.\d{8}$/.test(quantity)) {
    return res.status(400).json({ message: 'Invalid payment approval.' });
  }
  try {
    const pin = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pin.ok) return res.status(pin.status).json({ message: pin.message });
    const { data: order, error } = await supabase.rpc('approve_assisted_crypto_order', {
      p_id:req.params.id, p_user_id:req.user.id, p_symbol:symbol, p_quantity:quantity
    });
    if (error || !order) {
      logger.warn('Assisted approval rejected:', error?.message);
      return res.status(409).json({ message: 'Approval could not be recorded. Check the quote expiry, wallet balance, and order status.' });
    }
    const reference = 'ACO-' + order.id;
    if (order.kind === 'delivery') return res.json({ success:true, message:'Payment approved. Your delivery is awaiting dispatch.', reference });

    const { provider, serviceType, customerReference } = order.details;
    try {
      if (flutterwave.parseFlwProviderId(provider)) {
        await flutterwave.payBill({ providerId:provider, category:serviceType, customer:customerReference, amount:order.naira_amount, reference });
      } else {
        await reloadly.payBill({ billerId:Number(provider), accountNumber:customerReference, amount:order.naira_amount, referenceId:reference });
      }
    } catch (providerError) {
      logger.warn('Assisted bill submission needs verification', { reference, status:providerError.response?.status });
    }
    // Acknowledgement alone isn't final settlement. Verify by reference even after an error.
    await reconcileAssistedBill({ id:order.transaction_id, reference, utility_details:order.details }).catch(() => {});
    return res.status(202).json({ success:true, message:'Approval recorded. Refresh the request for the bill payment status. Do not submit it again.', reference });
  } catch (error) {
    logger.error('Assisted approval failed:', error.message);
    return res.status(503).json({ message:'Could not confirm approval. Refresh the request before trying again.' });
  }
});

module.exports = { adminRouter, customerRouter };
