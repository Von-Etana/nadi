import { useEffect, useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  Wallet, 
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
  ArrowRight
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { authApi, notificationsApi } from '@/services/api';
import { toast } from 'sonner';

// Import modular split components
import { OverviewTab } from '@/components/dashboard/OverviewTab';
import { WalletTab } from '@/components/dashboard/WalletTab';
import { DeliveryTab } from '@/components/dashboard/DeliveryTab';
import { UtilitiesTab } from '@/components/dashboard/UtilitiesTab';
import { GiftCardsTab } from '@/components/dashboard/GiftCardsTab';
import { CryptoTab } from '@/components/dashboard/CryptoTab';
import { LoansTab } from '@/components/dashboard/LoansTab';
import { FuelTab } from '@/components/dashboard/FuelTab';
import { HistoryTab } from '@/components/dashboard/HistoryTab';
import { SettingsTab } from '@/components/dashboard/SettingsTab';
import { LiveChatWidget } from '@/components/LiveChatWidget';

type TabType = 'overview' | 'wallet' | 'delivery' | 'utilities' | 'giftcards' | 'crypto' | 'loans' | 'fuel' | 'history' | 'settings';

const Dashboard = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, logout, updateUser } = useAuth();

  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [showBalance, setShowBalance] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationItems, setNotificationItems] = useState<any[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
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

  return (
    <div className="min-h-screen bg-[#f5f5f5] flex">
      {/* Sidebar */}
      <aside className="w-64 bg-white border-r border-[#e2e2e2] fixed h-full z-20 hidden lg:block">
        {/* Logo */}
        <div className="p-6 border-b border-[#e2e2e2]">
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
        <nav className="p-4 space-y-1">
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id as TabType)}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left transition-all ${
                activeTab === item.id
                  ? 'bg-gradient-primary text-white shadow-sm'
                  : 'text-[#666] hover:bg-[#f5f5f5] hover:text-[#1a1a1a]'
              }`}
            >
              <item.icon className="w-5 h-5" />
              <span className="font-semibold text-sm">{item.label}</span>
            </button>
          ))}
        </nav>

        {/* Logout */}
        <div className="absolute bottom-0 left-0 right-0 p-4 border-t border-[#e2e2e2]">
          <button
            onClick={() => { logout(); navigate('/'); }}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[#666] hover:bg-red-50 hover:text-red-500 transition-colors"
          >
            <LogOut className="w-5 h-5" />
            <span className="font-semibold text-sm">Logout</span>
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Bar (horizontally scrollable so all tabs + Logout are accessible) */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-[#e2e2e2] z-50 px-2 py-2 shadow-lg">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id as TabType)}
              className={`flex flex-col items-center gap-1 px-3 py-1.5 rounded-lg shrink-0 transition-colors ${
                activeTab === item.id ? 'text-[#ea580c] bg-orange-50' : 'text-[#999]'
              }`}
            >
              <item.icon className="w-5 h-5" />
              <span className="text-[10px] font-medium whitespace-nowrap">{item.label}</span>
            </button>
          ))}
          <button
            onClick={() => { logout(); navigate('/'); }}
            className="flex flex-col items-center gap-1 px-3 py-1.5 rounded-lg shrink-0 text-red-500 hover:bg-red-50 transition-colors"
          >
            <LogOut className="w-5 h-5" />
            <span className="text-[10px] font-medium whitespace-nowrap">Logout</span>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <main className="flex-1 lg:ml-64 pb-20 lg:pb-0">
        {/* Header */}
        <header className="bg-white border-b border-[#e2e2e2] px-6 py-4 sticky top-0 z-20 shadow-xs">
          <div className="flex items-center justify-between gap-4">
            {/* Search */}
            <div ref={searchRef} className="hidden sm:flex items-center flex-1 max-w-md relative">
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
                  className="pl-12 h-12 rounded-xl border-[#e2e2e2] bg-[#f5f5f5]/80 focus:bg-white transition-colors"
                />
              </div>
              {searchOpen && searchQuery.trim().length > 0 && (
                <div className="absolute top-14 left-0 right-0 bg-white rounded-2xl border border-[#e2e2e2] shadow-xl p-2 z-30 space-y-1">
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
                          setActiveTab(item.id as TabType);
                          setSearchOpen(false);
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
                      setActiveTab('history');
                      setSearchOpen(false);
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
            <div className="flex items-center gap-4">
              {/* Notifications */}
              <div ref={notifRef} className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className="relative p-2 rounded-xl hover:bg-[#f5f5f5] transition-colors"
                  aria-label="Open notifications"
                  title="Notifications"
                >
                  <Bell className="w-6 h-6 text-[#666]" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1 right-1 min-w-5 h-5 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-white">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 top-12 w-80 sm:w-96 bg-white rounded-2xl border border-[#e2e2e2] shadow-2xl overflow-hidden z-30">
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
                            setActiveTab('settings');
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
              <div className="flex items-center gap-3">
                <div className="hidden sm:block text-right">
                  <p className="text-sm font-bold text-[#1a1a1a]">{user?.firstName} {user?.lastName}</p>
                  <p className="text-xs text-[#999]">{user?.email}</p>
                </div>
                <div className="w-10 h-10 rounded-full bg-gradient-primary flex items-center justify-center text-white shadow-xs">
                  <User className="w-5 h-5" />
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Content Tabs Switcher */}
        <div className="p-6">
          {activeTab === 'overview' && (
            <OverviewTab 
              key={`overview-${realtimeTick}`}
              showBalance={showBalance}
              setShowBalance={setShowBalance}
              setActiveTab={setActiveTab}
            />
          )}
          {activeTab === 'wallet' && (
            <WalletTab 
              balance={defaultBalance} 
              showBalance={showBalance}
              setShowBalance={setShowBalance}
              onVerifyBvn={() => setActiveTab('settings')}
            />
          )}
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

      {/* Floating Real-Time Support Chat */}
      <LiveChatWidget />
    </div>
  );
};

export default Dashboard;
