import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { driverApi } from '@/services/api';
import { RiderOnboardingView } from '@/components/driver/RiderOnboardingView';
import {
  ArrowLeft,
  Camera,
  CheckCircle,
  ExternalLink,
  Fuel,
  Loader2,
  LogOut,
  MapPin,
  MessageCircle,
  Navigation,
  Package,
  Phone,
  RefreshCw,
  RotateCcw,
  Truck,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';

interface DriverTask {
  id: string;
  orderNumber: string;
  module: 'logistics' | 'fuel';
  title: string;
  status: string;
  customerName: string;
  customerPhone: string;
  pickupAddress: string;
  deliveryAddress: string;
  what3words?: string;
  amount: number;
  notes?: string;
  createdAt: string;
  proofOfDelivery?: any;
}

type DutyStatus = 'online' | 'busy' | 'offline';

function compressImageToDataUrl(file: File, maxWidth = 1200, quality = 0.78): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image compression unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function normalizePhoneForWhatsApp(phone?: string): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, '');
  if (!digits) return null;
  if (digits.startsWith('0') && digits.length === 11) return `234${digits.slice(1)}`;
  return digits;
}

export const DriverPortal: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [tasks, setTasks] = useState<DriverTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'active' | 'completed'>('active');
  const [moduleFilter, setModuleFilter] = useState<'all' | 'logistics' | 'fuel'>('all');
  const [search, setSearch] = useState('');
  const [actionLoading, setActionLoading] = useState(false);

  // Duty status, onboarding & stats
  const [dutyStatus, setDutyStatus] = useState<DutyStatus>('online');
  const [dutySaving, setDutySaving] = useState(false);
  const [driverProfile, setDriverProfile] = useState<Record<string, any> | null>(null);
  const [completedToday, setCompletedToday] = useState<number>(0);
  const knownActiveIdsRef = useRef<Set<string> | null>(null);

  // Full-page sub-views (NO nested dialogs/modals)
  const [podTask, setPodTask] = useState<DriverTask | null>(null);
  const [podUrl, setPodUrl] = useState('');
  const [podNote, setPodNote] = useState('');
  const [compressingPhoto, setCompressingPhoto] = useState(false);
  const podFileRef = useRef<HTMLInputElement | null>(null);

  const [declineTask, setDeclineTask] = useState<DriverTask | null>(null);
  const [declineReason, setDeclineReason] = useState('');

  const loadTasks = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await driverApi.getTasks();
      if (res.data?.success) {
        const nextTasks: DriverTask[] = res.data.tasks || [];
        setTasks(nextTasks);
        if (res.data.profile) {
          setDriverProfile(res.data.profile);
          if (res.data.profile.availabilityStatus) {
            setDutyStatus(res.data.profile.availabilityStatus);
          }
        }
        if (typeof res.data.stats?.completedToday === 'number') {
          setCompletedToday(res.data.stats.completedToday);
        }

        const nextActiveIds = new Set(
          nextTasks
            .filter((t) => !['delivered', 'completed', 'cancelled', 'failed'].includes(t.status))
            .map((t) => t.id)
        );
        if (knownActiveIdsRef.current) {
          let newlyAdded = 0;
          nextActiveIds.forEach((id) => {
            if (!knownActiveIdsRef.current?.has(id)) newlyAdded += 1;
          });
          if (newlyAdded > 0) {
            toast.info(`New delivery assigned (${newlyAdded} new run${newlyAdded > 1 ? 's' : ''})!`);
          }
        }
        knownActiveIdsRef.current = nextActiveIds;
      } else if (!silent) {
        toast.error(res.error || 'Failed to load driver tasks');
      }
    } catch (err) {
      if (!silent) {
        toast.error(err instanceof Error ? err.message : 'Error fetching tasks');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks(false);
    const interval = setInterval(() => {
      void loadTasks(true);
    }, 20000);
    return () => clearInterval(interval);
  }, [loadTasks]);

  const handleDutyChange = async (next: DutyStatus) => {
    try {
      setDutySaving(true);
      const res = await driverApi.updateProfile({ availabilityStatus: next });
      if (res.data?.success) {
        setDutyStatus(next);
        toast.success(`You are now ${next.toUpperCase()}`);
      } else {
        toast.error(res.error || 'Could not update duty status');
      }
    } catch {
      toast.error('Could not update duty status');
    } finally {
      setDutySaving(false);
    }
  };

  const handlePodPhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setCompressingPhoto(true);
      const dataUrl = await compressImageToDataUrl(file);
      setPodUrl(dataUrl);
      toast.success('Delivery photo attached');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not process photo');
    } finally {
      setCompressingPhoto(false);
    }
  };

  const handleUpdateStatus = async (task: DriverTask, nextStatus: string, podData?: { proofUrl?: string; note?: string }) => {
    try {
      setActionLoading(true);
      const res = await driverApi.updateTask(task.id, {
        status: nextStatus,
        module: task.module,
        proofUrl: podData?.proofUrl || undefined,
        note: podData?.note || undefined
      });

      if (res.data?.success) {
        toast.success(`Order ${task.orderNumber}: ${nextStatus.replace('_', ' ').toUpperCase()}`);
        setPodTask(null);
        setPodUrl('');
        setPodNote('');
        await loadTasks(false);
      } else {
        toast.error(res.error || 'Failed to update task status');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeclineSubmit = async () => {
    if (!declineTask) return;
    try {
      setActionLoading(true);
      const res = await driverApi.declineTask(declineTask.id, {
        module: declineTask.module,
        reason: declineReason.trim() || 'Rider unable to fulfill order'
      });
      if (res.data?.success) {
        toast.success('Order returned to admin dispatch queue');
        setDeclineTask(null);
        setDeclineReason('');
        await loadTasks(false);
      } else {
        toast.error(res.error || 'Could not release order');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not release order');
    } finally {
      setActionLoading(false);
    }
  };

  // Full-page Onboarding Flow for newly admin-created riders
  if (!loading && driverProfile && driverProfile.onboardingCompleted === false && user?.role === 'driver') {
    const riderName = user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : (user?.email || 'Rider');
    return (
      <RiderOnboardingView
        riderName={riderName}
        riderEmail={user?.email || ''}
        initialPhone={user?.phone || ''}
        initialProfile={driverProfile}
        onCompleted={() => loadTasks(false)}
        onLogout={() => {
          logout();
          navigate('/driver/login');
        }}
      />
    );
  }

  // Full-page Proof of Delivery View (no nested modal)
  if (podTask) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 py-3 shadow-sm">
          <div className="max-w-2xl mx-auto flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setPodTask(null)} className="gap-1.5 text-slate-700">
              <ArrowLeft className="w-4 h-4" />
              Back to Runs
            </Button>
            <div className="min-w-0">
              <h1 className="text-sm font-bold truncate">Proof of Delivery</h1>
              <p className="text-[11px] text-slate-500 font-mono truncate">Order #{podTask.orderNumber}</p>
            </div>
          </div>
        </header>

        <main className="max-w-2xl mx-auto px-4 pt-5">
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="p-5 sm:p-6 space-y-5">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs space-y-1">
                <p className="font-bold text-slate-900">{podTask.customerName}</p>
                <p className="text-slate-600">{podTask.deliveryAddress}</p>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-semibold">Delivery Photo</Label>
                <input
                  ref={podFileRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handlePodPhotoSelected(e)}
                  className="hidden"
                />
                {podUrl && podUrl.startsWith('data:image/') ? (
                  <div className="relative rounded-xl overflow-hidden border border-slate-200">
                    <img src={podUrl} alt="POD preview" className="w-full max-h-64 object-cover" />
                    <button
                      type="button"
                      onClick={() => setPodUrl('')}
                      className="absolute top-2 right-2 p-1.5 rounded-full bg-black/70 text-white hover:bg-black"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={compressingPhoto}
                    onClick={() => podFileRef.current?.click()}
                    className="w-full h-24 rounded-xl border-dashed border-2 border-slate-300 text-xs font-semibold flex flex-col gap-1.5 hover:border-[#ea580c] hover:text-[#ea580c]"
                  >
                    {compressingPhoto ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5" />}
                    <span>{compressingPhoto ? 'Processing photo...' : 'Take Delivery Photo / Upload Image'}</span>
                  </Button>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Recipient Name / Delivery Note</Label>
                <Input
                  value={podNote}
                  onChange={(e) => setPodNote(e.target.value)}
                  placeholder="e.g. Handed to Chinedu at main gate"
                  className="h-11 rounded-xl text-xs"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <Button variant="outline" onClick={() => setPodTask(null)} className="sm:flex-1 h-11 rounded-xl">
                  Cancel
                </Button>
                <Button
                  disabled={actionLoading || compressingPhoto}
                  onClick={() => void handleUpdateStatus(podTask, 'delivered', { proofUrl: podUrl, note: podNote })}
                  className="sm:flex-1 h-11 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold"
                >
                  {actionLoading ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <CheckCircle className="h-4 w-4 mr-1.5" />}
                  Confirm Delivery &amp; Close
                </Button>
              </div>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  // Full-page Release / Return to Queue View (no nested modal)
  if (declineTask) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 py-3 shadow-sm">
          <div className="max-w-2xl mx-auto flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setDeclineTask(null)} className="gap-1.5 text-slate-700">
              <ArrowLeft className="w-4 h-4" />
              Back to Runs
            </Button>
            <div className="min-w-0">
              <h1 className="text-sm font-bold truncate">Release Order to Dispatch Queue</h1>
              <p className="text-[11px] text-slate-500 font-mono truncate">Order #{declineTask.orderNumber}</p>
            </div>
          </div>
        </header>

        <main className="max-w-2xl mx-auto px-4 pt-5">
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="p-5 sm:p-6 space-y-4">
              <p className="text-xs text-slate-600">
                Order <strong>#{declineTask.orderNumber}</strong> will be returned to Admin so another rider can be assigned immediately.
              </p>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Reason for Releasing</Label>
                <Textarea
                  value={declineReason}
                  onChange={(e) => setDeclineReason(e.target.value)}
                  placeholder="e.g. Vehicle issue, outside coverage zone, unable to reach pickup..."
                  className="rounded-xl text-xs"
                  rows={4}
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <Button variant="outline" onClick={() => setDeclineTask(null)} className="sm:flex-1 h-11 rounded-xl">
                  Keep Order
                </Button>
                <Button
                  variant="destructive"
                  disabled={actionLoading}
                  onClick={() => void handleDeclineSubmit()}
                  className="sm:flex-1 h-11 rounded-xl font-bold"
                >
                  {actionLoading ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <RotateCcw className="h-4 w-4 mr-1.5" />}
                  Release Order
                </Button>
              </div>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  const vehicleSummary = [driverProfile?.vehicleType, driverProfile?.vehiclePlate].filter(Boolean).join(' · ');
  const activeTasks = tasks.filter((t) => !['delivered', 'completed', 'cancelled', 'failed'].includes(t.status));
  const completedTasks = tasks.filter((t) => ['delivered', 'completed', 'cancelled', 'failed'].includes(t.status));

  const displayedTasks = (activeTab === 'active' ? activeTasks : completedTasks).filter((t) => {
    if (moduleFilter !== 'all' && t.module !== moduleFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      t.orderNumber.toLowerCase().includes(q) ||
      t.customerName.toLowerCase().includes(q) ||
      t.deliveryAddress.toLowerCase().includes(q)
    );
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'delivered':
      case 'completed':
        return <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300">Delivered</Badge>;
      case 'in_transit':
      case 'dispatched':
        return <Badge className="bg-blue-100 text-blue-800 border-blue-300 capitalize">{status.replace('_', ' ')}</Badge>;
      case 'picked_up':
        return <Badge className="bg-amber-100 text-amber-800 border-amber-300">Picked Up</Badge>;
      case 'accepted':
        return <Badge className="bg-purple-100 text-purple-800 border-purple-300">Assigned</Badge>;
      default:
        return <Badge className="bg-slate-100 text-slate-800 border-slate-300 capitalize">{status.replace('_', ' ')}</Badge>;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      {/* Rider Header */}
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200 px-3 sm:px-4 py-3 shadow-sm">
        <div className="max-w-3xl mx-auto space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[#ea580c] flex items-center justify-center text-white shadow-md shadow-orange-500/20 shrink-0">
                <Truck className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm sm:text-base font-bold leading-tight truncate">Kerma Rider Dispatch</h1>
                <p className="text-[11px] text-slate-500 truncate">
                  {user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : user?.email}
                  {vehicleSummary ? ` · ${vehicleSummary}` : ''}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button variant="ghost" size="icon" onClick={() => void loadTasks(false)} disabled={loading} className="text-slate-600">
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => { logout(); navigate('/driver/login'); }} className="text-red-600">
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Duty Status Toggle Bar */}
          <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-100 p-1">
            {(['online', 'busy', 'offline'] as DutyStatus[]).map((st) => {
              const active = dutyStatus === st;
              const activeCls =
                st === 'online'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : st === 'busy'
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'bg-slate-800 text-white shadow-sm';
              return (
                <button
                  key={st}
                  type="button"
                  disabled={dutySaving}
                  onClick={() => void handleDutyChange(st)}
                  className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold capitalize transition-all flex items-center justify-center gap-1.5 ${
                    active ? activeCls : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      active
                        ? 'bg-white'
                        : st === 'online'
                          ? 'bg-emerald-500'
                          : st === 'busy'
                            ? 'bg-amber-500'
                            : 'bg-slate-400'
                    }`}
                  />
                  {st}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="max-w-3xl mx-auto px-3 sm:px-4 pt-4 space-y-4">
        {/* KPI Strip */}
        <div className="grid grid-cols-3 gap-2.5">
          <div
            onClick={() => setActiveTab('active')}
            className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${
              activeTab === 'active'
                ? 'bg-[#ea580c] text-white border-orange-600 shadow-md shadow-orange-500/20'
                : 'bg-white text-slate-800 border-slate-200 hover:border-slate-300'
            }`}
          >
            <p className={`text-[11px] font-semibold ${activeTab === 'active' ? 'text-orange-100' : 'text-slate-500'}`}>
              Active Runs
            </p>
            <h3 className="text-2xl font-black">{activeTasks.length}</h3>
          </div>
          <div
            onClick={() => setActiveTab('completed')}
            className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${
              activeTab === 'completed'
                ? 'bg-slate-900 text-white border-slate-950 shadow-md'
                : 'bg-white text-slate-800 border-slate-200 hover:border-slate-300'
            }`}
          >
            <p className={`text-[11px] font-semibold ${activeTab === 'completed' ? 'text-slate-300' : 'text-slate-500'}`}>
              Done Today
            </p>
            <h3 className="text-2xl font-black">{completedToday}</h3>
          </div>
          <div
            onClick={() => setActiveTab('completed')}
            className="cursor-pointer p-3.5 rounded-2xl border bg-white text-slate-800 border-slate-200 hover:border-slate-300"
          >
            <p className="text-[11px] font-semibold text-slate-500">Total Done</p>
            <h3 className="text-2xl font-black">{completedTasks.length}</h3>
          </div>
        </div>

        {/* Module Filter Pills + Search */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-2">
            {(
              [
                { id: 'all', label: 'All Orders' },
                { id: 'logistics', label: 'Parcels' },
                { id: 'fuel', label: 'Fuel & Gas' }
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setModuleFilter(pill.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                  moduleFilter === pill.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order #, customer, address..."
            className="rounded-xl pl-4 bg-white border-slate-200 shadow-sm h-11"
          />
        </div>

        {/* Task Cards List */}
        {loading ? (
          <div className="py-16 text-center space-y-3">
            <Loader2 className="h-8 w-8 animate-spin mx-auto text-[#ea580c]" />
            <p className="text-xs text-slate-500">Loading your assigned runs...</p>
          </div>
        ) : displayedTasks.length === 0 ? (
          <Card className="rounded-2xl border-dashed border-2 border-slate-200 text-center p-8 bg-white/60">
            <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
              <Package className="h-6 w-6" />
            </div>
            <h4 className="font-bold text-slate-800 text-sm">No {activeTab} delivery runs found</h4>
            <p className="text-xs text-slate-500 mt-1">
              {activeTab === 'active'
                ? 'Stay Online to receive new dispatch assignments from Kerma Operations.'
                : 'No completed deliveries recorded yet.'}
            </p>
          </Card>
        ) : (
          <div className="space-y-4">
            {displayedTasks.map((task) => {
              const waPhone = normalizePhoneForWhatsApp(task.customerPhone);
              const canDecline = ['pending', 'accepted', 'order_created', 'created'].includes(task.status);
              return (
                <Card key={task.id} className="rounded-2xl shadow-sm border border-slate-200 overflow-hidden bg-white">
                  <CardHeader className="p-4 bg-slate-50/70 border-b border-slate-100 flex flex-row items-center justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        {task.module === 'fuel' ? (
                          <Fuel className="h-4 w-4 text-[#ea580c] shrink-0" />
                        ) : (
                          <Package className="h-4 w-4 text-blue-600 shrink-0" />
                        )}
                        <span className="font-mono text-xs font-bold text-slate-900 truncate">{task.orderNumber}</span>
                      </div>
                      <CardDescription className="text-xs text-slate-600 font-medium truncate">{task.title}</CardDescription>
                    </div>
                    <div className="shrink-0">{getStatusBadge(task.status)}</div>
                  </CardHeader>

                  <CardContent className="p-4 space-y-3 text-xs">
                    {/* Customer Contact */}
                    <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-100">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 truncate">{task.customerName}</p>
                        <p className="text-slate-500 text-[11px] truncate">{task.customerPhone || 'No direct phone'}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {task.customerPhone && (
                          <Button asChild size="sm" variant="outline" className="h-8 px-2.5 rounded-lg text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100">
                            <a href={`tel:${task.customerPhone}`}>
                              <Phone className="h-3.5 w-3.5 mr-1" />
                              Call
                            </a>
                          </Button>
                        )}
                        {waPhone && (
                          <Button asChild size="sm" variant="outline" className="h-8 px-2.5 rounded-lg text-green-700 border-green-200 bg-green-50 hover:bg-green-100">
                            <a href={`https://wa.me/${waPhone}`} target="_blank" rel="noreferrer">
                              <MessageCircle className="h-3.5 w-3.5" />
                            </a>
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Route & Address */}
                    <div className="space-y-2">
                      <div className="flex items-start gap-2">
                        <div className="w-2 h-2 rounded-full bg-slate-400 mt-1.5 shrink-0" />
                        <div className="min-w-0">
                          <span className="text-slate-400 font-medium">Pickup: </span>
                          <span className="text-slate-700 break-words">{task.pickupAddress}</span>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <MapPin className="h-4 w-4 text-[#ea580c] shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <span className="text-slate-900 font-semibold">Deliver to: </span>
                          <span className="text-slate-800 font-medium break-words">{task.deliveryAddress}</span>
                          {task.what3words && (
                            <div className="mt-1 flex items-center gap-1 text-[11px] text-red-600 font-mono">
                              <span>///{task.what3words.replace('///', '')}</span>
                              <a
                                href={`https://what3words.com/${task.what3words.replace('///', '')}`}
                                target="_blank"
                                rel="noreferrer"
                                className="underline hover:text-red-700 inline-flex items-center"
                              >
                                <ExternalLink className="h-2.5 w-2.5 ml-0.5" />
                              </a>
                            </div>
                          )}
                        </div>
                      </div>
                      {task.notes && (
                        <div className="rounded-lg bg-amber-50 border border-amber-100 px-2.5 py-2 text-[11px] text-amber-900">
                          <span className="font-bold">Note:</span> {task.notes}
                        </div>
                      )}
                    </div>

                    {/* Navigation Shortcut */}
                    <div className="pt-1">
                      <Button
                        asChild
                        variant="outline"
                        size="sm"
                        className="w-full rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center gap-2 text-xs"
                      >
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                            task.what3words ? `///${task.what3words}` : task.deliveryAddress
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Navigation className="h-3.5 w-3.5 text-blue-600" />
                          Open in Google Maps
                        </a>
                      </Button>
                    </div>

                    {/* Action Workflow Buttons */}
                    {activeTab === 'active' && (
                      <div className="pt-2 border-t border-slate-100 flex flex-col gap-2 sm:flex-row">
                        {['pending', 'created', 'order_created', 'assigned', 'processing'].includes(task.status) && (
                          <Button
                            disabled={actionLoading}
                            onClick={() => void handleUpdateStatus(task, 'accepted')}
                            className="w-full bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-semibold"
                          >
                            Accept Run
                          </Button>
                        )}

                        {task.status === 'accepted' && (
                          <Button
                            disabled={actionLoading}
                            onClick={() => void handleUpdateStatus(task, task.module === 'fuel' ? 'dispatched' : 'picked_up')}
                            className="w-full bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-semibold"
                          >
                            {task.module === 'fuel' ? 'Confirm Dispatched' : 'Confirm Pick Up'}
                          </Button>
                        )}

                        {task.status === 'picked_up' && (
                          <Button
                            disabled={actionLoading}
                            onClick={() => void handleUpdateStatus(task, 'in_transit')}
                            className="w-full bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold"
                          >
                            Depart (In Transit)
                          </Button>
                        )}

                        {['in_transit', 'dispatched'].includes(task.status) && (
                          <Button
                            disabled={actionLoading}
                            onClick={() => {
                              setPodTask(task);
                              setPodUrl('');
                              setPodNote('');
                            }}
                            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold"
                          >
                            <CheckCircle className="h-4 w-4 mr-1.5" />
                            Mark Delivered (Attach Proof)
                          </Button>
                        )}

                        {canDecline && (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={actionLoading}
                            onClick={() => {
                              setDeclineTask(task);
                              setDeclineReason('');
                            }}
                            className="sm:w-auto rounded-xl text-xs font-semibold text-red-600 border-red-200 hover:bg-red-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5 mr-1" />
                            Release
                          </Button>
                        )}
                      </div>
                    )}

                    {/* POD Preview if completed */}
                    {task.proofOfDelivery && (
                      <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-100 text-emerald-800 text-[11px] space-y-1.5">
                        <p className="font-semibold flex items-center gap-1">
                          <CheckCircle className="h-3 w-3" /> Proof of Delivery Recorded
                        </p>
                        {task.proofOfDelivery.note && <p>Note: {task.proofOfDelivery.note}</p>}
                        {task.proofOfDelivery.url && (
                          task.proofOfDelivery.url.startsWith('data:image/') ? (
                            <img
                              src={task.proofOfDelivery.url}
                              alt="Proof of delivery"
                              className="w-28 h-20 object-cover rounded-lg border border-emerald-200"
                            />
                          ) : (
                            <a
                              href={task.proofOfDelivery.url}
                              target="_blank"
                              rel="noreferrer"
                              className="underline text-emerald-900"
                            >
                              View Delivery Photo / Receipt
                            </a>
                          )
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};

export default DriverPortal;
