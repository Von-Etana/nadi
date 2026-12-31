import { useRef, useState } from 'react';
import {
  ArrowLeft,
  Bike,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  FileCheck,
  KeyRound,
  Loader2,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Truck,
  UserCheck,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  onboardingCompleted?: boolean;
  mustChangePassword?: boolean;
  onboardingCompletedAt?: string | null;
  licensePhotoUrl?: string | null;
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
  zone: '',
  emergencyContactName: '',
  emergencyContactPhone: '',
  licensePhotoUrl: ''
};

function compressLicenseImage(file: File, maxWidth = 1200, quality = 0.78): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image'));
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
          reject(new Error('Compression unavailable'));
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

function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let pwd = 'Krm-';
  for (let i = 0; i < 8; i += 1) {
    pwd += chars[Math.floor(Math.random() * chars.length)];
  }
  return pwd;
}

export const AdminRidersPanel = ({ drivers, onRefresh }: AdminRidersPanelProps) => {
  const [view, setView] = useState<'list' | 'create' | 'created_summary' | 'edit'>('list');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'busy' | 'offline'>('all');
  const [createForm, setCreateForm] = useState(initialCreateForm);
  const [createdCredentials, setCreatedCredentials] = useState<{
    name: string;
    email: string;
    password: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingLicense, setUploadingLicense] = useState(false);
  const licenseFileRef = useRef<HTMLInputElement | null>(null);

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
    const requiresLicense = createForm.vehicleType !== 'Bike';
    if (requiresLicense && !createForm.licensePhotoUrl) {
      toast.error(`Driver's license photo is required for ${createForm.vehicleType} riders`);
      return;
    }
    try {
      setSaving(true);
      const res = await adminApi.createDriver({
        ...createForm,
        licensePhotoUrl: requiresLicense ? createForm.licensePhotoUrl : undefined
      });
      if (res.data?.success) {
        toast.success(res.data.message || 'Rider account created');
        setCreatedCredentials({
          name: `${createForm.firstName} ${createForm.lastName}`.trim(),
          email: createForm.email.trim().toLowerCase(),
          password: createForm.password
        });
        setCreateForm(initialCreateForm);
        setView('created_summary');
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
    setView('edit');
  };

  const handleSaveEdit = async () => {
    if (!editDriver) return;
    try {
      setSaving(true);
      const res = await adminApi.updateDriver(editDriver.id, editForm);
      if (res.data?.success) {
        toast.success('Rider profile updated');
        setEditDriver(null);
        setView('list');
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
    toast.success(`Copied Rider Login link: ${url}`);
  };

  const copyCredentials = () => {
    if (!createdCredentials) return;
    const url = `${window.location.origin}/driver/login`;
    const msg = `Welcome to Kerma Dispatch, ${createdCredentials.name}!\nRider Portal: ${url}\nEmail: ${createdCredentials.email}\nTemporary Password: ${createdCredentials.password}\n\nSign in to complete your 3-step rider onboarding and go online.`;
    void navigator.clipboard.writeText(msg);
    toast.success('Copied rider onboarding message & credentials!');
  };

  const dutyBadge = (status: string, isActive: boolean) => {
    if (!isActive) return <Badge className="bg-red-50 text-red-700 border-red-200">Suspended</Badge>;
    if (status === 'online') return <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">Online</Badge>;
    if (status === 'busy') return <Badge className="bg-amber-50 text-amber-700 border-amber-200">Busy</Badge>;
    return <Badge className="bg-slate-100 text-slate-600 border-slate-200">Offline</Badge>;
  };

  // Full-Page View: Rider Created Handover Card (No Nested Modal)
  if (view === 'created_summary' && createdCredentials) {
    const loginUrl = `${window.location.origin}/driver/login`;
    return (
      <div className="space-y-4 min-w-0">
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => setView('list')} className="gap-1.5">
            <ArrowLeft className="w-4 h-4" />
            Back to Riders
          </Button>
          <h2 className="text-lg font-black text-slate-900">Rider Account Created</h2>
        </div>

        <Card className="border-emerald-200 bg-emerald-50/40">
          <CardContent className="p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {createdCredentials.name} is ready for first-login onboarding
                </h3>
                <p className="text-xs text-slate-600">
                  Share these credentials with the rider. On their first sign-in at <code>/driver/login</code>, they will set their private password, upload their ID, accept delivery terms, and go online.
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Rider Portal URL</span>
                <span className="font-mono font-bold text-[#ea580c] break-all">{loginUrl}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Email</span>
                <span className="font-mono font-bold text-slate-900">{createdCredentials.email}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Temporary Password</span>
                <span className="font-mono font-bold text-slate-900">{createdCredentials.password}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button onClick={copyCredentials} className="bg-[#ea580c] hover:bg-[#c2410c] text-white gap-1.5 font-bold">
                <Copy className="w-4 h-4" />
                Copy Onboarding Message &amp; Credentials
              </Button>
              <Button variant="outline" onClick={() => setView('create')}>
                Onboard Another Rider
              </Button>
              <Button variant="ghost" onClick={() => setView('list')}>
                Return to Fleet Roster
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Full-Page View: Onboard New Rider Form (No Nested Modal)
  if (view === 'create') {
    return (
      <div className="space-y-4 min-w-0">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => setView('list')} className="gap-1.5">
              <ArrowLeft className="w-4 h-4" />
              Back to Riders
            </Button>
            <div>
              <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-[#ea580c]" />
                Onboard New Rider / Driver
              </h2>
              <p className="text-xs text-slate-500">
                Create the rider&apos;s login credentials. They will complete their 3-step onboarding flow on first sign-in.
              </p>
            </div>
          </div>
        </div>

        <Card>
          <CardContent className="p-5 sm:p-6">
            <form onSubmit={handleCreate} className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">First Name *</Label>
                  <Input
                    required
                    value={createForm.firstName}
                    onChange={(e) => setCreateForm((p) => ({ ...p, firstName: e.target.value }))}
                    placeholder="Tunde"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Last Name *</Label>
                  <Input
                    required
                    value={createForm.lastName}
                    onChange={(e) => setCreateForm((p) => ({ ...p, lastName: e.target.value }))}
                    placeholder="Adeyemi"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Email Address *</Label>
                  <Input
                    type="email"
                    required
                    value={createForm.email}
                    onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="rider@kerma.cash"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Phone Number *</Label>
                  <Input
                    required
                    value={createForm.phone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, phone: e.target.value }))}
                    placeholder="08012345678"
                  />
                </div>
                <div className="md:col-span-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs font-semibold">Temporary Password (min 8 chars) *</Label>
                    <button
                      type="button"
                      onClick={() => setCreateForm((p) => ({ ...p, password: generateTempPassword() }))}
                      className="text-[11px] font-bold text-[#ea580c] hover:underline inline-flex items-center gap-1"
                    >
                      <KeyRound className="w-3 h-3" />
                      Auto-Generate Password
                    </button>
                  </div>
                  <Input
                    type="text"
                    required
                    minLength={8}
                    value={createForm.password}
                    onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Set temporary login password for the rider"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Vehicle Type</Label>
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
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Vehicle Plate Number</Label>
                  <Input
                    value={createForm.vehiclePlate}
                    onChange={(e) => setCreateForm((p) => ({ ...p, vehiclePlate: e.target.value.toUpperCase() }))}
                    placeholder="LAG-123-XY"
                    className="font-mono"
                  />
                </div>
                <div className="md:col-span-2 space-y-1.5">
                  <Label className="text-xs font-semibold">Operating Zone / Hub</Label>
                  <Input
                    value={createForm.zone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, zone: e.target.value }))}
                    placeholder="e.g. Lekki / Victoria Island / Ikeja"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Emergency Contact Name (Optional)</Label>
                  <Input
                    value={createForm.emergencyContactName}
                    onChange={(e) => setCreateForm((p) => ({ ...p, emergencyContactName: e.target.value }))}
                    placeholder="Next of kin / emergency contact"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Emergency Contact Phone (Optional)</Label>
                  <Input
                    value={createForm.emergencyContactPhone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, emergencyContactPhone: e.target.value }))}
                    placeholder="080..."
                  />
                </div>

                {createForm.vehicleType !== 'Bike' && (
                  <div className="md:col-span-2 space-y-1.5 pt-1">
                    <Label className="text-xs font-semibold">
                      Driver&apos;s License Photo <span className="text-red-600">* (Required for {createForm.vehicleType})</span>
                    </Label>
                    <input
                      ref={licenseFileRef}
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        try {
                          setUploadingLicense(true);
                          const dataUrl = await compressLicenseImage(file);
                          setCreateForm((p) => ({ ...p, licensePhotoUrl: dataUrl }));
                          toast.success("Driver's license attached");
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'Could not process image');
                        } finally {
                          setUploadingLicense(false);
                        }
                      }}
                      className="hidden"
                    />
                    {createForm.licensePhotoUrl ? (
                      <div className="relative rounded-xl overflow-hidden border border-slate-200 max-w-sm">
                        <img src={createForm.licensePhotoUrl} alt="Driver's license preview" className="w-full h-40 object-cover" />
                        <button
                          type="button"
                          onClick={() => setCreateForm((p) => ({ ...p, licensePhotoUrl: '' }))}
                          className="absolute top-2 right-2 p-1 rounded-full bg-black/70 text-white"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={uploadingLicense}
                        onClick={() => licenseFileRef.current?.click()}
                        className="w-full h-24 rounded-xl border-dashed border-2 border-orange-300 bg-orange-50/40 flex flex-col gap-1 text-xs"
                      >
                        {uploadingLicense ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileCheck className="w-5 h-5 text-[#ea580c]" />}
                        <span className="font-bold text-slate-800">Upload Driver&apos;s License Photo</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <Button type="button" variant="outline" onClick={() => setView('list')}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={saving || (createForm.vehicleType !== 'Bike' && !createForm.licensePhotoUrl)}
                  className="bg-[#ea580c] hover:bg-[#c2410c] text-white font-bold"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <UserCheck className="w-4 h-4 mr-1.5" />}
                  Create Rider Account
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Full-Page View: Edit Rider Profile & Onboarding Details (No Nested Modal)
  if (view === 'edit' && editDriver) {
    const fullName = `${editDriver.first_name || ''} ${editDriver.last_name || ''}`.trim() || editDriver.email;
    return (
      <div className="space-y-4 min-w-0">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => { setEditDriver(null); setView('list'); }} className="gap-1.5">
              <ArrowLeft className="w-4 h-4" />
              Back to Riders
            </Button>
            <div>
              <h2 className="text-lg font-black text-slate-900">{fullName}</h2>
              <p className="text-xs text-slate-500">{editDriver.email}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {editDriver.onboardingCompleted ? (
              <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                Onboarded
              </Badge>
            ) : (
              <Badge className="bg-amber-50 text-amber-700 border-amber-200 gap-1">
                <Clock className="w-3.5 h-3.5" />
                Pending Onboarding
              </Badge>
            )}
            {dutyBadge(editDriver.availabilityStatus, editDriver.is_active)}
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-12">
          <Card className="lg:col-span-7">
            <CardHeader>
              <CardTitle className="text-base">Rider Profile &amp; Duty Settings</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Duty Status</Label>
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
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Vehicle Type</Label>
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
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Plate Number</Label>
                  <Input
                    value={editForm.vehiclePlate}
                    onChange={(e) => setEditForm((p) => ({ ...p, vehiclePlate: e.target.value.toUpperCase() }))}
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Phone</Label>
                  <Input
                    value={editForm.phone}
                    onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))}
                  />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <Label className="text-xs font-semibold">Operating Zone</Label>
                  <Input
                    value={editForm.zone}
                    onChange={(e) => setEditForm((p) => ({ ...p, zone: e.target.value }))}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
                <div>
                  <p className="text-xs font-bold text-slate-800">Account Active</p>
                  <p className="text-[11px] text-slate-500">Disable to temporarily suspend this rider from receiving runs</p>
                </div>
                <Switch
                  checked={editForm.isActive}
                  onCheckedChange={(checked) => setEditForm((p) => ({ ...p, isActive: checked }))}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => { setEditDriver(null); setView('list'); }}>
                  Cancel
                </Button>
                <Button onClick={() => void handleSaveEdit()} disabled={saving} className="bg-[#ea580c] hover:bg-[#c2410c] text-white font-bold">
                  {saving ? 'Saving...' : 'Save Changes'}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card className="lg:col-span-5">
            <CardHeader>
              <CardTitle className="text-base">Onboarding &amp; Verification</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Onboarding Status</span>
                <span className="font-bold">{editDriver.onboardingCompleted ? 'Completed' : 'Pending first login'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Active Runs</span>
                <span className="font-bold text-[#ea580c]">{editDriver.activeRuns}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Completed Deliveries</span>
                <span className="font-bold text-emerald-700">{editDriver.completedRuns}</span>
              </div>
              {(editDriver.emergencyContactName || editDriver.emergencyContactPhone) && (
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-0.5">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Emergency Contact</p>
                  <p className="font-semibold text-slate-800">{editDriver.emergencyContactName || 'N/A'}</p>
                  <p className="text-slate-600">{editDriver.emergencyContactPhone || ''}</p>
                </div>
              )}
              {editDriver.licensePhotoUrl && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Uploaded License / Rider ID</p>
                  <img
                    src={editDriver.licensePhotoUrl}
                    alt="Rider ID"
                    className="w-full max-h-48 object-cover rounded-xl border border-slate-200"
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // Main Full-Page List View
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
              Onboard riders, track their 3-step verification status, and assign them to parcel or fuel deliveries.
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
              onClick={() => setView('create')}
              className="bg-[#ea580c] hover:bg-[#c2410c] text-white gap-1.5 text-xs font-bold"
            >
              <Plus className="w-4 h-4" />
              Onboard Rider
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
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
                Click <strong>Onboard Rider</strong> to create your first delivery rider account.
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
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-slate-900 text-sm truncate">{fullName}</h4>
                          {dutyBadge(driver.availabilityStatus, driver.is_active)}
                          {driver.onboardingCompleted === false && (
                            <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">
                              Pending Onboarding
                            </Badge>
                          )}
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
                        Manage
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
    </div>
  );
};
