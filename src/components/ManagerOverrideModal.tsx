import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { canManagerApproveLimit, ROLE_LABELS } from '../../shared/permissions.ts';
import type { ManagerOverrideRecord, OverrideActionType, StaffCredentialRecord } from '../../shared/types.ts';
import { recordManagerOverrideDecision } from '../lib/dataService.ts';
import { btnPrimaryClass, btnSecondaryClass, inputClass, labelClass, Modal } from './UiPrimitives.tsx';

interface ManagerOverrideModalProps {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  branchId: string;
  terminalId: string;
  actionType: OverrideActionType;
  actionLabel: string;
  requestedBy: StaffCredentialRecord;
  staffList: StaffCredentialRecord[];
  amountCents: number;
  discountPct?: number;
  targetRef?: string;
  onApproved: (override: ManagerOverrideRecord) => void;
}

export function ManagerOverrideModal({
  open,
  onClose,
  tenantId,
  branchId,
  terminalId,
  actionType,
  actionLabel,
  requestedBy,
  staffList,
  amountCents,
  discountPct = 0,
  targetRef,
  onApproved,
}: ManagerOverrideModalProps) {
  const managers = staffList.filter(
    (s) => s.active && ['owner', 'business_admin', 'branch_manager', 'supervisor'].includes(s.role),
  );
  const [selectedManagerId, setSelectedManagerId] = useState(managers[0]?.id || '');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedManager = managers.find((m) => m.id === selectedManagerId) || managers[0];

  const handleSubmit = async (e: React.FormEvent, decision: 'approved' | 'rejected') => {
    e.preventDefault();
    if (!selectedManager) {
      setError('No active manager or supervisor account is registered for overrides.');
      return;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      setError('Enter the approver’s 4–6 digit PIN.');
      return;
    }
    if (reason.trim().length < 2) {
      setError('Document the reason for this override decision.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (decision === 'approved') {
        const limitCheck = canManagerApproveLimit(
          selectedManager.role,
          selectedManager.maxRefundCents,
          selectedManager.maxDiscountPct,
          actionType,
          amountCents,
          discountPct,
        );
        if (!limitCheck.allowed) {
          await recordManagerOverrideDecision(tenantId, {
            branchId,
            terminalId,
            actionType,
            requestedByStaffId: requestedBy.id,
            requestedByName: requestedBy.fullName,
            managerStaffId: selectedManager.id,
            managerName: selectedManager.fullName,
            managerPin: pin,
            decision: 'rejected',
            reason: limitCheck.reason || 'Approver transaction limit exceeded.',
            amountCents,
            discountPct,
            targetRef,
          });
          setError(limitCheck.reason || 'Approver limit exceeded.');
          setBusy(false);
          return;
        }
      }

      const record = await recordManagerOverrideDecision(tenantId, {
        branchId,
        terminalId,
        actionType,
        requestedByStaffId: requestedBy.id,
        requestedByName: requestedBy.fullName,
        managerStaffId: selectedManager.id,
        managerName: selectedManager.fullName,
        managerPin: pin,
        decision,
        reason: reason.trim(),
        amountCents,
        discountPct,
        targetRef,
        ttlMinutes: 5,
      });

      setPin('');
      setReason('');
      if (decision === 'approved') {
        onApproved(record);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process override authorization.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Manager Override Required"
      subtitle={`Single-use, 5-minute approval for ${actionLabel}`}
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
          <ShieldCheck className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" />
          <div className="text-slate-600 dark:text-slate-400">
            Requested by <span className="font-medium text-slate-900 dark:text-slate-100">{requestedBy.fullName}</span>.
            Both approved and rejected attempts are recorded permanently in the audit trail.
          </div>
        </div>

        {managers.length === 0 ? (
          <div className="p-4 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200">
            No active Supervisor, Branch Manager, Business Admin, or Owner employee profile exists yet. Register one in Employees &amp; PINs inside the Business Back Office.
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e, 'approved')} className="space-y-4">
            <div>
              <label className={labelClass}>Approving Manager</label>
              <select
                className={inputClass}
                value={selectedManager?.id || ''}
                onChange={(e) => setSelectedManagerId(e.target.value)}
              >
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.fullName} ({ROLE_LABELS[m.role]})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Manager 4–6 Digit PIN</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                className={`${inputClass} font-mono tracking-[0.25em]`}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
              />
            </div>
            <div>
              <label className={labelClass}>Documented Reason</label>
              <input
                required
                minLength={2}
                maxLength={240}
                className={inputClass}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Damaged packaging discount approved"
              />
            </div>

            {error && (
              <p className="text-xs text-rose-700 dark:text-rose-400">{error}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className={btnSecondaryClass}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => void handleSubmit(e, 'rejected')}
                className={btnSecondaryClass}
              >
                Record Rejection
              </button>
              <button type="submit" disabled={busy} className={btnPrimaryClass}>
                {busy ? 'Verifying...' : 'Authorize Once'}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
