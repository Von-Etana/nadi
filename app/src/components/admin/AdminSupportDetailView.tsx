import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  Bot,
  Headphones,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  User as UserIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { adminApi } from '@/services/api';
import { supabase } from '@/lib/supabase';

export interface SupportTicketDetail {
  id: string;
  user_id?: string;
  reference: string;
  subject: string;
  message: string;
  category: string;
  priority: string;
  status: string;
  assigned_to?: string | null;
  assigned_to_label?: string | null;
  assigned_to_email?: string | null;
  admin_notes?: string | null;
  replies?: Array<{
    id?: string;
    authorId?: string;
    authorName?: string;
    authorType?: string;
    message?: string;
    createdAt?: string;
  }>;
  created_at: string;
  updated_at: string;
  user?: {
    id?: string;
    first_name?: string;
    last_name?: string;
    email?: string;
    phone?: string;
  };
}

export interface StaffMember {
  id: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  role?: string;
}

interface AdminSupportDetailViewProps {
  ticket: SupportTicketDetail;
  currentAdmin: { id?: string; email?: string; firstName?: string; lastName?: string } | null;
  staffMembers: StaffMember[];
  onBack: () => void;
  onTicketUpdated: (ticket: SupportTicketDetail) => void;
  onOpenCustomerProfile?: (userId: string) => void;
  onRefreshAll: () => Promise<void> | void;
}

const formatDate = (value?: string) => {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-NG', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
};

const statusClass = (status?: string) => {
  switch (status) {
    case 'resolved':
    case 'closed':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'open':
    case 'in_progress':
    case 'waiting_customer':
      return 'border-amber-200 bg-amber-50 text-amber-700';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700';
  }
};

const priorityClass = (priority?: string) => {
  if (priority === 'urgent' || priority === 'high') return 'border-red-200 bg-red-50 text-red-700';
  if (priority === 'normal') return 'border-blue-200 bg-blue-50 text-blue-700';
  return 'border-slate-200 bg-slate-50 text-slate-700';
};

const displayStaffName = (s: StaffMember) => {
  const name = `${s.first_name || ''} ${s.last_name || ''}`.trim();
  return name ? `${name} (${s.email || s.role})` : s.email || s.id;
};

