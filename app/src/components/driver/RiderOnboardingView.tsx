import { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  FileCheck,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
  Truck,
  UserCheck,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { driverApi } from '@/services/api';

interface RiderOnboardingViewProps {
  riderName: string;
  riderEmail: string;
  initialPhone?: string;
  initialProfile?: {
    vehicleType?: string;
    vehiclePlate?: string;
    zone?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    mustChangePassword?: boolean;
  };
  onCompleted: () => Promise<void> | void;
  onLogout: () => void;
}

function compressImage(file: File, maxWidth = 1200, quality = 0.78): Promise<string> {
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

export const RiderOnboardingView = ({
  riderName,
  riderEmail,
  initialPhone = '',
  initialProfile,
  onCompleted,
  onLogout
}: RiderOnboardingViewProps) => {
  const mustChangePassword = initialProfile?.mustChangePassword !== false;
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = useState(false);

  // Step 1: Password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Step 2: Vehicle, Emergency Contact & ID
  const [phone, setPhone] = useState(initialPhone);
  const [vehicleType, setVehicleType] = useState(initialProfile?.vehicleType || 'Bike');
  const [vehiclePlate, setVehiclePlate] = useState(initialProfile?.vehiclePlate || '');
  const [zone, setZone] = useState(initialProfile?.zone || '');
  const [emergencyContactName, setEmergencyContactName] = useState(initialProfile?.emergencyContactName || '');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(initialProfile?.emergencyContactPhone || '');
  const [licensePhotoUrl, setLicensePhotoUrl] = useState('');
  const [profilePhotoUrl, setProfilePhotoUrl] = useState('');
  const [uploadingField, setUploadingField] = useState<'license' | 'profile' | null>(null);

  const licenseInputRef = useRef<HTMLInputElement | null>(null);
  const profileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 3: Agreement
  const [acceptedAgreement, setAcceptedAgreement] = useState(false);

  const handlePhotoUpload = async (field: 'license' | 'profile', e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setUploadingField(field);
      const dataUrl = await compressImage(file);
      if (field === 'license') setLicensePhotoUrl(dataUrl);
      else setProfilePhotoUrl(dataUrl);
      toast.success(field === 'license' ? 'ID / License photo attached' : 'Profile photo attached');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not process photo');
    } finally {
      setUploadingField(null);
    }
  };

  const handleNextFromStep1 = () => {
    if (mustChangePassword) {
      if (!currentPassword.trim()) {
        toast.error('Enter the temporary password given to you by Admin');
        return;
      }
      if (newPassword.length < 8) {
        toast.error('Your new password must be at least 8 characters');
        return;
      }
      if (newPassword !== confirmPassword) {
        toast.error('New password and confirmation do not match');
        return;
      }
    }
    setStep(2);
  };

  const requiresDriversLicense = vehicleType !== 'Bike';

  const handleNextFromStep2 = () => {
    if (!phone.trim() || !vehicleType.trim() || !vehiclePlate.trim()) {
      toast.error('Phone number, vehicle type, and plate number are required');
      return;
    }
    if (requiresDriversLicense && !licensePhotoUrl) {
      toast.error(`Driver's license photo is required for ${vehicleType} riders`);
      return;
    }
    setStep(3);
  };

  const handleComplete = async () => {
    if (!acceptedAgreement) {
      toast.error('Please accept the Kerma Rider Safety & Delivery Agreement to continue');
      return;
    }
    try {
      setSubmitting(true);
      const res = await driverApi.completeOnboarding({
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined,
        phone: phone.trim(),
        vehicleType,
        vehiclePlate: vehiclePlate.trim().toUpperCase(),
        zone: zone.trim() || undefined,
        emergencyContactName: emergencyContactName.trim() || undefined,
        emergencyContactPhone: emergencyContactPhone.trim() || undefined,
        licensePhotoUrl: licensePhotoUrl || undefined,
        profilePhotoUrl: profilePhotoUrl || undefined,
        acceptedAgreement: true
      });
      if (res.data?.success) {
        toast.success(res.data.message || 'Welcome to Kerma Dispatch! You are now online.');
        await onCompleted();
      } else {
        toast.error(res.error || res.data?.message || 'Could not complete onboarding');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not complete onboarding');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 py-3 shadow-sm">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#ea580c] flex items-center justify-center text-white shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold truncate">Kerma Rider Onboarding</h1>
              <p className="text-[11px] text-slate-500 truncate">
                {riderName} · {riderEmail}
              </p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={onLogout} className="text-red-600 text-xs gap-1 shrink-0">
            <LogOut className="w-4 h-4" />
            Sign Out
          </Button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-6 space-y-5">
        {/* Stepper Progress */}
        <div className="grid grid-cols-3 gap-2">
          {[
            { num: 1 as const, label: '1. Password', icon: Lock },
            { num: 2 as const, label: '2. Vehicle & ID', icon: UserCheck },
            { num: 3 as const, label: '3. Guidelines', icon: ShieldCheck }
          ].map((item) => {
            const Icon = item.icon;
            const active = step === item.num;
            const done = step > item.num;
            return (
              <div
                key={item.num}
                className={`rounded-xl p-3 border text-xs font-bold flex items-center gap-2 transition-all ${
                  active
                    ? 'bg-[#ea580c] text-white border-[#ea580c] shadow-sm'
                    : done
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-white text-slate-500 border-slate-200'
                }`}
              >
                {done ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <Icon className="w-4 h-4 shrink-0" />}
                <span className="truncate">{item.label}</span>
              </div>
            );
          })}
        </div>

        {/* Step 1: Secure Password */}
        {step === 1 && (
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">Set Your Private Rider Password</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Your account was created by Kerma Admin with a temporary password. Replace it with your own secure password before accepting deliveries.
                </p>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Temporary Password (from Admin)</Label>
                  <Input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter the temporary password you logged in with"
                    className="h-11 rounded-xl"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">New Private Password (min 8 characters)</Label>
                  <Input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="h-11 rounded-xl"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Confirm New Password</Label>
                  <Input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    className="h-11 rounded-xl"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <Button onClick={handleNextFromStep1} className="bg-[#ea580c] hover:bg-[#c2410c] text-white rounded-xl h-11 px-6 font-bold gap-1.5">
                  Continue to Vehicle &amp; ID
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Step 2: Vehicle, Contact & Verification Photo */}
        {step === 2 && (
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">Confirm Vehicle, Contact &amp; ID</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Verify your delivery vehicle details and upload a clear photo of your Driver&apos;s License or Rider ID.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Phone Number *</Label>
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="08012345678" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Operating Zone / Hub</Label>
                  <Input value={zone} onChange={(e) => setZone(e.target.value)} placeholder="e.g. Lekki / Ikeja" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Vehicle Type *</Label>
                  <Select value={vehicleType} onValueChange={setVehicleType}>
                    <SelectTrigger className="h-11 rounded-xl"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Bike">Motorbike / Dispatch Bike</SelectItem>
                      <SelectItem value="Car">Car</SelectItem>
                      <SelectItem value="Van">Delivery Van</SelectItem>
                      <SelectItem value="Truck">Fuel / Gas Truck</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Vehicle Plate Number *</Label>
                  <Input
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value.toUpperCase())}
                    placeholder="LAG-123-XY"
                    className="h-11 rounded-xl font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Emergency Contact Name</Label>
                  <Input value={emergencyContactName} onChange={(e) => setEmergencyContactName(e.target.value)} placeholder="Full name" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Emergency Contact Phone</Label>
                  <Input value={emergencyContactPhone} onChange={(e) => setEmergencyContactPhone(e.target.value)} placeholder="080..." className="h-11 rounded-xl" />
                </div>
              </div>

              {/* Camera / Photo Uploads */}
              {!requiresDriversLicense && (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                  Driver&apos;s license upload is <strong>not required</strong> for Motorbike / Dispatch Bike riders.
                </p>
              )}
              <div className={`grid grid-cols-1 ${requiresDriversLicense ? 'sm:grid-cols-2' : ''} gap-3 pt-1`}>
                {requiresDriversLicense && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">
                      Driver&apos;s License Photo <span className="text-red-600">* (Required for {vehicleType})</span>
                    </Label>
                    <input
                      ref={licenseInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => void handlePhotoUpload('license', e)}
                      className="hidden"
                    />
                    {licensePhotoUrl ? (
                      <div className="relative rounded-xl overflow-hidden border border-slate-200">
                        <img src={licensePhotoUrl} alt="License preview" className="w-full h-32 object-cover" />
                        <button
                          type="button"
                          onClick={() => setLicensePhotoUrl('')}
                          className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/70 text-white"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={uploadingField === 'license'}
                        onClick={() => licenseInputRef.current?.click()}
                        className="w-full h-24 rounded-xl border-dashed border-2 border-orange-300 bg-orange-50/40 flex flex-col gap-1 text-xs"
                      >
                        {uploadingField === 'license' ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileCheck className="w-5 h-5 text-[#ea580c]" />}
                        <span>Capture / Upload Driver&apos;s License</span>
                      </Button>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Rider Profile Selfie</Label>
                  <input
                    ref={profileInputRef}
                    type="file"
                    accept="image/*"
                    capture="user"
                    onChange={(e) => void handlePhotoUpload('profile', e)}
                    className="hidden"
                  />
                  {profilePhotoUrl ? (
                    <div className="relative rounded-xl overflow-hidden border border-slate-200">
                      <img src={profilePhotoUrl} alt="Profile preview" className="w-full h-32 object-cover" />
                      <button
                        type="button"
                        onClick={() => setProfilePhotoUrl('')}
                        className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/70 text-white"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={uploadingField === 'profile'}
                      onClick={() => profileInputRef.current?.click()}
                      className="w-full h-24 rounded-xl border-dashed border-2 flex flex-col gap-1 text-xs"
                    >
                      {uploadingField === 'profile' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5 text-[#ea580c]" />}
                      <span>Take / Upload Selfie</span>
                    </Button>
                  )}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-between gap-2">
                <Button variant="outline" onClick={() => setStep(1)} className="rounded-xl h-11 gap-1.5">
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </Button>
                <Button onClick={handleNextFromStep2} className="bg-[#ea580c] hover:bg-[#c2410c] text-white rounded-xl h-11 px-6 font-bold gap-1.5">
                  Continue to Guidelines
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Step 3: Delivery Guidelines & Go Online */}
        {step === 3 && (
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardContent className="p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">Kerma Rider Delivery Standards</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Review these operational standards before going online on Kerma Dispatch.
                </p>
              </div>

              <div className="space-y-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span><strong>Keep Duty Status Accurate:</strong> Stay <strong>Online</strong> when ready for runs and switch to <strong>Offline</strong> when off shift.</span>
                </p>
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span><strong>Update Every Milestone:</strong> Tap <em>Confirm Pick Up</em>, <em>Depart (In Transit)</em>, and <em>Mark Delivered</em> in real time so customers can track accurately.</span>
                </p>
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span><strong>Photo Proof of Delivery (POD):</strong> Always capture a clear delivery photo and recipient name before closing an order.</span>
                </p>
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span><strong>Release Early if Unavailable:</strong> If you cannot complete an assigned pickup, use <em>Release</em> immediately so Admin can reassign another rider.</span>
                </p>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-orange-200 bg-orange-50/70 p-3.5 cursor-pointer text-xs text-slate-800">
                <input
                  type="checkbox"
                  checked={acceptedAgreement}
                  onChange={(e) => setAcceptedAgreement(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#ea580c] rounded shrink-0"
                />
                <span>
                  I confirm that my vehicle and contact details are accurate and I agree to follow Kerma&apos;s Rider Safety, Handling, and Proof-of-Delivery guidelines.
                </span>
              </label>

              <div className="pt-2 flex items-center justify-between gap-2">
                <Button variant="outline" onClick={() => setStep(2)} className="rounded-xl h-11 gap-1.5">
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </Button>
                <Button
                  disabled={submitting || !acceptedAgreement}
                  onClick={() => void handleComplete()}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl h-11 px-6 font-bold gap-1.5"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  Complete Onboarding &amp; Go Online
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
};
