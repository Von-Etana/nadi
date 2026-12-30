import { useState } from 'react';
import {
  Bike,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Truck,
  UserCheck
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { adminApi } from '@/services/api';

export interface AdminDriver {
  id: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone?: string;
  is_active: boolean;
  availabilityStatus: 'online' | 'busy' | 'offline';
  vehicleType?: string;
  vehiclePlate?: string;
  zone?: string;
  lastActiveAt?: string;
  activeRuns: number;
  completedRuns: number;
  created_at?: string;
}

interface AdminRidersPanelProps {
  drivers: AdminDriver[];
  onRefresh: () => Promise<void> | void;
}

const initialCreateForm = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  password: '',
  vehicleType: 'Bike',
  vehiclePlate: '',
  zone: ''
};

export const AdminRidersPanel = ({ drivers, onRefresh }: AdminRidersPanelProps) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'busy' | 'offline'>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState(initialCreateForm);
  const [saving, setSaving] = useState(false);

  const [editDriver, setEditDriver] = useState<AdminDriver | null>(null);
  const [editForm, setEditForm] = useState({
    vehicleType: 'Bike',
    vehiclePlate: '',
    zone: '',
    phone: '',
    availabilityStatus: 'online' as 'online' | 'busy' | 'offline',
    isActive: true
  });

  const onlineCount = drivers.filter((d) => d.is_active && d.availabilityStatus === 'online').length;
  const totalActiveRuns = drivers.reduce((sum, d) => sum + (d.activeRuns || 0), 0);
  const totalCompleted = drivers.reduce((sum, d) => sum + (d.completedRuns || 0), 0);

  const filtered = drivers.filter((d) => {
    if (statusFilter !== 'all' && d.availabilityStatus !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const fullName = `${d.first_name || ''} ${d.last_name || ''}`.toLowerCase();
    return (
      fullName.includes(q) ||
      (d.email || '').toLowerCase().includes(q) ||
      (d.phone || '').toLowerCase().includes(q) ||
      (d.vehiclePlate || '').toLowerCase().includes(q) ||
      (d.zone || '').toLowerCase().includes(q)
    );
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const res = await adminApi.createDriver(createForm);
      if (res.data?.success) {
        toast.success(res.data.message || 'Rider onboarded successfully');
        setCreateOpen(false);
        setCreateForm(initialCreateForm);
        await onRefresh();
      } else {
        toast.error(res.error || res.data?.message || 'Failed to create rider');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create rider');
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (driver: AdminDriver) => {
    setEditDriver(driver);
    setEditForm({
      vehicleType: driver.vehicleType || 'Bike',
      vehiclePlate: driver.vehiclePlate || '',
      zone: driver.zone || '',
      phone: driver.phone || '',
      availabilityStatus: driver.availabilityStatus || 'offline',
      isActive: driver.is_active !== false
    });
  };

  const handleSaveEdit = async () => {
    if (!editDriver) return;
    try {
      setSaving(true);
      const res = await adminApi.updateDriver(editDriver.id, editForm);
      if (res.data?.success) {
        toast.success('Rider profile updated');
        setEditDriver(null);
        await onRefresh();
      } else {
        toast.error(res.error || 'Could not update rider');
      }
    } catch {
      toast.error('Could not update rider');
    } finally {
      setSaving(false);
    }
  };

  const copyPortalLink = () => {
    const url = `${window.location.origin}/driver/login`;
    void navigator.clipboard.writeText(url);
    toast.success(`Copied Rider Portal link: ${url}`);
  };

  const dutyBadge = (status: string, isActive: boolean) => {
    if (!isActive) return <Badge className="bg-red-50 text-red-700 border-red-200">Suspended</Badge>;
    if (status === 'online') return <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">Online</Badge>;
    if (status === 'busy') return <Badge className="bg-amber-50 text-amber-700 border-amber-200">Busy</Badge>;
    return <Badge className="bg-slate-100 text-slate-600 border-slate-200">Offline</Badge>;
  };

  return (
    <div className="space-y-4 min-w-0">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Card className="min-w-0">
          <CardContent className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Total Riders</p>
            <p className="mt-1 text-2xl font-black text-slate-900">{drivers.length}</p>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardContent className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">Online Now</p>
            <p className="mt-1 text-2xl font-black text-emerald-700">{onlineCount}</p>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardContent className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-600">Active Runs</p>
            <p className="mt-1 text-2xl font-black text-amber-700">{totalActiveRuns}</p>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardContent className="p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Completed</p>
            <p className="mt-1 text-2xl font-black text-slate-900">{totalCompleted}</p>
          </CardContent>
        </Card>
      </div>

      {/* Main Fleet Card */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Bike className="w-5 h-5 text-[#ea580c]" />
              Riders &amp; Delivery Fleet
            </CardTitle>
            <p className="text-xs text-slate-500 mt-1">
              Onboard riders, monitor live duty status, and assign them to parcel or fuel deliveries.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={copyPortalLink} className="gap-1.5 text-xs">
              <Copy className="w-3.5 h-3.5" />
              Copy Rider Login URL
            </Button>
            <Button asChild type="button" variant="outline" size="sm" className="gap-1.5 text-xs">
              <a href="/driver" target="_blank" rel="noreferrer">
                <ExternalLink className="w-3.5 h-3.5" />
                Open Portal
              </a>
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void onRefresh()} className="gap-1.5 text-xs">
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setCreateOpen(true)}
              className="bg-[#ea580c] hover:bg-[#c2410c] text-white gap-1.5 text-xs font-bold"
            >
              <Plus className="w-4 h-4" />
              Onboard Rider
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Filters */}
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rider name, email, phone, plate, or zone..."
              className="flex-1"
            />
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
              <SelectTrigger className="w-full sm:w-44">
                <SelectValue placeholder="Duty status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="online">Online Only</SelectItem>
                <SelectItem value="busy">Busy</SelectItem>
                <SelectItem value="offline">Offline</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center space-y-2">
              <Truck className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-700">No riders found</p>
              <p className="text-xs text-slate-500">
                Click <strong>Onboard Rider</strong> to create your first delivery rider account, or promote an existing user to the <code>driver</code> role.
              </p>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {filtered.map((driver) => {
                const fullName = `${driver.first_name || ''} ${driver.last_name || ''}`.trim() || driver.email;
                return (
                  <div
                    key={driver.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-bold text-slate-900 text-sm truncate">{fullName}</h4>
                          {dutyBadge(driver.availabilityStatus, driver.is_active)}
                        </div>
                        <p className="text-xs text-slate-500 truncate mt-0.5">{driver.email}</p>
                        {driver.phone && (
                          <p className="text-xs text-slate-600 inline-flex items-center gap-1 mt-1">
                            <Phone className="w-3 h-3 text-slate-400" />
                            {driver.phone}
                          </p>
                        )}
                      </div>
                      <Button size="sm" variant="outline" onClick={() => openEdit(driver)} className="shrink-0 gap-1 text-xs">
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </Button>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 border border-slate-100 p-2.5 text-xs">
                      <div>
                        <p className="text-[10px] text-slate-500 uppercase font-semibold">Vehicle</p>
                        <p className="font-bold text-slate-800 truncate">
                          {driver.vehicleType || 'Bike'}
                          {driver.vehiclePlate ? ` · ${driver.vehiclePlate}` : ''}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-500 uppercase font-semibold">Active</p>
                        <p className="font-black text-[#ea580c]">{driver.activeRuns}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-500 uppercase font-semibold">Delivered</p>
                        <p className="font-black text-emerald-700 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          {driver.completedRuns}
                        </p>
                      </div>
                    </div>

                    {driver.zone && (
                      <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-400" />
                        Zone: <strong className="text-slate-700">{driver.zone}</strong>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Onboard Rider Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-[#ea580c]" />
              Onboard New Rider / Driver
            </DialogTitle>
            <DialogDescription>
              Create a rider account so they can log in at <code>/driver/login</code> and accept assigned deliveries.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-3 py-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">First Name</Label>
                <Input
                  required
                  value={createForm.firstName}
                  onChange={(e) => setCreateForm((p) => ({ ...p, firstName: e.target.value }))}
                  placeholder="Tunde"
                />
              </div>
              <div>
                <Label className="text-xs">Last Name</Label>
                <Input
                  required
                  value={createForm.lastName}
                  onChange={(e) => setCreateForm((p) => ({ ...p, lastName: e.target.value }))}
                  placeholder="Adeyemi"
                />
              </div>
              <div>
                <Label className="text-xs">Email</Label>
                <Input
                  type="email"
                  required
                  value={createForm.email}
                  onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                  placeholder="rider@kerma.cash"
                />
              </div>
              <div>
                <Label className="text-xs">Phone Number</Label>
                <Input
                  required
                  value={createForm.phone}
                  onChange={(e) => setCreateForm((p) => ({ ...p, phone: e.target.value }))}
                  placeholder="08012345678"
                />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs">Temporary Password (min 8 chars)</Label>
                <Input
                  type="text"
                  required
                  minLength={8}
                  value={createForm.password}
                  onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                  placeholder="Set initial login password for rider"
                />
              </div>
              <div>
                <Label className="text-xs">Vehicle Type</Label>
                <Select
                  value={createForm.vehicleType}
                  onValueChange={(v) => setCreateForm((p) => ({ ...p, vehicleType: v }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Bike">Motorbike / Dispatch Bike</SelectItem>
                    <SelectItem value="Car">Car</SelectItem>
                    <SelectItem value="Van">Delivery Van</SelectItem>
                    <SelectItem value="Truck">Fuel / Gas Truck</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Plate Number</Label>
                <Input
                  value={createForm.vehiclePlate}
                  onChange={(e) => setCreateForm((p) => ({ ...p, vehiclePlate: e.target.value.toUpperCase() }))}
                  placeholder="LAG-123-XY"
                />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs">Operating Zone / Hub</Label>
                <Input
                  value={createForm.zone}
                  onChange={(e) => setCreateForm((p) => ({ ...p, zone: e.target.value }))}
                  placeholder="e.g. Lekki / Victoria Island / Ikeja"
                />
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving} className="bg-[#ea580c] hover:bg-[#c2410c] text-white">
                {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
                Create Rider Account
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Rider Dialog */}
      <Dialog open={!!editDriver} onOpenChange={(open) => !open && setEditDriver(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Edit Rider Profile</DialogTitle>
            <DialogDescription>
              {editDriver?.first_name} {editDriver?.last_name} ({editDriver?.email})
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div>
              <Label className="text-xs">Duty Status</Label>
              <Select
                value={editForm.availabilityStatus}
                onValueChange={(v) => setEditForm((p) => ({ ...p, availabilityStatus: v as typeof p.availabilityStatus }))}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="online">Online</SelectItem>
                  <SelectItem value="busy">Busy</SelectItem>
                  <SelectItem value="offline">Offline</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Vehicle Type</Label>
              <Select
                value={editForm.vehicleType}
                onValueChange={(v) => setEditForm((p) => ({ ...p, vehicleType: v }))}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Bike">Motorbike / Dispatch Bike</SelectItem>
                  <SelectItem value="Car">Car</SelectItem>
                  <SelectItem value="Van">Delivery Van</SelectItem>
                  <SelectItem value="Truck">Fuel / Gas Truck</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Plate Number</Label>
              <Input
                value={editForm.vehiclePlate}
                onChange={(e) => setEditForm((p) => ({ ...p, vehiclePlate: e.target.value.toUpperCase() }))}
              />
            </div>
            <div>
              <Label className="text-xs">Phone</Label>
              <Input
                value={editForm.phone}
                onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))}
              />
            </div>
            <div>
              <Label className="text-xs">Operating Zone</Label>
              <Input
                value={editForm.zone}
                onChange={(e) => setEditForm((p) => ({ ...p, zone: e.target.value }))}
              />
            </div>
            <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
              <div>
                <p className="text-xs font-bold text-slate-800">Account Active</p>
                <p className="text-[11px] text-slate-500">Disable to temporarily suspend this rider</p>
              </div>
              <Switch
                checked={editForm.isActive}
                onCheckedChange={(checked) => setEditForm((p) => ({ ...p, isActive: checked }))}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDriver(null)}>Cancel</Button>
            <Button onClick={() => void handleSaveEdit()} disabled={saving} className="bg-[#ea580c] hover:bg-[#c2410c] text-white">
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