export const AdminSupportDetailView = ({
  ticket,
  currentAdmin,
  staffMembers,
  onBack,
  onTicketUpdated,
  onOpenCustomerProfile,
  onRefreshAll
}: AdminSupportDetailViewProps) => {
  const [replyText, setReplyText] = useState('');
  const [adminNotes, setAdminNotes] = useState(ticket.admin_notes || '');
  const [transferStaffId, setTransferStaffId] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [notifyCustomerOnTransfer, setNotifyCustomerOnTransfer] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setAdminNotes(ticket.admin_notes || '');
  }, [ticket.id, ticket.admin_notes]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [ticket.replies?.length]);

  // Live updates via Supabase Realtime on this specific ticket
  useEffect(() => {
    if (!ticket.id) return;
    const channel = supabase
      .channel(`admin-ticket-live-${ticket.id}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'support_tickets', filter: `id=eq.${ticket.id}` },
        (payload: any) => {
          if (payload.new) {
            onTicketUpdated({
              ...ticket,
              ...payload.new,
              user: ticket.user
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [ticket.id]);

  const customerName =
    `${ticket.user?.first_name || ''} ${ticket.user?.last_name || ''}`.trim() ||
    ticket.user?.email ||
    ticket.user?.phone ||
    'Customer';

  const ownerDisplay = ticket.assigned_to_label || ticket.assigned_to_email || ticket.assigned_to || 'Unassigned';
  const isLiveChat = ticket.category === 'chat';

  const handleUpdate = async (updates: { status?: string; priority?: string; assignedTo?: string; adminNotes?: string }) => {
    try {
      setSubmitting(true);
      const res = await adminApi.updateSupportTicket(ticket.id, updates);
      if (res.error || !res.data?.success) {
        throw new Error(res.error || res.data?.message || 'Failed to update ticket');
      }
      if (res.data.ticket) {
        onTicketUpdated(res.data.ticket);
      }
      toast.success('Support ticket updated');
      await onRefreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update ticket');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendReply = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!replyText.trim()) return;
    try {
      setSubmitting(true);
      const res = await adminApi.replySupportTicket(ticket.id, {
        message: replyText.trim(),
        status: isLiveChat ? 'open' : 'waiting_customer',
        assignedTo: ticket.assigned_to || currentAdmin?.email || currentAdmin?.id
      });
      if (res.error || !res.data?.success) {
        throw new Error(res.error || res.data?.message || 'Failed to send reply');
      }
      if (res.data.ticket) {
        onTicketUpdated({ ...ticket, ...res.data.ticket, user: res.data.ticket.user || ticket.user });
      }
      setReplyText('');
      toast.success('Reply sent to customer');
      await onRefreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send reply');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransfer = async () => {
    if (!transferStaffId) {
      toast.error('Select a staff member to transfer to');
      return;
    }
    try {
      setTransferring(true);
      const res = await adminApi.transferSupportTicket(ticket.id, {
        staffId: transferStaffId,
        note: transferNote.trim() || undefined,
        notifyCustomer: notifyCustomerOnTransfer
      });
      if (res.error || !res.data?.success) {
        throw new Error(res.error || res.data?.message || 'Failed to transfer conversation');
      }
      if (res.data.ticket) {
        onTicketUpdated(res.data.ticket);
      }
      setTransferStaffId('');
      setTransferNote('');
      toast.success(res.data.message || 'Transferred to staff member');
      await onRefreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to transfer conversation');
    } finally {
      setTransferring(false);
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshAll();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5 max-w-full min-w-0 overflow-x-hidden">
      {/* Top Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 sm:flex-row sm:items-center sm:justify-between min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
          <Button variant="outline" size="sm" onClick={onBack} className="w-fit shrink-0">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Back to Support
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-black text-slate-900 truncate">{ticket.subject}</h3>
              <Badge variant="outline" className="border-orange-200 bg-orange-50 text-[#ea580c] text-[11px]">
                {isLiveChat ? 'Live Helpdesk Chat' : ticket.category}
              </Badge>
              <Badge className={statusClass(ticket.status)}>{ticket.status.replaceAll('_', ' ')}</Badge>
              <Badge className={priorityClass(ticket.priority)}>{ticket.priority}</Badge>
            </div>
            <p className="text-xs text-slate-500 mt-1 truncate">
              Ref: <span className="font-mono font-semibold text-slate-700">{ticket.reference}</span> · Customer: <strong className="text-slate-700">{customerName}</strong> · Owner: <strong className="text-slate-700">{ownerDisplay}</strong>
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={handleManualRefresh} disabled={refreshing} className="w-full sm:w-auto shrink-0">
          <RefreshCw className={`h-4 w-4 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh Chat
        </Button>
      </div>

      {/* Main Full-Width Layout */}
      <div className="grid gap-4 lg:grid-cols-[1.65fr_1fr] items-start">
        {/* Left: Full Conversation Thread */}
        <Card className="min-w-0 overflow-hidden flex flex-col">
          <CardHeader className="border-b border-slate-100 bg-slate-50/70 p-4 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
              <MessageSquare className="h-4 w-4 text-[#ea580c]" />
              {isLiveChat ? 'Live Conversation' : 'Ticket Thread'}
            </CardTitle>
            <span className="text-xs text-slate-500">{(ticket.replies || []).length} message(s)</span>
          </CardHeader>

          <CardContent className="p-0 flex flex-col">
            {/* Initial Ticket Description (if not boilerplate live chat init) */}
            {ticket.message && ticket.message !== 'Live chat session initialized' && (
              <div className="border-b border-slate-100 bg-amber-50/40 px-4 py-3 text-xs sm:text-sm text-slate-700">
                <span className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Initial Message</span>
                <p className="whitespace-pre-wrap">{ticket.message}</p>
              </div>
            )}

            {/* Chat Messages Stream */}
            <div className="min-h-[320px] max-h-[58vh] overflow-y-auto p-4 space-y-3 bg-slate-50/40">
              {(ticket.replies || []).length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  No replies yet. Send a message below to respond to the customer.
                </div>
              ) : (
                (ticket.replies || []).map((reply, index) => {
                  const isCustomer = reply.authorType === 'customer';
                  const isAgent = reply.authorType === 'agent';
                  return (
                    <div
                      key={reply.id || `${reply.createdAt}-${index}`}
                      className={`flex items-start gap-2.5 ${isCustomer ? 'flex-row' : 'flex-row-reverse'}`}
                    >
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-white ${
                          isCustomer ? 'bg-slate-700' : isAgent ? 'bg-amber-600' : 'bg-[#ea580c]'
                        }`}
                      >
                        {isCustomer ? <UserIcon className="h-4 w-4" /> : isAgent ? <Bot className="h-4 w-4" /> : <Headphones className="h-4 w-4" />}
                      </div>
                      <div
                        className={`max-w-[82%] sm:max-w-[75%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm shadow-2xs ${
                          isCustomer
                            ? 'bg-white border border-slate-200 text-slate-800 rounded-tl-none'
                            : isAgent
                              ? 'bg-amber-50 border border-amber-200 text-amber-950 rounded-tr-none'
                              : 'bg-[#ea580c] text-white rounded-tr-none'
                        }`}
                      >
                        <div className={`flex items-center justify-between gap-3 mb-1 text-[10px] font-semibold ${isCustomer ? 'text-slate-500' : isAgent ? 'text-amber-700' : 'text-orange-100'}`}>
                          <span className="truncate">{(reply.authorName || (isCustomer ? customerName : 'Kerma Support')).replace(/\bNadi\b/gi, 'Kerma')}</span>
                          <span className="shrink-0">{formatDate(reply.createdAt)}</span>
                        </div>
                        <p className="leading-relaxed whitespace-pre-wrap break-words">
                          {(reply.message || '').replace(/\bNadi Digital Service\b/gi, 'Kerma').replace(/\bNadi\b/g, 'Kerma')}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Reply Composer */}
            <form onSubmit={handleSendReply} className="border-t border-slate-200 bg-white p-3 sm:p-4 space-y-2.5">
              <Textarea
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    void handleSendReply();
                  }
                }}
                placeholder="Type your reply to the customer... (Ctrl+Enter to send)"
                rows={3}
                disabled={submitting}
                className="resize-none text-sm"
              />
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <span className="text-[11px] text-slate-400">
                  Replies appear immediately in the customer&apos;s Kerma Live Helpdesk widget.
                </span>
                <Button
                  type="submit"
                  disabled={submitting || !replyText.trim()}
                  className="w-full sm:w-auto bg-[#ea580c] hover:bg-[#c2410c] text-white"
                >
                  {submitting ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}
                  Send Reply
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Right: Staff Assignment, Transfer, Status & Customer Info */}
        <div className="space-y-4 min-w-0">
          {/* Assignment & Transfer to Another Staff */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
                <ArrowRightLeft className="h-4 w-4 text-[#ea580c]" />
                Staff Ownership & Transfer
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2 space-y-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500">Current Owner</p>
                  <p className="text-sm font-bold text-slate-900 truncate">{ownerDisplay}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => handleUpdate({ assignedTo: currentAdmin?.email || currentAdmin?.id, adminNotes })}
                  className="shrink-0"
                >
                  <ShieldCheck className="h-3.5 w-3.5 mr-1" />
                  Assign to Me
                </Button>
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2.5">
                <Label className="text-xs font-semibold">Transfer to Another Staff Member</Label>
                <Select value={transferStaffId} onValueChange={setTransferStaffId}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select staff member..." />
                  </SelectTrigger>
                  <SelectContent>
                    {staffMembers.length === 0 ? (
                      <SelectItem value="none" disabled>No other staff accounts found</SelectItem>
                    ) : (
                      staffMembers.map((staff) => (
                        <SelectItem key={staff.id} value={staff.id}>
                          {displayStaffName(staff)}
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
                <Textarea
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder="Optional handoff note for the receiving staff..."
                  rows={2}
                  className="text-xs"
                />
                {isLiveChat && (
                  <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                    <span className="text-xs text-slate-600">Notify customer in chat</span>
                    <Switch checked={notifyCustomerOnTransfer} onCheckedChange={setNotifyCustomerOnTransfer} />
                  </div>
                )}
                <Button
                  type="button"
                  disabled={transferring || !transferStaffId || transferStaffId === 'none'}
                  onClick={handleTransfer}
                  className="w-full bg-slate-900 hover:bg-slate-800 text-white"
                >
                  {transferring ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <ArrowRightLeft className="h-4 w-4 mr-1.5" />}
                  Transfer to Selected Staff
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Ticket Status & Priority */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-sm sm:text-base">Status & Internal Notes</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Status</Label>
                  <Select value={ticket.status} onValueChange={(status) => handleUpdate({ status })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">Open</SelectItem>
                      <SelectItem value="in_progress">In progress</SelectItem>
                      <SelectItem value="waiting_customer">Waiting customer</SelectItem>
                      <SelectItem value="resolved">Resolved</SelectItem>
                      <SelectItem value="closed">Closed</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Priority</Label>
                  <Select value={ticket.priority} onValueChange={(priority) => handleUpdate({ priority })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="normal">Normal</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="urgent">Urgent</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Internal Staff Notes (not visible to customer)</Label>
                <Textarea
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  placeholder="Add internal investigation or handoff notes..."
                  rows={3}
                  className="text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => handleUpdate({ adminNotes })}
                  className="w-full"
                >
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Save Internal Notes
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Customer Quick Card */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-sm sm:text-base">Customer Info</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2 space-y-2 text-xs">
              <p className="font-bold text-sm text-slate-900">{customerName}</p>
              {ticket.user?.email && (
                <p className="flex items-center gap-2 text-slate-600 break-all">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  {ticket.user.email}
                </p>
              )}
              {ticket.user?.phone && (
                <p className="flex items-center gap-2 text-slate-600">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  {ticket.user.phone}
                </p>
              )}
              {onOpenCustomerProfile && (ticket.user_id || ticket.user?.id) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenCustomerProfile(String(ticket.user_id || ticket.user?.id))}
                  className="w-full mt-2"
                >
                  Open Customer Profile & Wallet
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
