import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle,
  Landmark,
  RefreshCw,
  Settings,
  ShieldAlert,
  XCircle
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { adminApi } from '@/services/api';

type LoanSettings = {
  enabled: boolean;
  approvalMode: 'automatic' | 'manual';
  autoApprovalMaxNgn: number;
  monthlyInterestRatePercent: number;
  maxLtvPercent: number;
  marginCallLtvPercent: number;
  liquidationLtvPercent: number;
  liquidationFeePercent: number;
  gracePeriodDays: number;
  latePenaltyPercentPerDay: number;
  allowedTenuresDays: number[];
  minLoanNgn: number;
  maxLoanNgn: number;
  maxActiveLoansPerUser: number;
  requireKyc: boolean;
};

type AdminLoanRow = {
  id: string;
  reference: string;
  collateral_symbol: string;
  collateral_amount: number;
  principal_ngn: number;
  total_repayable_ngn: number;
  amount_repaid_ngn: number;
  interest_rate_monthly: number;
  tenure_days: number;
  approval_mode: string;
  status: string;
  due_date?: string | null;
  created_at: string;
  currentCollateralValueNgn: number;
  remainingBalanceNgn: number;
  currentLtvPercent: number;
  healthStatus: 'healthy' | 'margin_call' | 'liquidatable' | 'liquidated';
  isOverdue: boolean;
  user?: {
    first_name?: string;
    last_name?: string;
    email?: string;
    kyc_status?: string;
  };
};

