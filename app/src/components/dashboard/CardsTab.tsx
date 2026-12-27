import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Unlock
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TransactionPinModal } from '@/components/TransactionPinModal';
import { usePinConfirmation } from '@/hooks/usePinConfirmation';
import { cardsApi } from '@/services/api';

type CardConfig = {
  enabled: boolean;
  creationFeeNgn: number;
  usdToNgnRate: number;
  fundingMarginPercent: number;
  minFundUsd: number;
  maxFundUsd: number;
  minFundNgn: number;
  maxFundNgn: number;
  maxCardsPerUser: number;
  requireKyc: boolean;
};

type VirtualCard = {
  id: string;
  currency: 'USD' | 'NGN';
  card_brand: string;
  card_label: string;
  masked_pan: string;
  last4: string;
  expiration: string;
  balance: number;
  status: 'active' | 'frozen' | 'terminated';
  billing_name: string;
};

type RevealedDetails = {
  cardPan: string;
  cvv: string;
  expiration: string;
  nameOnCard: string;
  balance: number;
  currency: string;
  billingAddress?: { address?: string; city?: string; state?: string; zipCode?: string };
};

export const CardsTab = () => {
  const {
    pinModalOpen,
    pinModalTitle,
    pinModalDescription,
    requestPin,
    handlePinSuccess,
    closePinModal
  } = usePinConfirmation();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [config, setConfig] = useState<CardConfig | null>(null);
  const [nairaBalance, setNairaBalance] = useState(0);
  const [cards, setCards] = useState<VirtualCard[]>([]);
  const [revealed, setRevealed] = useState<Record<string, RevealedDetails>>({});

  // Create card modal
  const [createOpen, setCreateOpen] = useState(false);
  const [currency, setCurrency] = useState<'USD' | 'NGN'>('USD');
  const [label, setLabel] = useState('');
  const [initAmount, setInitAmount] = useState('10');

  // Fund / Withdraw modal
  const [moneyModal, setMoneyModal] = useState<{ card: VirtualCard; mode: 'fund' | 'withdraw' } | null>(null);
  const [moneyAmount, setMoneyAmount] = useState('');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [cfgRes, cardsRes] = await Promise.all([cardsApi.getConfig(), cardsApi.getCards()]);
      if (cfgRes.data?.success) {
        setConfig(cfgRes.data.config);
        setNairaBalance(Number(cfgRes.data.nairaBalance || 0));
      }
      if (cardsRes.data?.success) {
        setCards(cardsRes.data.cards || []);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load virtual cards');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const estimateNgnCost = (amt: number, curr: 'USD' | 'NGN', withFee: boolean) => {
    if (!config || !Number.isFinite(amt) || amt <= 0) return 0;
    const base = curr === 'USD' ? amt * config.usdToNgnRate * (1 + config.fundingMarginPercent / 100) : amt;
    return Math.round((base + (withFee ? config.creationFeeNgn : 0)) * 100) / 100;
  };

  const handleCreateCard = () => {
    const amt = Number(initAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid initial funding amount');
      return;
    }
    const cost = estimateNgnCost(amt, currency, true);
    if (cost > nairaBalance) {
      toast.error(`Insufficient Naira balance (need ₦${cost.toLocaleString()})`);
      return;
    }
    setCreateOpen(false);
    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await cardsApi.createCard({
            currency,
            amount: amt,
            label: label.trim() || `Kerma ${currency} Card`,
            transactionPin
          });
          if (res.data?.success) {
            toast.success(res.data.message || 'Virtual card created!');
            setLabel('');
            await loadData();
          } else {
            toast.error(res.error || 'Could not create card');
          }
        } catch (err: any) {
          toast.error(err?.message || 'Could not create card');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: `Create ${currency} Virtual Card`,
        description: `Authorize ₦${cost.toLocaleString()} (includes initial funding and creation fee).`
      }
    );
  };

  const handleRevealToggle = (card: VirtualCard) => {
    if (revealed[card.id]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[card.id];
        return next;
      });
      return;
    }
    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await cardsApi.revealCard(card.id, transactionPin);
          if (res.data?.success && res.data.details) {
            setRevealed((prev) => ({ ...prev, [card.id]: res.data.details }));
          } else {
            toast.error(res.error || 'Unable to reveal card details');
          }
        } catch (err: any) {
          toast.error(err?.message || 'Unable to reveal card details');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: 'Reveal Card Details',
        description: `Enter your PIN to view card number and CVV for ••••${card.last4}.`
      }
    );
  };

  const handleMoneySubmit = () => {
    if (!moneyModal) return;
    const amt = Number(moneyAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid positive amount');
      return;
    }
    const target = moneyModal;
    setMoneyModal(null);

    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res =
            target.mode === 'fund'
              ? await cardsApi.fundCard(target.card.id, { amount: amt, transactionPin })
              : await cardsApi.withdrawCard(target.card.id, { amount: amt, transactionPin });
          if (res.data?.success) {
            toast.success(res.data.message || 'Done!');
            setMoneyAmount('');
            await loadData();
          } else {
            toast.error(res.error || 'Action failed');
          }
        } catch (err: any) {
          toast.error(err?.message || 'Action failed');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: target.mode === 'fund' ? 'Fund Virtual Card' : 'Withdraw to Wallet',
        description: `${target.mode === 'fund' ? 'Fund' : 'Withdraw'} ${target.card.currency} ${amt.toLocaleString()} on card ••••${target.card.last4}.`
      }
    );
  };

  const handleToggleFreeze = async (card: VirtualCard) => {
    try {
      setSubmitting(true);
      const res = card.status === 'frozen' ? await cardsApi.unfreezeCard(card.id) : await cardsApi.freezeCard(card.id);
      if (res.data?.success) {
        toast.success(res.data.message || 'Card status updated');
        await loadData();
      } else {
        toast.error(res.error || 'Could not update card status');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not update card status');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTerminate = (card: VirtualCard) => {
    void requestPin(
      async (transactionPin: string) => {
        try {
          setSubmitting(true);
          const res = await cardsApi.terminateCard(card.id, transactionPin);
          if (res.data?.success) {
            toast.success('Virtual card terminated');
            await loadData();
          } else {
            toast.error(res.error || 'Could not terminate card');
          }
        } catch (err: any) {
          toast.error(err?.message || 'Could not terminate card');
        } finally {
          setSubmitting(false);
        }
      },
      {
        title: 'Terminate Virtual Card',
        description: `Permanently cancel card ••••${card.last4}. Withdraw any balance first.`
      }
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3 text-[#666]">
        <RefreshCw className="w-7 h-7 animate-spin text-[#ea580c]" />
        <p className="text-sm font-medium">Loading your virtual cards...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1a1a1a]">Virtual Debit Cards</h1>
          <p className="text-xs sm:text-sm text-[#666]">
            Create USD or NGN virtual cards for global online payments, subscriptions, and ads.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadData()} className="rounded-xl">
            <RefreshCw className="w-4 h-4" />
          </Button>
          <Button
            onClick={() => setCreateOpen(true)}
            disabled={!config?.enabled || submitting}
            className="rounded-xl bg-gradient-primary text-white font-semibold"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            New Virtual Card
          </Button>
        </div>
      </div>

      {/* Summary Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-[#e2e2e2]/70">
          <p className="text-[11px] text-[#777] font-medium">Active Cards</p>
          <p className="text-lg sm:text-xl font-bold text-[#1a1a1a] mt-1">
            {cards.length} / {config?.maxCardsPerUser ?? 3}
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#e2e2e2]/70">
          <p className="text-[11px] text-[#777] font-medium">USD Rate</p>
          <p className="text-lg sm:text-xl font-bold text-[#1a1a1a] mt-1">
            ₦{Number(config?.usdToNgnRate ?? 1600).toLocaleString()} / $1
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#e2e2e2]/70 col-span-2 sm:col-span-1">
          <p className="text-[11px] text-[#777] font-medium">Naira Wallet Balance</p>
          <p className="text-lg sm:text-xl font-bold text-[#ea580c] mt-1">
            ₦{nairaBalance.toLocaleString('en-NG', { minimumFractionDigits: 2 })}
          </p>
        </div>
      </div>

      {/* Cards Grid */}
      {cards.length === 0 ? (
        <div className="bg-white rounded-3xl p-8 sm:p-12 border border-[#e2e2e2]/70 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-orange-50 text-[#ea580c] flex items-center justify-center mx-auto">
            <CreditCard className="w-7 h-7" />
          </div>
          <div className="max-w-sm mx-auto">
            <h3 className="text-base font-bold text-[#1a1a1a]">No Virtual Cards Yet</h3>
            <p className="text-xs text-[#666] mt-1">
              Create your first Kerma USD or NGN virtual card in seconds to pay on Netflix, Apple, Amazon, and global merchants.
            </p>
          </div>
          <Button
            onClick={() => setCreateOpen(true)}
            disabled={!config?.enabled}
            className="rounded-xl bg-gradient-primary text-white font-semibold"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Create Your First Card
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {cards.map((card) => {
            const det = revealed[card.id];
            const isFrozen = card.status === 'frozen';
            const sym = card.currency === 'USD' ? '$' : '₦';

            return (
              <div key={card.id} className="bg-white rounded-3xl p-4 sm:p-6 border border-[#e2e2e2]/70 shadow-sm space-y-4 min-w-0">
                {/* Visual Card Face */}
                <div
                  className={`rounded-2xl p-5 sm:p-6 text-white relative overflow-hidden shadow-md ${
                    isFrozen
                      ? 'bg-gradient-to-br from-slate-700 to-slate-900'
                      : card.currency === 'USD'
                        ? 'bg-gradient-to-br from-[#1a1a1a] via-[#2b1d14] to-[#ea580c]'
                        : 'bg-gradient-primary'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[11px] uppercase tracking-widest text-white/70 font-semibold">Kerma {card.currency}</p>
                      <p className="text-xs font-bold text-white truncate">{card.card_label}</p>
                    </div>
                    <Badge className={isFrozen ? 'bg-blue-500/30 text-blue-100 border-blue-300/30' : 'bg-white/20 text-white border-white/20'}>
                      {isFrozen ? 'Frozen' : card.card_brand}
                    </Badge>
                  </div>

                  <div className="mt-5">
                    <p className="text-[11px] text-white/60">Card Balance</p>
                    <p className="text-2xl sm:text-3xl font-black tracking-tight">
                      {sym}{Number(det?.balance ?? card.balance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between gap-2">
                    <p className="font-mono text-sm sm:text-base tracking-widest font-bold break-all">
                      {det?.cardPan ? det.cardPan.replace(/(.{4})/g, '$1 ').trim() : card.masked_pan}
                    </p>
                    {det?.cardPan && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(det.cardPan);
                          toast.success('Card number copied');
                        }}
                        className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 shrink-0"
                        title="Copy card number"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="mt-4 pt-3 border-t border-white/15 flex items-center justify-between text-xs">
                    <div>
                      <p className="text-[10px] text-white/60 uppercase">Cardholder</p>
                      <p className="font-semibold truncate max-w-[140px]">{det?.nameOnCard || card.billing_name}</p>
                    </div>
                    <div className="flex gap-4">
                      <div>
                        <p className="text-[10px] text-white/60 uppercase">Expires</p>
                        <p className="font-mono font-bold">{det?.expiration || card.expiration || '--/--'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-white/60 uppercase">CVV</p>
                        <p className="font-mono font-bold">{det?.cvv || '•••'}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Action Buttons Grid (fits cleanly on mobile) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={submitting || isFrozen}
                    onClick={() => {
                      setMoneyModal({ card, mode: 'fund' });
                      setMoneyAmount('');
                    }}
                    className="rounded-xl text-xs"
                  >
                    <ArrowDownLeft className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                    Fund
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    onClick={() => {
                      setMoneyModal({ card, mode: 'withdraw' });
                      setMoneyAmount('');
                    }}
                    className="rounded-xl text-xs"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 mr-1 text-[#ea580c]" />
                    Withdraw
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    onClick={() => handleRevealToggle(card)}
                    className="rounded-xl text-xs"
                  >
                    {det ? <EyeOff className="w-3.5 h-3.5 mr-1" /> : <Eye className="w-3.5 h-3.5 mr-1" />}
                    {det ? 'Hide' : 'Details'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    onClick={() => handleToggleFreeze(card)}
                    className="rounded-xl text-xs"
                  >
                    {isFrozen ? <Unlock className="w-3.5 h-3.5 mr-1 text-emerald-600" /> : <Lock className="w-3.5 h-3.5 mr-1 text-amber-600" />}
                    {isFrozen ? 'Unfreeze' : 'Freeze'}
                  </Button>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleTerminate(card)}
                    className="text-[11px] font-semibold text-red-500 hover:text-red-700 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" /> Terminate Card
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Card Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create Virtual Debit Card</DialogTitle>
            <DialogDescription>
              Choose currency and initial funding. Creation fee: ₦{Number(config?.creationFeeNgn ?? 2500).toLocaleString()}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-2">
              {(['USD', 'NGN'] as const).map((curr) => (
                <button
                  key={curr}
                  type="button"
                  onClick={() => {
                    setCurrency(curr);
                    setInitAmount(curr === 'USD' ? '10' : '5000');
                  }}
                  className={`py-2.5 rounded-xl border text-xs font-bold transition-all ${
                    currency === curr ? 'bg-[#ea580c] text-white border-[#ea580c]' : 'bg-white text-[#555] border-[#e2e2e2]'
                  }`}
                >
                  {curr === 'USD' ? 'USD Virtual Card ($)' : 'NGN Virtual Card (₦)'}
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Card Label (optional)</Label>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g., Subscriptions, Shopping" className="rounded-xl" />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Initial Funding ({currency})</Label>
              <Input type="number" min="1" step="any" value={initAmount} onChange={(e) => setInitAmount(e.target.value)} className="rounded-xl" />
            </div>

            <div className="bg-[#f9f9f9] border border-[#e2e2e2] rounded-xl p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-[#666]">Creation Fee</span>
                <span className="font-semibold">₦{Number(config?.creationFeeNgn ?? 2500).toLocaleString()}</span>
              </div>
              <div className="flex justify-between font-bold text-[#1a1a1a] pt-1 border-t border-[#e2e2e2]">
                <span>Total Naira Debit</span>
                <span className="text-[#ea580c]">₦{estimateNgnCost(Number(initAmount), currency, true).toLocaleString()}</span>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} className="rounded-xl">Cancel</Button>
            <Button onClick={handleCreateCard} className="rounded-xl bg-gradient-primary text-white">Continue to PIN</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Fund / Withdraw Dialog */}
      <Dialog open={Boolean(moneyModal)} onOpenChange={(open) => !open && setMoneyModal(null)}>
        <DialogContent className="rounded-2xl sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{moneyModal?.mode === 'fund' ? 'Fund Virtual Card' : 'Withdraw to Naira Wallet'}</DialogTitle>
            <DialogDescription>
              Card ••••{moneyModal?.card.last4} ({moneyModal?.card.currency})
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <Label className="text-xs">Amount ({moneyModal?.card.currency})</Label>
            <Input
              type="number"
              min="1"
              step="any"
              value={moneyAmount}
              onChange={(e) => setMoneyAmount(e.target.value)}
              placeholder="0.00"
              className="rounded-xl"
            />
            {moneyModal?.mode === 'fund' && Number(moneyAmount) > 0 && (
              <p className="text-xs text-[#666]">
                Total NGN debit: <strong className="text-[#ea580c]">₦{estimateNgnCost(Number(moneyAmount), moneyModal.card.currency, false).toLocaleString()}</strong>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMoneyModal(null)} className="rounded-xl">Cancel</Button>
            <Button onClick={handleMoneySubmit} className="rounded-xl bg-gradient-primary text-white">Continue to PIN</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TransactionPinModal
        isOpen={pinModalOpen}
        onClose={closePinModal}
        title={pinModalTitle}
        description={pinModalDescription}
        onSuccess={handlePinSuccess}
      />
    </div>
  );
};
