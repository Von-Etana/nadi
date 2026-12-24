import { useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { logisticsApi } from '@/services/api';

interface DeliveryAddressInputProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  savedAddresses: string[];
}

export const DeliveryAddressInput = ({ label, placeholder, value, onChange, savedAddresses }: DeliveryAddressInputProps) => {
  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    if (!focused || value.trim().length < 3 || value === selected || value.trim().startsWith('///')) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await logisticsApi.getPlaceSuggestions(value.trim());
      if (!cancelled) setSuggestions(result.data?.success ? result.data.suggestions || [] : []);
    }, 350);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [focused, value, selected]);

  const savedMatches = savedAddresses.filter(address => address.toLowerCase().includes(value.trim().toLowerCase()) && address !== value).slice(0, 3);
  const options = [...new Set([...savedMatches, ...suggestions.filter(address => address !== value)])].slice(0, 6);

  return (
    <div className="space-y-1 relative">
      <label className="text-xs font-semibold text-[#1a1a1a] block">{label}</label>
      <div className="relative">
        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#999]" />
        <Input type="text" placeholder={placeholder} value={value} required autoComplete="street-address"
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onChange={event => { setSelected(null); setSuggestions([]); onChange(event.target.value); }}
          className="pl-9 h-12 rounded-xl border-[#e2e2e2]" />
      </div>
      {focused && value.trim().length >= 3 && options.length > 0 && value !== selected && (
        <div className="absolute z-20 left-0 right-0 top-full bg-white border border-[#e2e2e2] shadow-lg max-h-56 overflow-y-auto">
          {options.map(address => (
            <button key={address} type="button" onMouseDown={event => event.preventDefault()}
              onClick={() => { onChange(address); setSelected(address); setSuggestions([]); setFocused(false); }}
              className="block w-full px-3 py-2 text-left text-sm hover:bg-[#f5f5f5] break-words">{address}</button>
          ))}
          {suggestions.length > 0 && <p className="px-3 py-1 text-[10px] text-[#666] border-t">Powered by Google</p>}
        </div>
      )}
    </div>
  );
};
