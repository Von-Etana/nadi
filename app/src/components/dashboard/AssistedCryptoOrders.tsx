import { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { httpClient, utilitiesApi } from '@/services/api';

interface Order {
  id: string;
  kind: 'bill' | 'delivery';
  status: 'awaiting_approval' | 'processing' | 'completed' | 'refunded';
  symbol: string;
  quoted_quantity: string;
  naira_amount: number;
  expires_at: string;
  token?: string | null;
  details: {
    pickup?: { address: string };
    delivery?: { address: string; recipientName: string; recipientPhone: string };
    items?: { description: string }[];
    providerName?: string;
    customerReference?: string;
    serviceType?: string;
  };
}

const path = '/assisted-crypto-orders';
const amountLabel = (order: Order) => `${order.quoted_quantity} ${order.symbol.toUpperCase()}`;

export function AssistedCryptoOrders() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const pin = usePinConfirmation();
  const load = async () => {
    setLoading(true);
    const result = await httpClient.get<{ orders: Order[] }>(path);
    setOrders(result.data?.orders ?? []);
    setError(result.error || '');
    setLoading(false);
  };
  useEffect(() => {
    const initialLoad = window.setTimeout(() => { void load(); }, 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
    };
  }, []);

  return (
    <section className="mb-6 space-y-3 border-b pb-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Payment approvals</h3>
        <Button size="icon" variant="ghost" title="Refresh payment requests" aria-label="Refresh payment requests" disabled={loading || busy} onClick={load}><RefreshCw className="h-4 w-4" /></Button>
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p>
        : !orders.length && <p className="text-sm text-muted-foreground">{loading ? 'Loading requests...' : 'No payment requests.'}</p>}
      {orders.map(order => {
        const expired = order.status === 'awaiting_approval' && Date.parse(order.expires_at) <= now;
        return <div key={order.id} className="grid gap-2 border-t py-3 sm:grid-cols-[1fr_auto]">
          <div className="min-w-0 space-y-1 break-words text-sm">
            <p className="font-semibold">{order.kind === 'delivery' ? 'Delivery' : `${order.details.providerName} bill`}</p>
            <p>{order.kind === 'delivery' ? `${order.details.pickup?.address} to ${order.details.delivery?.address}` : `${order.details.serviceType}: ${order.details.customerReference}`}</p>
            {order.kind === 'delivery' && <p>{order.details.items?.[0]?.description} | {order.details.delivery?.recipientName} {order.details.delivery?.recipientPhone}</p>}
            <p><strong>{amountLabel(order)}</strong> (NGN {Number(order.naira_amount).toLocaleString()})</p>
            {order.token && <p>Recharge token: <strong className="select-all">{order.token}</strong></p>}
            <p className="text-xs text-muted-foreground">{expired ? 'Quote expired' : order.status.replaceAll('_', ' ')} | ACO-{order.id}</p>
            {order.status === 'awaiting_approval' && !expired && <p className="text-xs text-muted-foreground">Expires {new Date(order.expires_at).toLocaleString()}</p>}
          </div>
          {!expired && order.status === 'awaiting_approval' && <Button disabled={busy || loading} onClick={() => pin.requestPin(async transactionPin => {
            setBusy(true);
            const result = await httpClient.post(`${path}/${order.id}/approve`, {
              symbol:order.symbol, quantity:order.quoted_quantity, transactionPin
            });
            await load();
            setBusy(false);
            if (result.error) toast.error(result.error);
            else toast.success(result.data?.message || 'Approval recorded');
          }, { title:'Approve crypto payment', description:`Authorize exactly ${amountLabel(order)} for this ${order.kind}.` })}>
            <ShieldCheck className="mr-2 h-4 w-4" />Approve
          </Button>}
        </div>;
      })}
      <TransactionPinModal isOpen={pin.pinModalOpen} onClose={pin.closePinModal} onSuccess={pin.handlePinSuccess}
        title={pin.pinModalTitle} description={pin.pinModalDescription} />
    </section>
  );
}