const formatNgn = (v?: number) => `₦${Number(v || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;

const statusClass = (status: string) => {
  switch (status) {
    case 'active':
      return 'border-blue-200 bg-blue-50 text-blue-700';
    case 'pending_approval':
      return 'border-amber-200 bg-amber-50 text-amber-700';
    case 'repaid':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'rejected':
    case 'liquidated':
      return 'border-red-200 bg-red-50 text-red-700';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-600';
  }
};

export const AdminLoansPanel = ({ isSuperAdmin }: { isSuperAdmin: boolean }) => {
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loans, setLoans] = useState<AdminLoanRow[]>([]);
  const [summary, setSummary] = useState({
    totalCount: 0,
    pendingCount: 0,
    activeCount: 0,
    atRiskCount: 0,
    totalActivePrincipalNgn: 0,
    totalOutstandingNgn: 0,
    totalLockedCollateralNgn: 0,
    totalInterestEarnedNgn: 0,
    totalLiquidationFeesNgn: 0,
    repaymentRatePercent: 100
  });
  const [settings, setSettings] = useState<LoanSettings>({
    enabled: true,
    approvalMode: 'automatic',
    autoApprovalMaxNgn: 0,
    monthlyInterestRatePercent: 5,
    maxLtvPercent: 80,
    marginCallLtvPercent: 85,
    liquidationLtvPercent: 92,
    liquidationFeePercent: 2,
    gracePeriodDays: 3,
    latePenaltyPercentPerDay: 0.5,
    allowedTenuresDays: [7, 14, 30, 60, 90],
    minLoanNgn: 10000,
    maxLoanNgn: 5000000,
    maxActiveLoansPerUser: 3,
    requireKyc: false
  });

  // Action dialog state
  const [actionLoan, setActionLoan] = useState<AdminLoanRow | null>(null);
  const [actionType, setActionType] = useState<'approve' | 'reject' | 'liquidate' | null>(null);
  const [actionNote, setActionNote] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  const loadLoans = useCallback(async (filter: string) => {
    try {
      setLoading(true);
      const res = await adminApi.getLoans({ status: filter, limit: 100 });
      if (res.data?.success) {
        setLoans(res.data.loans || []);
        if (res.data.summary) setSummary(res.data.summary);
        if (res.data.settings) setSettings(res.data.settings);
      } else {
        toast.error(res.error || 'Failed to load loans');
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to load loans');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLoans(statusFilter);
  }, [statusFilter, loadLoans]);

  const handleSaveSettings = async () => {
    try {
      setSavingSettings(true);
      const res = await adminApi.updateSettings({
        settings: { loans: settings }
      });
      if (res.data?.success) {
        toast.success('Crypto loan settings saved!');
        if (res.data.settings?.loans) setSettings(res.data.settings.loans);
      } else {
        toast.error(res.error || 'Failed to save loan settings');
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to save loan settings');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleActionConfirm = async () => {
    if (!actionLoan || !actionType) return;
    try {
      setActionSubmitting(true);
      let res;
      if (actionType === 'approve') {
        res = await adminApi.approveLoan(actionLoan.id, actionNote || 'Approved by admin');
      } else if (actionType === 'reject') {
        res = await adminApi.rejectLoan(actionLoan.id, actionNote || 'Rejected by admin');
      } else {
        res = await adminApi.liquidateLoan(actionLoan.id, {
          reason: actionNote || 'Liquidation threshold breached'
        });
      }

      if (res.data?.success) {
        toast.success(res.data.message || `Loan ${actionType}d successfully`);
        setActionLoan(null);
        setActionType(null);
        setActionNote('');
        await loadLoans(statusFilter);
      } else {
        toast.error(res.error || `Failed to ${actionType} loan`);
      }
    } catch (err: any) {
      toast.error(err.message || `Failed to ${actionType} loan`);
    } finally {
      setActionSubmitting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-full min-w-0 overflow-x-hidden">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-lg sm:text-xl font-black">Crypto Loan Desk</h3>
          <p className="text-xs sm:text-sm text-slate-500">
            Configure interest rates, automatic/manual approval, and manage active or pending collateralized loans.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadLoans(statusFilter)} className="gap-1.5 w-full sm:w-auto shrink-0">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh Loans
        </Button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-3.5 sm:p-5">
            <p className="text-xs font-medium text-slate-500 truncate">Pending Approvals</p>
            <p className="mt-1 text-xl sm:text-2xl font-black text-amber-600">{summary.pendingCount}</p>
            <p className="mt-1 text-[11px] sm:text-xs text-slate-400 truncate">Mode: {settings.approvalMode}</p>
          </CardContent>
        </Card>
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-3.5 sm:p-5">
            <p className="text-xs font-medium text-slate-500 truncate">Active Loan Principal</p>
            <p className="mt-1 text-lg sm:text-2xl font-black break-words">{formatNgn(summary.totalActivePrincipalNgn)}</p>
            <p className="mt-1 text-[11px] sm:text-xs text-slate-400">{summary.activeCount} active loan(s)</p>
          </CardContent>
        </Card>
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-3.5 sm:p-5">
            <p className="text-xs font-medium text-slate-500 truncate">Total Locked Collateral</p>
            <p className="mt-1 text-lg sm:text-2xl font-black text-emerald-700 break-words">{formatNgn(summary.totalLockedCollateralNgn)}</p>
            <p className="mt-1 text-[11px] sm:text-xs text-slate-400">Live market valuation</p>
          </CardContent>
        </Card>
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-3.5 sm:p-5">
            <p className="text-xs font-medium text-slate-500 truncate">Margin Call / At Risk</p>
            <p className="mt-1 text-xl sm:text-2xl font-black text-red-600">{summary.atRiskCount}</p>
            <p className="mt-1 text-[11px] sm:text-xs text-slate-400">≥ {settings.marginCallLtvPercent}% LTV</p>
          </CardContent>
        </Card>
        <Card className="col-span-2 xl:col-span-1 min-w-0 overflow-hidden">
          <CardContent className="p-3.5 sm:p-5">
            <p className="text-xs font-medium text-slate-500 truncate">Loan Revenue Earned</p>
            <p className="mt-1 text-lg sm:text-2xl font-black text-emerald-700 break-words">
              {formatNgn(summary.totalInterestEarnedNgn + summary.totalLiquidationFeesNgn)}
            </p>
            <p className="mt-1 text-[11px] sm:text-xs text-slate-400">
              Repayment rate: {summary.repaymentRatePercent}%
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Settings Card */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between space-y-0 p-4 sm:p-6 pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Settings className="h-4 w-4 text-[#ea580c] shrink-0" />
            Loan Policy & Risk Parameters
          </CardTitle>
          <Button
            size="sm"
            disabled={!isSuperAdmin || savingSettings}
            onClick={handleSaveSettings}
            className="w-full sm:w-auto bg-[#ea580c] hover:bg-[#c2410c] text-white"
          >
            {savingSettings ? 'Saving...' : isSuperAdmin ? 'Save Loan Settings' : 'Super Admin Only'}
          </Button>
        </CardHeader>
        <CardContent className="grid gap-4 p-4 sm:p-6 pt-0 sm:pt-0 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label className="text-xs">Approval Mode</Label>
            <Select
              value={settings.approvalMode}
              onValueChange={(val: 'automatic' | 'manual') => setSettings((s) => ({ ...s, approvalMode: val }))}
              disabled={!isSuperAdmin}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="automatic">Automatic (Instant)</SelectItem>
                <SelectItem value="manual">Manual (Admin Review)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Monthly Interest Rate (%)</Label>
            <Input
              type="number"
              min="0"
              max="50"
              step="0.25"
              value={settings.monthlyInterestRatePercent}
              onChange={(e) => setSettings((s) => ({ ...s, monthlyInterestRatePercent: Number(e.target.value) }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Max LTV (%) (up to 80%)</Label>
            <Input
              type="number"
              min="10"
              max="80"
              value={settings.maxLtvPercent}
              onChange={(e) => setSettings((s) => ({ ...s, maxLtvPercent: Number(e.target.value) }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Margin Call / Liquidation LTV (%)</Label>
            <div className="flex gap-2">
              <Input
                type="number"
                min="50"
                max="100"
                value={settings.marginCallLtvPercent}
                onChange={(e) => setSettings((s) => ({ ...s, marginCallLtvPercent: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Margin call LTV %"
              />
              <Input
                type="number"
                min="60"
                max="120"
                value={settings.liquidationLtvPercent}
                onChange={(e) => setSettings((s) => ({ ...s, liquidationLtvPercent: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Liquidation LTV %"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Min / Max Loan (NGN)</Label>
            <div className="flex gap-2">
              <Input
                type="number"
                value={settings.minLoanNgn}
                onChange={(e) => setSettings((s) => ({ ...s, minLoanNgn: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Min Loan NGN"
              />
              <Input
                type="number"
                value={settings.maxLoanNgn}
                onChange={(e) => setSettings((s) => ({ ...s, maxLoanNgn: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Max Loan NGN"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Max Open Loans / User</Label>
            <Input
              type="number"
              min="1"
              max="20"
              value={settings.maxActiveLoansPerUser}
              onChange={(e) => setSettings((s) => ({ ...s, maxActiveLoansPerUser: Number(e.target.value) }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Auto-Approval Cap (NGN, 0 = no cap)</Label>
            <Input
              type="number"
              min="0"
              value={settings.autoApprovalMaxNgn}
              onChange={(e) => setSettings((s) => ({ ...s, autoApprovalMaxNgn: Number(e.target.value) }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Liquidation Fee (%)</Label>
            <Input
              type="number"
              min="0"
              max="25"
              step="0.25"
              value={settings.liquidationFeePercent}
              onChange={(e) => setSettings((s) => ({ ...s, liquidationFeePercent: Number(e.target.value) }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Grace Days / Late Fee (% per day)</Label>
            <div className="flex gap-2">
              <Input
                type="number"
                min="0"
                max="30"
                value={settings.gracePeriodDays}
                onChange={(e) => setSettings((s) => ({ ...s, gracePeriodDays: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Grace Period Days"
              />
              <Input
                type="number"
                min="0"
                max="10"
                step="0.1"
                value={settings.latePenaltyPercentPerDay}
                onChange={(e) => setSettings((s) => ({ ...s, latePenaltyPercentPerDay: Number(e.target.value) }))}
                disabled={!isSuperAdmin}
                title="Late Penalty % per day"
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border px-3 py-2">
            <div>
              <p className="text-xs font-semibold">Loans Enabled</p>
              <p className="text-[11px] text-slate-500">Pause new loans if off</p>
            </div>
            <Switch
              checked={settings.enabled}
              onCheckedChange={(checked) => setSettings((s) => ({ ...s, enabled: checked }))}
              disabled={!isSuperAdmin}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border px-3 py-2">
            <div>
              <p className="text-xs font-semibold">Require KYC</p>
              <p className="text-[11px] text-slate-500">Verified users only</p>
            </div>
            <Switch
              checked={settings.requireKyc}
              onCheckedChange={(checked) => setSettings((s) => ({ ...s, requireKyc: checked }))}
              disabled={!isSuperAdmin}
            />
          </div>
        </CardContent>
      </Card>

      {/* Loans Table */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between p-4 sm:p-6">
          <CardTitle className="flex items-center gap-2 text-base">
            <Landmark className="h-4 w-4 text-[#ea580c] shrink-0" />
            All Crypto Loans
          </CardTitle>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-[180px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="pending_approval">Pending Approval</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="at_risk">At Risk / Margin Call</SelectItem>
              <SelectItem value="repaid">Repaid</SelectItem>
              <SelectItem value="liquidated">Liquidated</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
          <div className="w-full overflow-x-auto">
            <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>Borrower</TableHead>
                <TableHead>Collateral</TableHead>
                <TableHead>Principal / Remaining</TableHead>
                <TableHead>Live LTV</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loans.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-slate-500 py-8">
                    No loans match this filter.
                  </TableCell>
                </TableRow>
              ) : (
                loans.map((loan) => (
                  <TableRow key={loan.id}>
                    <TableCell className="font-mono text-xs font-semibold">
                      {loan.reference}
                      <div className="text-[10px] text-slate-400 font-sans">
                        {loan.interest_rate_monthly}%/mo · {loan.tenure_days}d
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-semibold">
                        {`${loan.user?.first_name || ''} ${loan.user?.last_name || ''}`.trim() || loan.user?.email || 'User'}
                      </div>
                      <div className="text-[11px] text-slate-500">{loan.user?.email}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-semibold">
                        {loan.collateral_amount} {String(loan.collateral_symbol).toUpperCase()}
                      </div>
                      <div className="text-[11px] text-slate-500">{formatNgn(loan.currentCollateralValueNgn)}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-semibold">{formatNgn(loan.principal_ngn)}</div>
                      <div className="text-[11px] text-slate-500">
                        Due: {formatNgn(loan.remainingBalanceNgn)}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {loan.status === 'active' ? (
                        <span
                          className={`inline-flex items-center gap-1 font-bold ${
                            loan.healthStatus === 'liquidatable'
                              ? 'text-red-600'
                              : loan.healthStatus === 'margin_call'
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                          }`}
                        >
                          {loan.healthStatus !== 'healthy' && <AlertTriangle className="h-3.5 w-3.5" />}
                          {loan.currentLtvPercent}%
                        </span>
                      ) : (
                        <span className="text-slate-400">--</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`capitalize text-[10px] ${statusClass(loan.status)}`}>
                        {loan.status.replace('_', ' ')}
                      </Badge>
                      {loan.isOverdue && (
                        <span className="ml-1 text-[10px] font-bold text-red-600">OVERDUE</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1.5">
                        {loan.status === 'pending_approval' && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                              onClick={() => {
                                setActionLoan(loan);
                                setActionType('approve');
                                setActionNote('');
                              }}
                            >
                              <CheckCircle className="h-3.5 w-3.5 mr-1" />
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs text-red-700 border-red-200 hover:bg-red-50"
                              onClick={() => {
                                setActionLoan(loan);
                                setActionType('reject');
                                setActionNote('');
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5 mr-1" />
                              Reject
                            </Button>
                          </>
                        )}
                        {loan.status === 'active' && loan.healthStatus === 'liquidatable' && (
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            onClick={() => {
                              setActionLoan(loan);
                              setActionType('liquidate');
                              setActionNote(loan.isOverdue ? 'Loan overdue' : 'Liquidation LTV breached');
                            }}
                          >
                            <ShieldAlert className="h-3.5 w-3.5 mr-1" />
                            Liquidate
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          </div>
        </CardContent>
      </Card>

      {/* Confirm Action Dialog */}
      <Dialog open={Boolean(actionLoan && actionType)} onOpenChange={(open) => !open && setActionLoan(null)}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle className="capitalize">
              {actionType} Loan {actionLoan?.reference}
            </DialogTitle>
            <DialogDescription>
              {actionType === 'approve' &&
                `This will disburse ${formatNgn(actionLoan?.principal_ngn)} to the borrower's Naira wallet.`}
              {actionType === 'reject' &&
                `This will reject the request and unlock ${actionLoan?.collateral_amount} ${String(actionLoan?.collateral_symbol || '').toUpperCase()} back to the borrower.`}
              {actionType === 'liquidate' &&
                `This will permanently seize ${actionLoan?.collateral_amount} ${String(actionLoan?.collateral_symbol || '').toUpperCase()} collateral to settle the loan.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-xs">Note / Reason</Label>
            <Textarea
              value={actionNote}
              onChange={(e) => setActionNote(e.target.value)}
              placeholder="Optional note for audit trail and borrower notification..."
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionLoan(null)}>Cancel</Button>
            <Button
              variant={actionType === 'approve' ? 'default' : 'destructive'}
              disabled={actionSubmitting}
              onClick={handleActionConfirm}
            >
              {actionSubmitting ? 'Processing...' : `Confirm ${actionType}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
