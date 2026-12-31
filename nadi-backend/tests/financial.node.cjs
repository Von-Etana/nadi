const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

async function testFinancialOperations({ assistedOnly = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    `);
    const directory = path.join(__dirname, '../supabase/migrations');
    for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
      if (assistedOnly && !['00001','00003','00005','00006','00011','00012','00031'].includes(file.slice(0,5))) continue;
      // PGlite supplies gen_random_uuid; Supabase installs uuid-ossp separately.
      const sql = fs.readFileSync(path.join(directory, file), 'utf8')
        .replace('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";', '');
      try { await db.exec(sql); } catch (error) { throw new Error(`${file}: ${error.message}`, { cause: error }); }
    }
    const privileges = await db.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prosecdef AND
      (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))`);
    assert.deepEqual(privileges.rows, [], 'browser roles cannot execute privileged functions');
    const uid = '11111111-1111-4111-8111-111111111111';
    await db.query(`INSERT INTO auth.users VALUES ($1,'test@example.com','{"first_name":"Test","last_name":"User","phone":"08000000001"}')`, [uid]);
    await db.query(`UPDATE wallets SET naira_balance=1000 WHERE user_id=$1`, [uid]);
    await db.query(`UPDATE users SET preferences=preferences || '{"quidaxUserId":"provider-test"}' WHERE id=$1`, [uid]);
    await db.query(`SELECT process_crypto_deposit('provider-test','deposit-test','btc',0.00012345,'hash')`);
    await db.query(`SELECT process_crypto_deposit('provider-test','deposit-test','btc',0.00012345,'hash')`);
    const wallet = (await db.query(`SELECT crypto_balances FROM wallets WHERE user_id=$1`, [uid])).rows[0];
    assert.equal(Number(wallet.crypto_balances.find(coin => coin.symbol === 'btc').balance), 0.00012345);
    const adminId = '88888888-8888-4888-8888-888888888888';
    await db.query(`INSERT INTO auth.users VALUES ($1,'assisted-admin@example.com','{"phone":"08000000080"}')`, [adminId]);
    await db.query("UPDATE public.users SET role='admin' WHERE id=$1", [adminId]);
    const createQuote = async (kind, details) => (await db.query(`
      INSERT INTO assisted_crypto_orders(user_id,created_by,kind,details,symbol,crypto_amount,naira_amount)
      VALUES($1,$2,$3,$4,'btc',0.00001234,1500) RETURNING id, quoted_quantity`,
      [uid,adminId,kind,JSON.stringify(details)])).rows[0];
    const balance = async () => Number((await db.query(`
      SELECT crypto_balances FROM wallets WHERE user_id=$1`,[uid])).rows[0].crypto_balances.find(coin => coin.symbol === 'btc').balance);
    const approve = (id, actor, qty) => db.query('SELECT approve_assisted_crypto_order($1,$2,$3,$4) AS approval', [id,actor,'btc',qty]);
    const bill = await createQuote('bill',{provider:'15',customerReference:'test',serviceType:'water'});
    assert.equal(bill.quoted_quantity,'0.00001234');
    await assert.rejects(approve(bill.id,adminId,bill.quoted_quantity), /Order not found/);
    await assert.rejects(approve(bill.id,uid,'0.00001235'), /does not match/);
    assert.equal(await balance(),0.00012345);
    const billApproval = (await approve(bill.id,uid,bill.quoted_quantity)).rows[0].approval;
    assert.equal(billApproval.status,'processing');
    await assert.rejects(approve(bill.id,uid,bill.quoted_quantity), /already processed/);
    assert.equal(await balance(),0.00011111);
    for (let i=0;i<2;i++) await db.query('SELECT settle_assisted_crypto_bill($1,false)',[billApproval.transaction_id]);
    assert.equal(await balance(),0.00012345);
    assert.equal((await db.query('SELECT status FROM assisted_crypto_orders WHERE id=$1',[bill.id])).rows[0].status,'refunded');
    const delivery = await createQuote('delivery',{pickup:{address:'A'},delivery:{address:'B'},items:[],package:{}});
    const shipment = (await approve(delivery.id,uid,delivery.quoted_quantity)).rows[0].approval;
    await db.query("SELECT cancel_fulfillment_order('logistics',$1,$2)",[shipment.shipment_id,uid]);
    assert.equal(await balance(),0.00012345);
    assert.equal((await db.query('SELECT status FROM assisted_crypto_orders WHERE id=$1',[delivery.id])).rows[0].status,'refunded');
    const expired = await createQuote('bill',{provider:'15'});
    await db.query("UPDATE assisted_crypto_orders SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
    await assert.rejects(approve(expired.id,uid,expired.quoted_quantity), /expired/);
    assert.equal(await balance(),0.00012345);
    if (assistedOnly) return;
    await db.query(`INSERT INTO nadi_vouchers(code_hash,amount,recipient_id) VALUES ('test-code',250,$1)`, [uid]);
    await db.query(`SELECT redeem_nadi_voucher('test-code',$1)`, [uid]);
    await assert.rejects(db.query(`SELECT redeem_nadi_voucher('test-code',$1)`, [uid]), /already redeemed/);
    assert.equal(Number((await db.query(`SELECT naira_balance FROM wallets WHERE user_id=$1`, [uid])).rows[0].naira_balance), 1250);
    await db.query(`SELECT admin_report_overview(now()-interval '1 day')`);
    assert.equal((await db.query(`SELECT request_pin_reset($1,'code-hash') AS accepted`, [uid])).rows[0].accepted, true);
    assert.equal((await db.query(`SELECT request_pin_reset($1,'another-code') AS accepted`, [uid])).rows[0].accepted, false);
    assert.equal((await db.query(`SELECT confirm_pin_reset($1,'wrong','pin-hash') AS confirmed`, [uid])).rows[0].confirmed, false);
    assert.equal((await db.query(`SELECT confirm_pin_reset($1,'code-hash','pin-hash') AS confirmed`, [uid])).rows[0].confirmed, true);
    assert.equal((await db.query(`SELECT confirm_pin_reset($1,'code-hash','pin-hash') AS confirmed`, [uid])).rows[0].confirmed, false);
    await db.query(`UPDATE pin_reset_challenges SET requested_at=now()-interval '3 minutes' WHERE user_id=$1`, [uid]);
    assert.equal((await db.query(`SELECT request_pin_reset($1,'limited-code') AS accepted`, [uid])).rows[0].accepted, true);
    for (let attempt=0; attempt<5; attempt++) {
      assert.equal((await db.query(`SELECT confirm_pin_reset($1,'wrong','another-pin') AS confirmed`, [uid])).rows[0].confirmed, false);
    }
    assert.equal((await db.query(`SELECT confirm_pin_reset($1,'limited-code','another-pin') AS confirmed`, [uid])).rows[0].confirmed, false);
    await db.query(`UPDATE pin_reset_challenges SET requested_at=now()-interval '3 minutes' WHERE user_id=$1`, [uid]);
    await db.query(`SELECT request_pin_reset($1,'expired-code')`, [uid]);
    await db.query(`UPDATE pin_reset_challenges SET expires_at=now()-interval '1 second' WHERE user_id=$1`, [uid]);
    assert.equal((await db.query(`SELECT confirm_pin_reset($1,'expired-code','another-pin') AS confirmed`, [uid])).rows[0].confirmed, false);
    const debit = (await db.query(`SELECT execute_wallet_debit($1,100,'cancel-test','purchase','logistics','Delivery') AS result`, [uid])).rows[0].result;
    const order = (await db.query(`INSERT INTO logistics_orders(order_number,user_id,transaction_id,pickup,delivery,package,pricing)
      VALUES ('delivery-test',$1,$2,'{}','{}','{}','{"paymentMethod":"wallet"}') RETURNING id`, [uid, debit.tx_id])).rows[0];
    await db.query(`SELECT cancel_fulfillment_order('logistics',$1,$2,'Cancelled')`, [order.id, uid]);
    await db.query(`SELECT cancel_fulfillment_order('logistics',$1,$2,'Cancelled again')`, [order.id, uid]);
    assert.equal(Number((await db.query(`SELECT naira_balance FROM wallets WHERE user_id=$1`, [uid])).rows[0].naira_balance), 1250);
    await db.query(`UPDATE logistics_orders SET status='in_transit' WHERE id=$1`, [order.id]);
    await assert.rejects(db.query(`SELECT cancel_fulfillment_order('logistics',$1,$2,'Too late')`, [order.id, uid]), /after dispatch/);
    const cryptoDebit = (await db.query(`SELECT execute_crypto_debit($1,'btc',0.0001,100,'crypto-cancel','purchase','logistics','Delivery') AS result`, [uid])).rows[0].result;
    await db.query(`SELECT refund_crypto_debit($1,$2,'btc',0.0001,'failed')`, [cryptoDebit.tx_id, uid]);
    await db.query(`SELECT refund_crypto_debit($1,$2,'btc',0.0001,'repeated')`, [cryptoDebit.tx_id, uid]);
    assert.equal(Number((await db.query(`SELECT crypto_balances FROM wallets WHERE user_id=$1`, [uid])).rows[0].crypto_balances.find(coin => coin.symbol === 'btc').balance), 0.00012345);
    await db.query(`UPDATE users SET two_factor_auth='{"enabled":true,"backupCodes":["hash"]}' WHERE id=$1`, [uid]);
    assert.equal((await db.query(`SELECT consume_backup_code($1,'hash') AS consumed`, [uid])).rows[0].consumed, true);
    assert.equal((await db.query(`SELECT consume_backup_code($1,'hash') AS consumed`, [uid])).rows[0].consumed, false);
    const quote = (await db.query(`INSERT INTO giftcard_quotes(user_id,product_id,product_name,amount,currency,total,expires_at)
      VALUES ($1,'123','Test card',10,'USD',100,now()+interval '1 minute') RETURNING id`, [uid])).rows[0];
    const purchase = (await db.query(`SELECT start_giftcard_purchase($1,$2) AS result`, [quote.id, uid])).rows[0].result;
    assert.equal(purchase.started, true);
    assert.equal((await db.query(`SELECT start_giftcard_purchase($1,$2) AS result`, [quote.id, uid])).rows[0].result.started, false);
    await assert.rejects(db.query(`SELECT settle_giftcard_purchase($1,'completed','provider-1','{}')`, [purchase.card.id]), /credentials missing/);
    await db.query(`SELECT settle_giftcard_purchase($1,'completed','provider-1','{"cardNumber":"real-code"}')`, [purchase.card.id]);
    await db.query(`SELECT settle_giftcard_purchase($1,'failed','provider-1','{}')`, [purchase.card.id]);
    assert.equal(Number((await db.query(`SELECT naira_balance FROM wallets WHERE user_id=$1`, [uid])).rows[0].naira_balance), 1150, 'completed card cannot later refund');

    // Verify 00018 security hardening: self-transfer, negative amount, frozen wallet
    await assert.rejects(db.query(`SELECT execute_wallet_transfer($1,$1,50,'s1','r1','self')`, [uid]), /yourself/);
    await assert.rejects(db.query(`SELECT execute_wallet_debit($1,-10,'neg-ref','purchase','wallet','neg')`, [uid]), /positive finite/);
    await db.query(`UPDATE wallets SET is_frozen=true WHERE user_id=$1`, [uid]);
    await assert.rejects(db.query(`SELECT execute_wallet_debit($1,10,'frz-ref','purchase','wallet','frozen')`, [uid]), /frozen/);
    await db.query(`UPDATE wallets SET is_frozen=false WHERE user_id=$1`, [uid]);

    // Verify 00019 atomic referral bonus claim (idempotent)
    const uid2 = '22222222-2222-4222-8222-222222222222';
    await db.query(`INSERT INTO auth.users VALUES ($1,'ref@example.com','{"first_name":"Ref","last_name":"User","phone":"08000000002"}')`, [uid2]);
    await db.query(`UPDATE users SET referred_by=$1 WHERE id=$2`, [uid, uid2]);
    const claim1 = (await db.query(`SELECT claim_referral_bonus($1,500,'REF-1') AS result`, [uid2])).rows[0].result;
    const claim2 = (await db.query(`SELECT claim_referral_bonus($1,500,'REF-2') AS result`, [uid2])).rows[0].result;
    assert.equal(claim1.claimed, true);
    assert.equal(claim2.claimed, false);
    assert.equal(Number((await db.query(`SELECT naira_balance FROM wallets WHERE user_id=$1`, [uid])).rows[0].naira_balance), 1650);
  } finally { await db.close(); }
}

test('fresh migrations and privileged financial operations', () => testFinancialOperations());
test('assisted payment approval and linked refunds', () => testFinancialOperations({ assistedOnly:true }));
