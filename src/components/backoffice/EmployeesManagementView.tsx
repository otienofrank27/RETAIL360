import React, { useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { formatMoney, toMinorUnits } from '../../../shared/money.ts';
import { canManageRoleAssignment, ROLE_LABELS, TENANT_ROLES } from '../../../shared/permissions.ts';
import type {
  BranchRecord,
  CashierAccountStatus,
  PermissionKey,
  SaleRecord,
  StaffCredentialRecord,
  TenantRecord,
  TenantRole,
} from '../../../shared/types.ts';
import {
  createCashierAccount,
  fetchCashierActivity,
  resetCashierAccess,
  setCashierAccountStatus,
  updateCashierAccount,
  type CashierActivityDetailResponse,
} from '../../lib/dataService.ts';
import {
  btnDangerClass,
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  inputClass,
  labelClass,
  Modal,
  Panel,
} from '../UiPrimitives.tsx';

interface EmployeesManagementViewProps {
  tenant: TenantRecord;
  actorRole: TenantRole;
  staff: StaffCredentialRecord[];
  branches: BranchRecord[];
  sales: SaleRecord[];
  onRefresh: () => Promise<void>;
}

const STATUS_BADGE: Record<CashierAccountStatus, { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/50 dark:border-emerald-800' },
  invited: { label: 'Invited', cls: 'text-sky-700 bg-sky-50 border-sky-200 dark:text-sky-300 dark:bg-sky-950/50 dark:border-sky-800' },
  suspended: { label: 'Suspended', cls: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/50 dark:border-amber-800' },
  deactivated: { label: 'Deactivated', cls: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/50 dark:border-rose-800' },
};

const EXTRA_CASHIER_PERMS: Array<{ key: PermissionKey; label: string }> = [
  { key: 'sales.reprint', label: 'Reprint receipts' },
  { key: 'customers.manage', label: 'Create/edit customers' },
  { key: 'products.view_cost', label: 'View cost prices' },
];

export function EmployeesManagementView({
  tenant,
  actorRole,
  staff,
  branches,
  sales,
  onRefresh,
}: EmployeesManagementViewProps) {
  const [branchFilter, setBranchFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | CashierAccountStatus>('all');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add Cashier Modal
  const [addOpen, setAddOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [branchId, setBranchId] = useState(branches[0]?.id || '');
  const [role, setRole] = useState<TenantRole>('cashier');
  const [onboardingMode, setOnboardingMode] = useState<'invite' | 'temp_password'>('invite');
  const [pin, setPin] = useState('');
  const [maxDiscountPct, setMaxDiscountPct] = useState('5');
  const [maxRefundStr, setMaxRefundStr] = useState('0');
  const [savingAdd, setSavingAdd] = useState(false);

  // One-time credential handoff modal
  const [handoff, setHandoff] = useState<{
    title: string;
    name: string;
    email: string;
    emailSent: boolean;
    emailNote?: string;
    inviteLink?: string;
    tempPassword?: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<'link' | 'pw' | null>(null);

  // Edit Modal
  const [editing, setEditing] = useState<StaffCredentialRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editBranchId, setEditBranchId] = useState('');
  const [editRole, setEditRole] = useState<TenantRole>('cashier');
  const [editMaxDisc, setEditMaxDisc] = useState('5');
  const [editMaxRefund, setEditMaxRefund] = useState('0');
  const [editPerms, setEditPerms] = useState<PermissionKey[]>([]);
  const [editPin, setEditPin] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Activity Drawer / Modal
  const [activityDetail, setActivityDetail] = useState<CashierActivityDetailResponse | null>(null);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const canManage = actorRole === 'owner' || actorRole === 'business_admin';
  const assignableRoles = TENANT_ROLES.filter((r) => canManageRoleAssignment(actorRole, r));
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || '—';

  const filteredStaff = useMemo(() => {
    return staff.filter((s) => {
      const status = (s.accountStatus || (s.active ? 'active' : 'deactivated')) as CashierAccountStatus;
      if (branchFilter !== 'all' && s.branchId !== branchFilter) return false;
      if (statusFilter !== 'all' && status !== statusFilter) return false;
      return true;
    });
  }, [staff, branchFilter, statusFilter]);

  const salesByStaff = useMemo(() => {
    const map = new Map<string, { count: number; totalCents: number }>();
    for (const s of sales) {
      const cur = map.get(s.cashierStaffId) || { count: 0, totalCents: 0 };
      cur.count += 1;
      cur.totalCents += s.totalCents;
      map.set(s.cashierStaffId, cur);
    }
    return map;
  }, [sales]);

  const resetAddForm = () => {
    setFullName('');
    setEmail('');
    setPhone('');
    setEmployeeCode(`EMP-${String(staff.length + 1).padStart(3, '0')}`);
    setBranchId(branches[0]?.id || '');
    setRole('cashier');
    setOnboardingMode('invite');
    setPin('');
    setMaxDiscountPct('5');
    setMaxRefundStr('0');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAdd(true);
    setFeedback(null);
    try {
      const res = await createCashierAccount(tenant.id, {
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        employeeCode: employeeCode.trim(),
        branchId,
        role,
        onboardingMode,
        pin: pin.trim() || undefined,
        maxDiscountPct: Math.max(0, Math.min(100, Number(maxDiscountPct) || 0)),
        maxRefundCents: Math.max(0, toMinorUnits(maxRefundStr || '0')),
      });
      setAddOpen(false);
      setHandoff({
        title: onboardingMode === 'invite' ? 'Cashier Invitation Ready' : 'Temporary Credentials Issued',
        name: res.staff.fullName,
        email: res.staff.email || email.trim(),
        emailSent: res.emailSent,
        emailNote: res.emailNote,
        inviteLink: res.inviteLink,
        tempPassword: res.tempPassword,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to add cashier.' });
    } finally {
      setSavingAdd(false);
    }
  };

  const openEdit = (s: StaffCredentialRecord) => {
    setEditing(s);
    setEditName(s.fullName);
    setEditPhone(s.phone || '');
    setEditBranchId(s.branchId);
    setEditRole(s.role);
    setEditMaxDisc(String(s.maxDiscountPct));
    setEditMaxRefund((s.maxRefundCents / 100).toFixed(2));
    setEditPerms(s.customPermissions || []);
    setEditPin('');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSavingEdit(true);
    setFeedback(null);
    try {
      await updateCashierAccount(tenant.id, editing.id, {
        fullName: editName.trim(),
        phone: editPhone.trim() || null,
        branchId: editBranchId,
        role: editRole,
        maxDiscountPct: Math.max(0, Math.min(100, Number(editMaxDisc) || 0)),
        maxRefundCents: Math.max(0, toMinorUnits(editMaxRefund || '0')),
        customPermissions: editPerms,
        pin: editPin.trim() || undefined,
      });
      setEditing(null);
      setFeedback({ tone: 'ok', text: `Updated ${editName.trim()}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to update staff profile.' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleStatusChange = async (s: StaffCredentialRecord, next: 'active' | 'suspended' | 'deactivated') => {
    setBusyId(s.id);
    setFeedback(null);
    try {
      await setCashierAccountStatus(tenant.id, s.id, next);
      setFeedback({ tone: 'ok', text: `${s.fullName} marked ${next}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Status update failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleResetAccess = async (s: StaffCredentialRecord, mode: 'invite' | 'temp_password') => {
    setBusyId(s.id);
    setFeedback(null);
    try {
      const res = await resetCashierAccess(tenant.id, s.id, mode);
      setHandoff({
        title: mode === 'invite' ? 'Fresh Password-Setup Invite' : 'New Temporary Password Issued',
        name: s.fullName,
        email: s.email || '',
        emailSent: res.emailSent,
        emailNote: res.emailNote,
        inviteLink: res.inviteLink,
        tempPassword: res.tempPassword,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to reset access.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleViewActivity = async (s: StaffCredentialRecord) => {
    setLoadingActivity(true);
    setFeedback(null);
    try {
      const detail = await fetchCashierActivity(tenant.id, s.id);
      setActivityDetail(detail);
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to load activity.' });
    } finally {
      setLoadingActivity(false);
    }
  };

  const copyText = async (value: string, key: 'link' | 'pw') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setFeedback({ tone: 'warn', text: 'Clipboard unavailable — copy manually.' });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#14263D] dark:text-slate-100">Staff & Cashier Management</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Create independent cashier accounts with email invitations or temporary passwords, manage branch access, and monitor performance.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => {
              resetAddForm();
              setAddOpen(true);
            }}
            className={btnPrimaryClass}
          >
            <UserPlus className="w-3.5 h-3.5" />
            Add Cashier / Staff
          </button>
        )}
      </div>

      {!canManage && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          Only the Business Owner or Administrator can create, edit, suspend, or reset staff accounts.
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-start justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
              : feedback.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <Panel
        title={`Registered Staff (${filteredStaff.length})`}
        subtitle="Unique email addresses and employee IDs are enforced per business. Passwords and PINs are never stored in plaintext."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2.5 py-1.5 text-xs"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
            >
              <option value="all">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <select
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2.5 py-1.5 text-xs"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | CashierAccountStatus)}
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="invited">Invited</option>
              <option value="suspended">Suspended</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>
        }
      >
        {filteredStaff.length === 0 ? (
          <EmptyState
            title="No cashiers or employees found"
            description="Add a cashier with their own login account so every sale, shift, refund, and drawer event is tracked individually."
            action={
              canManage ? (
                <button
                  type="button"
                  onClick={() => {
                    resetAddForm();
                    setAddOpen(true);
                  }}
                  className={btnPrimaryClass}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add First Cashier
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Employee</th>
                  <th className="py-3 px-3 font-medium">Role</th>
                  <th className="py-3 px-3 font-medium">Branch</th>
                  <th className="py-3 px-3 font-medium">Account</th>
                  <th className="py-3 px-3 font-medium text-right">Sales</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStaff.map((s) => {
                  const status = (s.accountStatus || (s.active ? 'active' : 'deactivated')) as CashierAccountStatus;
                  const badge = STATUS_BADGE[status] || STATUS_BADGE.active;
                  const perf = salesByStaff.get(s.id) || { count: 0, totalCents: 0 };
                  const canEditTarget = canManage && canManageRoleAssignment(actorRole, s.role);
                  return (
                    <tr key={s.id} className="align-middle">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-[#14263D] dark:text-slate-100">{s.fullName}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {s.employeeCode}
                          {s.email ? ` · ${s.email}` : ''}
                        </p>
                        {s.phone && <p className="text-[11px] text-slate-400">{s.phone}</p>}
                      </td>
                      <td className="py-3 px-3">
                        <span className="font-medium">{ROLE_LABELS[s.role] || s.role}</span>
                        <p className="text-[10px] text-slate-400">
                          Disc ≤ {s.maxDiscountPct}% · Refund ≤ {formatMoney(s.maxRefundCents, tenant.currency)}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">{branchName(s.branchId)}</td>
                      <td className="py-3 px-3 space-y-1">
                        <span className={`inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full border ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {s.mustChangePassword && status === 'active' && (
                          <p className="text-[10px] text-amber-600 dark:text-amber-400">Password setup pending</p>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <p className="font-semibold">{formatMoney(perf.totalCents, tenant.currency)}</p>
                        <p className="text-[10px] text-slate-400">{perf.count} txns</p>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => void handleViewActivity(s)}
                            disabled={loadingActivity}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                            title="Activity & performance"
                          >
                            <Activity className="w-3.5 h-3.5" />
                          </button>
                          {canEditTarget && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEdit(s)}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                                title="Edit details, branch & permissions"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              {s.email && (
                                <button
                                  type="button"
                                  disabled={busyId === s.id}
                                  onClick={() => void handleResetAccess(s, s.userId ? 'temp_password' : 'invite')}
                                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                                  title="Reset access / resend invite"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {status === 'active' ? (
                                <button
                                  type="button"
                                  disabled={busyId === s.id}
                                  onClick={() => void handleStatusChange(s, 'suspended')}
                                  className="p-1.5 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/30"
                                  title="Suspend account"
                                >
                                  <Ban className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyId === s.id}
                                  onClick={() => void handleStatusChange(s, 'active')}
                                  className="p-1.5 rounded-lg border border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/30"
                                  title="Reactivate account"
                                >
                                  <UserCheck className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Add Cashier / Staff Modal */}
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add Cashier / Staff Account"
        subtitle="Creates an independent login account linked strictly to the assigned branch and role."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Full Name</label>
              <input required minLength={2} className={inputClass} value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Wanjiku Kamau" />
            </div>
            <div>
              <label className={labelClass}>Employee ID</label>
              <input required minLength={2} className={`${inputClass} font-mono uppercase`} value={employeeCode} onChange={(e) => setEmployeeCode(e.target.value.toUpperCase())} placeholder="CSH-001" />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Email Address (Unique Login)</label>
              <input required type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="cashier@yourstore.com" />
            </div>
            <div>
              <label className={labelClass}>Phone Number</label>
              <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+2547..." />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Assigned Branch</label>
              <select required className={inputClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Role</label>
              <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value as TenantRole)}>
                {assignableRoles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className={labelClass}>Onboarding Method</label>
            <div className="grid sm:grid-cols-2 gap-2.5 mt-1">
              <button
                type="button"
                onClick={() => setOnboardingMode('invite')}
                className={`text-left rounded-lg border p-3 text-xs transition-colors ${
                  onboardingMode === 'invite'
                    ? 'border-[#E87935] bg-orange-50/70 dark:bg-orange-950/20'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <p className="font-semibold text-[#14263D] dark:text-slate-100">Email Invite Link</p>
                <p className="text-[11px] text-slate-500 mt-0.5">Cashier opens link and sets their own password.</p>
              </button>
              <button
                type="button"
                onClick={() => setOnboardingMode('temp_password')}
                className={`text-left rounded-lg border p-3 text-xs transition-colors ${
                  onboardingMode === 'temp_password'
                    ? 'border-[#E87935] bg-orange-50/70 dark:bg-orange-950/20'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <p className="font-semibold text-[#14263D] dark:text-slate-100">Temporary Password</p>
                <p className="text-[11px] text-slate-500 mt-0.5">One-time password; forced change on first login.</p>
              </button>
            </div>
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <label className={labelClass}>Max Discount (%)</label>
              <input type="number" min={0} max={100} className={inputClass} value={maxDiscountPct} onChange={(e) => setMaxDiscountPct(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Max Refund ({tenant.currency})</label>
              <input type="number" min={0} step="0.01" className={inputClass} value={maxRefundStr} onChange={(e) => setMaxRefundStr(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>POS PIN (Optional)</label>
              <input type="password" inputMode="numeric" pattern="\d{4,6}" maxLength={6} className={`${inputClass} font-mono`} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="4–6 digits" />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAddOpen(false)} className={btnSecondaryClass}>
              Cancel
            </button>
            <button type="submit" disabled={savingAdd} className={btnPrimaryClass}>
              {savingAdd ? 'Creating Account...' : onboardingMode === 'invite' ? 'Send Invitation' : 'Create & Issue Temp Password'}
            </button>
          </div>
        </form>
      </Modal>

      {/* One-time Invite / Temporary Password Handoff */}
      {handoff && (
        <Modal
          open={true}
          onClose={() => setHandoff(null)}
          title={handoff.title}
          subtitle={`For ${handoff.name} (${handoff.email})`}
        >
          <div className="space-y-4 text-xs">
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 p-3 text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {handoff.emailSent
                  ? 'Delivered to the employee’s email address via Resend.'
                  : handoff.emailNote || 'Share these one-time onboarding details securely.'}
              </span>
            </div>

            {handoff.inviteLink && (
              <div>
                <label className={labelClass}>One-Time Invitation Link (expires in 48 hours)</label>
                <div className="flex gap-2">
                  <input readOnly value={handoff.inviteLink} className={`${inputClass} font-mono text-[11px]`} />
                  <button type="button" onClick={() => void copyText(handoff.inviteLink!, 'link')} className={btnSecondaryClass}>
                    {copiedKey === 'link' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            )}

            {handoff.tempPassword && (
              <div>
                <label className={labelClass}>Temporary Password (shown once only)</label>
                <div className="flex gap-2">
                  <input readOnly value={handoff.tempPassword} className={`${inputClass} font-mono font-bold text-[#E87935]`} />
                  <button type="button" onClick={() => void copyText(handoff.tempPassword!, 'pw')} className={btnSecondaryClass}>
                    {copiedKey === 'pw' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5">
                  This password is never stored in plaintext. The cashier must set their own password immediately after signing in.
                </p>
              </div>
            )}

            <div className="flex justify-end">
              <button type="button" onClick={() => setHandoff(null)} className={btnPrimaryClass}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Edit Staff Modal */}
      {editing && (
        <Modal
          open={true}
          onClose={() => setEditing(null)}
          title={`Edit ${editing.fullName}`}
          subtitle={`${editing.employeeCode} · ${editing.email || 'POS profile'}`}
        >
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Full Name</label>
                <input required className={inputClass} value={editName} onChange={(e) => setEditName(e.target.value)} />
              </div>
              <div>
                <label className={labelClass}>Phone</label>
                <input className={inputClass} value={editPhone} onChange={(e) => setEditPhone(e.target.value)} />
              </div>
              <div>
                <label className={labelClass}>Assigned Branch</label>
                <select className={inputClass} value={editBranchId} onChange={(e) => setEditBranchId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>Role</label>
                <select className={inputClass} value={editRole} onChange={(e) => setEditRole(e.target.value as TenantRole)}>
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>Max Discount (%)</label>
                <input type="number" min={0} max={100} className={inputClass} value={editMaxDisc} onChange={(e) => setEditMaxDisc(e.target.value)} />
              </div>
              <div>
                <label className={labelClass}>Max Refund ({tenant.currency})</label>
                <input type="number" min={0} step="0.01" className={inputClass} value={editMaxRefund} onChange={(e) => setEditMaxRefund(e.target.value)} />
              </div>
            </div>

            {editRole === 'cashier' && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                <p className={labelClass}>Optional Extra Permissions</p>
                <div className="flex flex-wrap gap-3 text-xs">
                  {EXTRA_CASHIER_PERMS.map((perm) => (
                    <label key={perm.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editPerms.includes(perm.key)}
                        onChange={(e) =>
                          setEditPerms((prev) =>
                            e.target.checked ? [...prev, perm.key] : prev.filter((k) => k !== perm.key),
                          )
                        }
                      />
                      {perm.label}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className={labelClass}>Reset POS Quick-Switch PIN (Optional)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                className={`${inputClass} font-mono`}
                value={editPin}
                onChange={(e) => setEditPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Leave blank to keep existing PIN"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const target = editing;
                  setEditing(null);
                  void handleStatusChange(target, 'deactivated');
                }}
                className={btnDangerClass}
              >
                Deactivate Account
              </button>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditing(null)} className={btnSecondaryClass}>
                  Cancel
                </button>
                <button type="submit" disabled={savingEdit} className={btnPrimaryClass}>
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>
          </form>
        </Modal>
      )}

      {/* Activity & Performance Modal */}
      {activityDetail && (
        <Modal
          open={true}
          onClose={() => setActivityDetail(null)}
          title={`${activityDetail.staff.fullName} — Activity & Performance`}
          subtitle={`${activityDetail.staff.employeeCode} · ${ROLE_LABELS[activityDetail.staff.role]}`}
        >
          <div className="space-y-4 text-xs max-h-[70vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <p className="text-[10px] text-slate-500 uppercase">Total Sales</p>
                <p className="font-mono font-semibold text-sm mt-0.5">
                  {formatMoney(activityDetail.stats.totalSalesCents, tenant.currency)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <p className="text-[10px] text-slate-500 uppercase">Transactions</p>
                <p className="font-mono font-semibold text-sm mt-0.5">{activityDetail.stats.transactionCount}</p>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <p className="text-[10px] text-slate-500 uppercase">Discounts</p>
                <p className="font-mono font-semibold text-sm mt-0.5">
                  {formatMoney(activityDetail.stats.totalDiscountsCents, tenant.currency)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                <p className="text-[10px] text-slate-500 uppercase">Refunds</p>
                <p className="font-mono font-semibold text-sm mt-0.5 text-rose-600 dark:text-rose-400">
                  {formatMoney(activityDetail.stats.totalRefundsCents, tenant.currency)}
                </p>
              </div>
            </div>

            <div>
              <h4 className="font-semibold text-[#14263D] dark:text-slate-100 mb-2">Recent Activity Log</h4>
              {activityDetail.activity.length === 0 ? (
                <p className="text-slate-500">No recorded events yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {activityDetail.activity.slice(0, 25).map((evt) => (
                    <div key={evt.id} className="px-3 py-2 flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-[#14263D] dark:text-slate-200">{evt.summary}</p>
                        <p className="text-[10px] text-slate-400 font-mono">
                          {evt.eventType} {evt.referenceId ? `· Ref: ${evt.referenceId}` : ''}
                        </p>
                      </div>
                      <span className="text-[10px] text-slate-400 whitespace-nowrap font-mono">
                        {evt.createdAt ? new Date(String(evt.createdAt)).toLocaleString() : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="font-semibold text-[#14263D] dark:text-slate-100 mb-2">Shift History</h4>
              {activityDetail.shifts.length === 0 ? (
                <p className="text-slate-500">No shifts opened yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {activityDetail.shifts.map((sh) => (
                    <div key={sh.id} className="px-3 py-2 flex flex-wrap justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold">{sh.status.toUpperCase()}</span>
                        <span className="text-slate-500 ml-2">
                          {new Date(sh.openedAtIso).toLocaleString()}
                        </span>
                      </div>
                      <div className="font-mono text-[11px]">
                        Float {formatMoney(sh.openingFloatCents, tenant.currency)} · Expected {formatMoney(sh.expectedCashCents, tenant.currency)}
                        {typeof sh.varianceCents === 'number' && (
                          <span className={sh.varianceCents === 0 ? 'text-emerald-600 ml-2' : 'text-amber-600 ml-2'}>
                            Var {formatMoney(sh.varianceCents, tenant.currency)}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleViewActivity(activityDetail.staff)}
                className={btnSecondaryClass}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
