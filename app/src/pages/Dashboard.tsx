import { useEffect, useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  Wallet, 
  CreditCard,
  Package, 
  Receipt, 
  Gift, 
  TrendingUp, 
  Landmark,
  Fuel, 
  History, 
  Settings, 
  Home, 
  LogOut, 
  Bell, 
  Search, 
  User,
  CheckCheck,
  ArrowRight,
  Menu,
  X
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { authApi, notificationsApi } from '@/services/api';
import { toast } from 'sonner';

// Import modular split components
import { OverviewTab } from '@/components/dashboard/OverviewTab';
import { WalletTab } from '@/components/dashboard/WalletTab';
import { AssistedCryptoOrders } from '@/components/dashboard/AssistedCryptoOrders';
import { CardsTab } from '@/components/dashboard/CardsTab';
import { DeliveryTab } from '@/components/dashboard/DeliveryTab';
import { UtilitiesTab } from '@/components/dashboard/UtilitiesTab';
import { GiftCardsTab } from '@/components/dashboard/GiftCardsTab';
import { CryptoTab } from '@/components/dashboard/CryptoTab';
import { LoansTab } from '@/components/dashboard/LoansTab';
import { FuelTab } from '@/components/dashboard/FuelTab';
import { HistoryTab } from '@/components/dashboard/HistoryTab';
import { SettingsTab } from '@/components/dashboard/SettingsTab';
import { ProfileModal } from '@/components/dashboard/ProfileModal';
import { LiveChatWidget } from '@/components/LiveChatWidget';

type TabType = 'overview' | 'wallet' | 'cards' | 'delivery' | 'utilities' | 'giftcards' | 'crypto' | 'loans' | 'fuel' | 'history' | 'settings';

const Dashboard = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, logout, updateUser } = useAuth();

  const validTabs: TabType[] = ['overview', 'wallet', 'cards', 'delivery', 'utilities', 'giftcards', 'crypto', 'loans', 'fuel', 'history', 'settings'];
  const initialTabParam = searchParams.get('tab') as TabType | null;
  const [activeTab, setActiveTab] = useState<TabType>(
    initialTabParam && validTabs.includes(initialTabParam) ? initialTabParam : 'overview'
  );
  const [showBalance, setShowBalance] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationItems, setNotificationItems] = useState<any[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [realtimeTick, setRealtimeTick] = useState(0);
  const notifRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = async () => {
    try {
      const res = await notificationsApi.getAll();
      if (res.data?.success) {
        setNotificationItems(res.data.notifications || []);
        setUnreadCount(Number(res.data.unreadCount || 0));
      }
    } catch {
      // Non-blocking
    }
  };

  useEffect(() => {
    if (user?.id) {
      void fetchNotifications();
    }
  }, [user?.id, realtimeTick]);

  // Handle email verification link token (?verifyEmail=...)
  useEffect(() => {
    const token = searchParams.get('verifyEmail');
    if (!token || !user?.id) return;
    const verify = async () => {
      try {
        const res = await authApi.verifyEmail(token);
        if (res.data?.success) {
          toast.success('Email verified successfully!');
          updateUser({ isEmailVerified: true });
        } else {
          toast.error(res.error || 'Email verification failed');
        }
      } catch (err: any) {
        toast.error(err.message || 'Email verification failed');
      } finally {
        setSearchParams(previous => {
          const next = new URLSearchParams(previous);
          next.delete('verifyEmail');
          return next;
        }, { replace: true });
      }
    };
    void verify();
  }, [searchParams, user?.id, setSearchParams, updateUser]);

  // Close popovers on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
      }
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Supabase Realtime Subscriptions for live updates
  useEffect(() => {
    if (!user?.id) return;

    const channel = supabase
      .channel(`user-realtime-${user.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${user.id}` },
        (payload: any) => {
          if (payload.eventType === 'INSERT') {
            toast.info(payload.new?.title || 'New Notification', {
              description: payload.new?.message
            });
            setRealtimeTick((t) => t + 1);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${user.id}` },
        (payload: any) => {
          if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
            toast.success(`Transaction ${payload.new?.status?.toUpperCase() || 'UPDATED'}: ₦${Number(payload.new?.amount || 0).toLocaleString()}`);
            setRealtimeTick((t) => t + 1);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user?.id]);

  const sidebarItems = [
    { id: 'overview', label: 'Overview', icon: Home },
    { id: 'wallet', label: 'My Wallet', icon: Wallet },
    { id: 'cards', label: 'Virtual Cards', icon: CreditCard },
    { id: 'delivery', label: 'Delivery', icon: Package },
    { id: 'utilities', label: 'Pay Bills', icon: Receipt },
    { id: 'giftcards', label: 'Gift Cards', icon: Gift },
    { id: 'crypto', label: 'Crypto', icon: TrendingUp },
    { id: 'loans', label: 'Crypto Loans', icon: Landmark },
    { id: 'fuel', label: 'Fuel & Gas', icon: Fuel },
    { id: 'history', label: 'History', icon: History },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  // Pass defaults as initial states; real wallet and crypto balances are resolved dynamically in components
  const defaultBalance = 0.00;
  const defaultCryptoBalance = 0.00;

  const activeTabLabel = sidebarItems.find((item) => item.id === activeTab)?.label || 'Overview';

  const mobileBottomItems = [
    { id: 'overview', label: 'Home', icon: Home },
    { id: 'wallet', label: 'Wallet', icon: Wallet },
    { id: 'crypto', label: 'Crypto', icon: TrendingUp },
  ] as const;

  const selectTab = (tab: TabType) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    setSearchOpen(false);
    setMobileSearchOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#f5f5f5] flex overflow-x-hidden">
      {/* Desktop Sidebar */}
      <aside className="w-64 bg-white border-r border-[#e2e2e2] fixed inset-y-0 left-0 z-20 hidden lg:flex lg:flex-col">
        {/* Logo */}
        <div className="p-6 border-b border-[#e2e2e2] shrink-0">
          <button
            onClick={() => navigate('/')}
            className="flex items-center gap-3"
          >
            <div className="w-12 h-12 rounded-xl overflow-hidden shadow-sm">
              <img src="/logo.jpg" alt="Kerma.cash" className="w-full h-full object-cover" />
            </div>
            <div className="flex flex-col text-left">
              <span className="text-lg font-bold text-[#1a1a1a] leading-tight">Kerma</span>
              <span className="text-xs text-[#ea580c] font-semibold -mt-0.5">cash</span>
            </div>
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto p-4 space-y-1">
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              onClick={() => selectTab(item.id as TabType)}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left transition-all ${
                activeTab === item.id
                  ? 'bg-gradient-primary text-white shadow-sm'
                  : 'text-[#666] hover:bg-[#f5f5f5] hover:text-[#1a1a1a]'
              }`}
            >
              <item.icon className="w-5 h-5 shrink-0" />
              <span className="font-semibold text-sm">{item.label}</span>
            </button>
          ))}
        </nav>

        {/* Logout */}
        <div className="p-4 border-t border-[#e2e2e2] shrink-0">
          <button
            onClick={() => { logout(); navigate('/'); }}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[#666] hover:bg-red-50 hover:text-red-500 transition-colors"
          >
            <LogOut className="w-5 h-5 shrink-0" />
            <span className="font-semibold text-sm">Logout</span>
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Out Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-white h-full flex flex-col shadow-2xl">
            <div className="p-4 border-b border-[#e2e2e2] flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={() => { setMobileMenuOpen(false); navigate('/'); }}
                className="flex items-center gap-2.5"
              >
                <div className="w-10 h-10 rounded-xl overflow-hidden shadow-sm">
                  <img src="/logo.jpg" alt="Kerma.cash" className="w-full h-full object-cover" />
                </div>
                <div className="flex flex-col text-left">
                  <span className="text-base font-bold text-[#1a1a1a] leading-tight">Kerma</span>
                  <span className="text-[11px] text-[#ea580c] font-semibold -mt-0.5">cash</span>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-xl text-[#666] hover:bg-[#f5f5f5]"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mobile User Card */}
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setProfileModalOpen(true);
              }}
              className="w-full px-4 py-3 bg-[#fafafa] hover:bg-orange-50/50 border-b border-[#e2e2e2] flex items-center gap-3 shrink-0 text-left transition-colors"
            >
              <div className="w-9 h-9 rounded-full bg-gradient-primary overflow-hidden flex items-center justify-center text-white shrink-0">
                {user?.avatar ? (
                  <img src={user.avatar} alt="Profile" className="w-full h-full object-cover" />
                ) : (
                  <User className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#1a1a1a] truncate">
                  {user?.firstName} {user?.lastName}
                </p>
                <p className="text-[11px] text-[#ea580c] font-medium truncate">Manage profile &amp; photo</p>
              </div>
            </button>

            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {sidebarItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id as TabType)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-left transition-all ${
                    activeTab === item.id
                      ? 'bg-gradient-primary text-white shadow-sm'
                      : 'text-[#555] hover:bg-[#f5f5f5] hover:text-[#1a1a1a]'
                  }`}
                >
                  <item.icon className="w-5 h-5 shrink-0" />
                  <span className="font-semibold text-sm">{item.label}</span>
                </button>
              ))}
            </nav>

            <div className="p-3 border-t border-[#e2e2e2] shrink-0">
              <button
                type="button"
                onClick={() => { setMobileMenuOpen(false); logout(); navigate('/'); }}
                className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-red-600 hover:bg-red-50 transition-colors"
              >
                <LogOut className="w-5 h-5 shrink-0" />
                <span className="font-semibold text-sm">Logout</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (4 minimal slots: Home, Wallet, Crypto, Menu) */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur border-t border-[#e2e2e2] z-40 px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-2px_10px_rgba(0,0,0,0.05)]"
      >
        <div className="grid grid-cols-4 gap-1">
          {mobileBottomItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id as TabType)}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-colors ${
                  isActive ? 'text-[#ea580c] bg-orange-50 font-semibold' : 'text-[#777]'
                }`}
              >
                <item.icon className="w-5 h-5" />
                <span className="text-[11px] leading-tight truncate">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-colors ${
              mobileMenuOpen || !mobileBottomItems.some((b) => b.id === activeTab)
                ? 'text-[#ea580c] bg-orange-50 font-semibold'
                : 'text-[#777]'
            }`}
          >
            <Menu className="w-5 h-5" />
            <span className="text-[11px] leading-tight">Menu</span>
          </button>
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 lg:ml-64 pb-24 lg:pb-0">
        {/* Header */}
        <header className="bg-white/95 backdrop-blur border-b border-[#e2e2e2] px-4 sm:px-6 py-3 sm:py-4 sticky top-0 z-30 shadow-xs">
          <div className="flex items-center justify-between gap-2 sm:gap-4">
            {/* Left: Mobile Menu + Brand/Title (visible < lg) */}
            <div className="flex items-center gap-2.5 min-w-0 lg:hidden">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="p-2 -ml-1 rounded-xl text-[#1a1a1a] hover:bg-[#f5f5f5] transition-colors shrink-0"
                aria-label="Open navigation menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => selectTab('overview')}
                className="flex items-center gap-2 min-w-0"
              >
                <div className="w-8 h-8 rounded-lg overflow-hidden shadow-xs shrink-0">
                  <img src="/logo.jpg" alt="Kerma" className="w-full h-full object-cover" />
                </div>
                <div className="min-w-0 text-left">
                  <p className="text-sm font-bold text-[#1a1a1a] leading-tight truncate">{activeTabLabel}</p>
                  <p className="text-[10px] font-semibold text-[#ea580c] leading-tight">Kerma</p>
                </div>
              </button>
            </div>

            {/* Desktop / Tablet Search */}
            <div ref={searchRef} className="hidden md:flex items-center flex-1 max-w-md relative">
              <div className="relative w-full">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#999]" />
                <Input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  placeholder="Search services, transactions..."
                  className="pl-12 h-11 rounded-xl border-[#e2e2e2] bg-[#f5f5f5]/80 focus:bg-white transition-colors"
                />
              </div>
              {searchOpen && searchQuery.trim().length > 0 && (
                <div className="absolute top-13 left-0 right-0 bg-white rounded-2xl border border-[#e2e2e2] shadow-xl p-2 z-30 space-y-1">
                  {sidebarItems
                    .filter((item) =>
                      item.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
                      item.id.toLowerCase().includes(searchQuery.toLowerCase())
                    )
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          selectTab(item.id as TabType);
                          setSearchQuery('');
                        }}
                        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-[#f5f5f5] text-left text-xs font-semibold text-[#1a1a1a]"
                      >
                        <span className="flex items-center gap-2.5">
                          <item.icon className="w-4 h-4 text-[#ea580c]" />
                          {item.label}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#999]" />
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => {
                      selectTab('history');
                    }}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-orange-50 text-left text-xs font-semibold text-[#ea580c]"
                  >
                    <span>Search &ldquo;{searchQuery.trim()}&rdquo; in Transaction History</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Right Side Info */}
            <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
              {/* Mobile Search Toggle (< md) */}
              <button
                type="button"
                onClick={() => setMobileSearchOpen((prev) => !prev)}
                className="md:hidden p-2 rounded-xl hover:bg-[#f5f5f5] transition-colors text-[#666]"
                aria-label="Toggle search"
              >
                {mobileSearchOpen ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
              </button>

              {/* Notifications */}
              <div ref={notifRef} className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className="relative p-2 rounded-xl hover:bg-[#f5f5f5] transition-colors"
                  aria-label="Open notifications"
                  title="Notifications"
                >
                  <Bell className="w-5 h-5 sm:w-6 sm:h-6 text-[#666]" />
                  {unreadCount > 0 && (
                    <span className="absolute top-0.5 right-0.5 min-w-4 h-4 sm:min-w-5 sm:h-5 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-white">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-16 sm:top-12 sm:w-96 bg-white rounded-2xl border border-[#e2e2e2] shadow-2xl overflow-hidden z-40">
                    <div className="px-4 py-3 border-b border-[#e2e2e2] flex items-center justify-between bg-[#fcfcfc]">
                      <span className="font-bold text-sm text-[#1a1a1a]">Notifications</span>
                      <div className="flex items-center gap-2">
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={async () => {
                              await notificationsApi.markAllAsRead();
                              void fetchNotifications();
                            }}
                            className="text-[11px] font-semibold text-[#ea580c] hover:underline flex items-center gap-1"
                          >
                            <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setNotifOpen(false);
                            selectTab('settings');
                          }}
                          className="text-[11px] font-semibold text-[#666] hover:text-[#1a1a1a]"
                        >
                          Preferences
                        </button>
                      </div>
                    </div>
                    <div className="max-h-80 overflow-y-auto divide-y divide-[#f0f0f0]">
                      {notificationItems.length === 0 ? (
                        <div className="py-10 text-center text-xs text-[#999]">
                          No notifications yet.
                        </div>
                      ) : (
                        notificationItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={async () => {
                              if (!item.is_read) {
                                await notificationsApi.markAsRead(item.id);
                                void fetchNotifications();
                              }
                            }}
                            className={`w-full text-left px-4 py-3 hover:bg-[#fafafa] transition-colors ${
                              item.is_read ? 'opacity-70' : 'bg-orange-50/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-xs text-[#1a1a1a]">{item.title}</span>
                              {!item.is_read && <span className="w-2 h-2 rounded-full bg-[#ea580c] shrink-0" />}
                            </div>
                            <p className="text-xs text-[#666] mt-0.5 line-clamp-2">{item.message}</p>
                            <p className="text-[10px] text-[#999] mt-1">
                              {item.created_at ? new Date(item.created_at).toLocaleString() : ''}
                            </p>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* User Identity Profile */}
              <button
                type="button"
                onClick={() => setProfileModalOpen(true)}
                className="flex items-center gap-2.5 text-left rounded-xl p-1 hover:bg-[#f5f5f5] transition-colors"
                aria-label="Manage profile and picture"
                title="Manage profile"
              >
                <div className="hidden sm:block text-right">
                  <p className="text-sm font-bold text-[#1a1a1a] leading-tight">{user?.firstName} {user?.lastName}</p>
                  <p className="text-xs text-[#999] leading-tight">{user?.email}</p>
                </div>
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-gradient-primary overflow-hidden flex items-center justify-center text-white shadow-xs shrink-0 border-2 border-orange-100">
                  {user?.avatar ? (
                    <img src={user.avatar} alt="Profile" className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-4 h-4 sm:w-5 sm:h-5" />
                  )}
                </div>
              </button>
            </div>
          </div>

          {/* Expandable Mobile Search Bar (< md) */}
          {mobileSearchOpen && (
            <div className="md:hidden mt-3 relative">
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#999]" />
                <Input
                  type="text"
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search services, transactions..."
                  className="pl-10 h-10 rounded-xl border-[#e2e2e2] bg-[#f5f5f5]/80 focus:bg-white text-sm"
                />
              </div>
              {searchQuery.trim().length > 0 && (
                <div className="mt-2 bg-white rounded-2xl border border-[#e2e2e2] shadow-lg p-2 space-y-1">
                  {sidebarItems
                    .filter((item) =>
                      item.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
                      item.id.toLowerCase().includes(searchQuery.toLowerCase())
                    )
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          selectTab(item.id as TabType);
                          setSearchQuery('');
                        }}
                        className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-[#f5f5f5] text-left text-xs font-semibold text-[#1a1a1a]"
                      >
                        <span className="flex items-center gap-2.5">
                          <item.icon className="w-4 h-4 text-[#ea580c]" />
                          {item.label}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#999]" />
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => selectTab('history')}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-orange-50 text-left text-xs font-semibold text-[#ea580c]"
                  >
                    <span>Search &ldquo;{searchQuery.trim()}&rdquo; in History</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        {/* Content Tabs Switcher */}
        <div className="p-4 sm:p-6">
          {activeTab === 'overview' && (
            <OverviewTab 
              key={`overview-${realtimeTick}`}
              showBalance={showBalance}
              setShowBalance={setShowBalance}
              setActiveTab={setActiveTab}
            />
          )}
          {activeTab === 'wallet' && (
            <>
            <AssistedCryptoOrders />
            <WalletTab 
              balance={defaultBalance} 
              showBalance={showBalance}
              setShowBalance={setShowBalance}
              onVerifyBvn={() => setActiveTab('settings')}
            />
            </>
          )}
          {activeTab === 'cards' && <CardsTab key={`cards-${realtimeTick}`} />}
          {activeTab === 'delivery' && <DeliveryTab />}
          {activeTab === 'utilities' && <UtilitiesTab />}
          {activeTab === 'giftcards' && <GiftCardsTab />}
          {activeTab === 'crypto' && (
            <CryptoTab cryptoBalance={defaultCryptoBalance} />
          )}
          {activeTab === 'loans' && <LoansTab key={`loans-${realtimeTick}`} />}
          {activeTab === 'fuel' && <FuelTab />}
          {activeTab === 'history' && <HistoryTab key={`history-${realtimeTick}`} initialSearch={searchQuery} />}
          {activeTab === 'settings' && <SettingsTab user={user} />}
        </div>
      </main>

      {/* Profile & Avatar Management Modal */}
      <ProfileModal
        open={profileModalOpen}
        onOpenChange={setProfileModalOpen}
        onOpenSettings={() => selectTab('settings')}
      />

      {/* Floating Real-Time Support Chat */}
      <LiveChatWidget />
    </div>
  );
};

export default Dashboard;