export function AdminAssistedCryptoOrder({ customers }: { customers: { id:string; email?:string }[] }) {
  const [kind, setKind] = useState('delivery');
  const [category, setCategory] = useState('electricity');
  const [providers, setProviders] = useState<{ id:string; name:string }[]>([]);
  const [provider, setProvider] = useState('');
  const [providerStatus, setProviderStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Order | null>(null);
  useEffect(() => {
    if (kind !== 'bill') return;
    let cancelled = false;
    void utilitiesApi.getProviders(category).then(result => {
      if (cancelled) return;
      const options = result.data?.providers ?? [];
      setProviders(options);
      setProviderStatus(result.error || (!options.length ? 'No billers available.' : ''));
    });
    return () => { cancelled = true; };
  }, [kind, category]);

  return <section className="space-y-3 border-b pb-5">
    <h3 className="font-semibold">Request a crypto payment</h3>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async event => {
      event.preventDefault();
      setCreated(null);
      setBusy(true);
      const data = Object.fromEntries(new FormData(event.currentTarget));
      const result = await httpClient.post<{ order: Order }>(`/admin${path}`, { ...data, kind });
      setBusy(false);
      if (!result.data?.order) toast.error(result.error || 'Request could not be created');
      else setCreated(result.data.order);
    }}>
      <label className="grid gap-1 text-sm">Customer<select name="userId" required className="h-9 w-full rounded border bg-background px-2">
        <option value="">Select customer</option>{customers.filter(user => user.email).map(user => <option key={user.id} value={user.id}>{user.email}</option>)}
      </select></label>
      <label className="grid gap-1 text-sm">Order type<select value={kind} onChange={event => { setKind(event.target.value); setProvider(''); setProviders([]); setProviderStatus(''); setCreated(null); }} className="h-9 rounded border bg-background px-2">
        <option value="delivery">Delivery</option><option value="bill">Utility bill</option>
      </select></label>
      {kind === 'delivery' ? <>
        {['pickup','delivery','recipientName','recipientPhone','description','weight'].map((name,index) => <label key={name} className="grid gap-1 text-sm">
          {['Pickup address','Delivery address','Recipient name','Recipient phone','Item description','Weight (kg)'][index]}
          <Input name={name} required type={name === 'weight' ? 'number' : 'text'} min={name === 'weight' ? 0.1 : undefined} step={name === 'weight' ? 'any' : undefined} />
        </label>)}
      </> : <>
        <label className="grid gap-1 text-sm">Category<select name="category" value={category} onChange={event => { setCategory(event.target.value); setProvider(''); setProviders([]); setProviderStatus(''); }} className="h-9 rounded border bg-background px-2">
          {['electricity','water','cable','internet'].map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="grid gap-1 text-sm">Biller<select name="provider" value={provider} required onChange={event => setProvider(event.target.value)} className="h-9 rounded border bg-background px-2">
          <option value="">{providerStatus || (providers.length ? 'Select biller' : 'Loading billers...')}</option>{providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="grid gap-1 text-sm">Customer account reference<Input name="customerReference" required /></label>
        <label className="grid gap-1 text-sm">Bill amount (NGN)<Input name="amount" type="number" min="100" step="0.01" required /></label>
      </>}
      <label className="grid gap-1 text-sm">Crypto asset<select name="symbol" className="h-9 rounded border bg-background px-2">
        <option value="usdt">USDT</option><option value="btc">BTC</option><option value="eth">ETH</option>
      </select></label>
      <Button className="self-end" disabled={busy || (kind === 'bill' && !provider)} type="submit">{busy ? 'Creating...' : 'Send approval request'}</Button>
    </form>
    {created && <p role="status" className="break-words text-sm">Awaiting customer approval: {amountLabel(created)} | ACO-{created.id} | Expires {new Date(created.expires_at).toLocaleString()}</p>}
  </section>;
}
