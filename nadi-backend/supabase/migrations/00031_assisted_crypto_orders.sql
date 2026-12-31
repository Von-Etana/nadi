BEGIN;

CREATE TABLE public.assisted_crypto_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  created_by uuid NOT NULL REFERENCES public.users(id),
  kind text NOT NULL CHECK (kind IN ('delivery', 'bill')),
  details jsonb NOT NULL,
  symbol text NOT NULL CHECK (symbol IN ('btc', 'eth', 'usdt')),
  crypto_amount numeric(30,8) NOT NULL CHECK (crypto_amount > 0 AND crypto_amount <> 'NaN'::numeric),
  quoted_quantity text GENERATED ALWAYS AS (crypto_amount::text) STORED,
  naira_amount numeric(15,2) NOT NULL CHECK (naira_amount > 0),
  status text NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('awaiting_approval', 'processing', 'completed', 'refunded')),
  transaction_id uuid UNIQUE REFERENCES public.transactions(id),
  shipment_id uuid UNIQUE REFERENCES public.logistics_orders(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id <> created_by)
);
CREATE INDEX ON public.assisted_crypto_orders (user_id, created_at DESC);
ALTER TABLE public.assisted_crypto_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.assisted_crypto_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.assisted_crypto_orders TO service_role;

CREATE FUNCTION public.approve_assisted_crypto_order(p_id uuid, p_user_id uuid, p_symbol text, p_quantity numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o public.assisted_crypto_orders%ROWTYPE; debit jsonb; tx uuid; shipment uuid; ref text;
BEGIN
  SELECT * INTO o FROM public.assisted_crypto_orders WHERE id=p_id AND user_id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF o.status <> 'awaiting_approval' OR o.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Order already processed or quote expired';
  END IF;
  IF o.symbol IS DISTINCT FROM p_symbol OR o.crypto_amount IS DISTINCT FROM p_quantity THEN
    RAISE EXCEPTION 'Approved amount does not match the quote';
  END IF;
  PERFORM 1 FROM public.users WHERE id=p_user_id AND is_active AND role='user';
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
  PERFORM 1 FROM public.wallets WHERE user_id=p_user_id AND is_active AND NOT COALESCE(is_frozen,false) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wallet unavailable'; END IF;
  ref := 'ACO-' || o.id;
  debit := public.execute_crypto_debit(p_user_id,o.symbol,o.crypto_amount,o.naira_amount,ref,
    CASE o.kind WHEN 'bill' THEN 'utility_payment' ELSE 'logistics_payment' END,
    CASE o.kind WHEN 'bill' THEN 'utility' ELSE 'logistics' END,
    'Approved assisted ' || o.kind, jsonb_build_object('assistedOrderId',o.id), o.details);
  tx := (debit->>'tx_id')::uuid;
  IF tx IS NULL THEN RAISE EXCEPTION 'Debit failed'; END IF;
  IF o.kind='delivery' THEN
    INSERT INTO public.logistics_orders(order_number,user_id,transaction_id,pickup,delivery,items,package,pricing,status,tracking)
    VALUES(ref,p_user_id,tx,o.details->'pickup',o.details->'delivery',o.details->'items',o.details->'package',
      jsonb_build_object('total',o.naira_amount,'baseAmount',o.naira_amount,'paymentMethod','crypto',
        'cryptoCoin',o.symbol,'cryptoQty',o.crypto_amount,'assistedOrderId',o.id),
      'pending',jsonb_build_object('status','pending','logs',jsonb_build_array(jsonb_build_object(
        'status','pending','message','Customer approved crypto payment','timestamp',now()))))
    RETURNING id INTO shipment;
    UPDATE public.transactions SET status='completed',completed_at=now() WHERE id=tx;
  END IF;
  UPDATE public.assisted_crypto_orders SET transaction_id=tx,shipment_id=shipment,
    status=CASE o.kind WHEN 'bill' THEN 'processing' ELSE 'completed' END
    WHERE id=o.id RETURNING * INTO o;
  RETURN to_jsonb(o);
END $$;

CREATE FUNCTION public.settle_assisted_crypto_bill(p_transaction_id uuid, p_paid boolean, p_token text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o public.assisted_crypto_orders%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.assisted_crypto_orders WHERE transaction_id=p_transaction_id AND kind='bill' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF o.status <> 'processing' THEN RETURN true; END IF;
  IF p_paid THEN
    UPDATE public.transactions SET status='completed', completed_at=now(), updated_at=now(),
      utility_details=utility_details || jsonb_build_object('token',p_token) WHERE id=p_transaction_id;
  ELSE
    PERFORM public.refund_crypto_debit(p_transaction_id,o.user_id,o.symbol,o.crypto_amount,'Assisted bill rejected by provider');
    IF NOT EXISTS (SELECT 1 FROM public.transactions WHERE id=p_transaction_id AND status='refunded') THEN
      RAISE EXCEPTION 'Refund not confirmed';
    END IF;
  END IF;
  UPDATE public.assisted_crypto_orders SET status=CASE WHEN p_paid THEN 'completed' ELSE 'refunded' END WHERE id=o.id;
  RETURN true;
END $$;

-- Delivery cancellation already refunds the linked debit; keep the quote status in sync.
CREATE FUNCTION public.sync_assisted_delivery_refund() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE public.assisted_crypto_orders SET status='refunded'
  WHERE transaction_id=NEW.id AND kind='delivery' AND status='completed';
  RETURN NEW;
END $$;
CREATE TRIGGER sync_assisted_delivery_refund AFTER UPDATE OF status ON public.transactions
FOR EACH ROW WHEN (NEW.status='refunded' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.sync_assisted_delivery_refund();

REVOKE ALL ON FUNCTION public.approve_assisted_crypto_order(uuid,uuid,text,numeric),
  public.settle_assisted_crypto_bill(uuid,boolean,text), public.sync_assisted_delivery_refund()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_assisted_crypto_order(uuid,uuid,text,numeric),
  public.settle_assisted_crypto_bill(uuid,boolean,text) TO service_role;
COMMIT;
