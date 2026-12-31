import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  FileCheck,
  Loader2,
  Truck,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { authApi } from '@/services/api';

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

const DriverRegister = () => {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [vehicleType, setVehicleType] = useState('Bike');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [zone, setZone] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');

  const [licensePhotoUrl, setLicensePhotoUrl] = useState('');
  const [profilePhotoUrl, setProfilePhotoUrl] = useState('');
  const [uploadingField, setUploadingField] = useState<'license' | 'profile' | null>(null);
  const [acceptedAgreement, setAcceptedAgreement] = useState(false);

  const licenseInputRef = useRef<HTMLInputElement | null>(null);
  const profileInputRef = useRef<HTMLInputElement | null>(null);

  const requiresDriversLicense = vehicleType !== 'Bike';

  const handlePhotoSelect = async (field: 'license' | 'profile', e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setUploadingField(field);
      const dataUrl = await compressImage(file);
      if (field === 'license') setLicensePhotoUrl(dataUrl);
      else setProfilePhotoUrl(dataUrl);
      toast.success(field === 'license' ? "Driver's license attached" : 'Profile photo attached');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not process photo');
    } finally {
      setUploadingField(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password and confirmation do not match.');
      return;
    }
    if (requiresDriversLicense && !licensePhotoUrl) {
      setError("Driver's license upload is required for Car, Van, and Truck riders.");
      return;
    }
    if (!acceptedAgreement) {
      setError('Please accept the Kerma Rider Safety & Delivery Agreement to continue.');
      return;
    }

    try {
      setSubmitting(true);
      const res = await authApi.registerDriver({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        password,
        vehicleType,
        vehiclePlate: vehiclePlate.trim().toUpperCase(),
        zone: zone.trim() || undefined,
        emergencyContactName: emergencyContactName.trim() || undefined,
        emergencyContactPhone: emergencyContactPhone.trim() || undefined,
        licensePhotoUrl: requiresDriversLicense ? licensePhotoUrl : undefined,
        profilePhotoUrl: profilePhotoUrl || undefined,
        acceptedAgreement: true
      });

      if (res.data?.success) {
        toast.success('Rider registration complete! Sign in to start receiving deliveries.');
        navigate('/driver/login', { replace: true });
      } else {
        setError(res.error || res.data?.message || 'Registration failed');
      }
    } catch (err: any) {
      setError(err?.message || 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-orange-950 py-8 px-4">
      <div className="max-w-2xl mx-auto space-y-4">
        <div className="flex items-center justify-between">
          <Link
            to="/driver/login"
            className="inline-flex items-center gap-2 text-slate-300 hover:text-orange-400 transition-colors text-sm font-medium"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Rider Login
          </Link>
          <Link to="/" className="text-xs text-slate-400 hover:text-white">
            Kerma Home
          </Link>
        </div>

        <div className="bg-white rounded-3xl shadow-2xl p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[#ea580c] text-white flex items-center justify-center shadow-lg shadow-orange-500/25 shrink-0">
              <Truck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">Register as a Kerma Rider</h1>
              <p className="text-xs text-slate-500">
                Create your rider account to receive parcel &amp; fuel dispatch runs on Kerma.
              </p>
            </div>
          </div>

          {error && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            {/* Personal & Account Details */}
            <div className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">1. Personal &amp; Login Details</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">First Name *</Label>
                  <Input required value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Tunde" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Last Name *</Label>
                  <Input required value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Adeyemi" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Email Address *</Label>
                  <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="rider@kerma.cash" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Phone Number *</Label>
                  <Input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="08012345678" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Password (min 8 chars) *</Label>
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="h-11 rounded-xl pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Confirm Password *</Label>
                  <Input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="h-11 rounded-xl"
                  />
                </div>
              </div>
            </div>

            {/* Vehicle & Zone */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">2. Vehicle &amp; Coverage Zone</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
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
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Vehicle Plate Number *</Label>
                  <Input
                    required
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value.toUpperCase())}
                    placeholder="LAG-123-XY"
                    className="h-11 rounded-xl font-mono"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1">
                  <Label className="text-xs font-semibold">Operating Zone / Hub</Label>
                  <Input value={zone} onChange={(e) => setZone(e.target.value)} placeholder="e.g. Lekki / Victoria Island / Ikeja" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Emergency Contact Name</Label>
                  <Input value={emergencyContactName} onChange={(e) => setEmergencyContactName(e.target.value)} placeholder="Next of kin" className="h-11 rounded-xl" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-semibold">Emergency Contact Phone</Label>
                  <Input value={emergencyContactPhone} onChange={(e) => setEmergencyContactPhone(e.target.value)} placeholder="080..." className="h-11 rounded-xl" />
                </div>
              </div>
            </div>

            {/* Documents & Photos */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">3. Verification Documents</h2>
              {!requiresDriversLicense && (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                  Driver&apos;s license upload is <strong>not required</strong> for Motorbike / Dispatch Bike riders.
                </p>
              )}

              <div className={`grid grid-cols-1 ${requiresDriversLicense ? 'sm:grid-cols-2' : ''} gap-3`}>
                {requiresDriversLicense && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-900">
                      Driver&apos;s License Photo <span className="text-red-600">* (Required for {vehicleType})</span>
                    </Label>
                    <input
                      ref={licenseInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => void handlePhotoSelect('license', e)}
                      className="hidden"
                    />
                    {licensePhotoUrl ? (
                      <div className="relative rounded-xl overflow-hidden border border-slate-200">
                        <img src={licensePhotoUrl} alt="Driver's license preview" className="w-full h-36 object-cover" />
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
                        className="w-full h-28 rounded-xl border-dashed border-2 border-orange-300 bg-orange-50/40 flex flex-col gap-1.5 text-xs hover:border-[#ea580c]"
                      >
                        {uploadingField === 'license' ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileCheck className="w-5 h-5 text-[#ea580c]" />}
                        <span className="font-bold text-slate-800">Upload / Snap Driver&apos;s License</span>
                        <span className="text-[10px] text-slate-500">Clear front photo of valid driver&apos;s license</span>
                      </Button>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Rider Profile Selfie (Optional)</Label>
                  <input
                    ref={profileInputRef}
                    type="file"
                    accept="image/*"
                    capture="user"
                    onChange={(e) => void handlePhotoSelect('profile', e)}
                    className="hidden"
                  />
                  {profilePhotoUrl ? (
                    <div className="relative rounded-xl overflow-hidden border border-slate-200">
                      <img src={profilePhotoUrl} alt="Rider profile preview" className="w-full h-36 object-cover" />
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
                      className="w-full h-28 rounded-xl border-dashed border-2 flex flex-col gap-1.5 text-xs"
                    >
                      {uploadingField === 'profile' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5 text-[#ea580c]" />}
                      <span className="font-semibold text-slate-700">Take / Upload Profile Photo</span>
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-orange-200 bg-orange-50/70 p-3.5 cursor-pointer text-xs text-slate-800">
              <input
                type="checkbox"
                checked={acceptedAgreement}
                onChange={(e) => setAcceptedAgreement(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#ea580c] rounded shrink-0"
              />
              <span>
                I confirm my details are accurate and I agree to follow Kerma&apos;s Rider Safety, Handling, and Proof-of-Delivery guidelines.
              </span>
            </label>

            <Button
              type="submit"
              disabled={submitting || !acceptedAgreement || (requiresDriversLicense && !licensePhotoUrl)}
              className="w-full h-12 rounded-xl bg-[#ea580c] hover:bg-[#c2410c] text-white font-bold text-sm gap-1.5"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {submitting ? 'Creating Rider Account...' : 'Complete Rider Registration'}
            </Button>
          </form>

          <p className="text-center text-xs text-slate-500 pt-2 border-t border-slate-100">
            Already have a rider account?{' '}
            <Link to="/driver/login" className="text-[#ea580c] font-bold hover:underline">
              Sign in to Rider Portal
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
};

export default DriverRegister;
