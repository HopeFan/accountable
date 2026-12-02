import { Pencil } from "lucide-react";

import type { Outcome } from "./conversation";

type Props = {
  changes: string[];
  outcome: Outcome;
  onConfirm: () => void;
  onCancel: () => void;
  /** Another message is being worked on, so this one has to wait. */
  disabled?: boolean;
};

const ANSWERED: Record<string, string> = { confirmed: "Confirmed", cancelled: "Cancelled", expired: "Expired" };
const SCROLLS_PAST = 6;

/**
 * The card shown before any change (Z9, Z10): one line for each change, written by the backend from the calls. Once it
 * is answered it shrinks to one line saying what happened.
 */
export function Confirmation({ changes, outcome, onConfirm, onCancel, disabled }: Props) {
  if (outcome in ANSWERED) {
    return (
      <p className="text-[13px] leading-[18px] text-muted">
        {ANSWERED[outcome]}: {changes.length === 1 ? changes[0] : `${changes.length} changes`}
      </p>
    );
  }
  const busy = outcome === "confirming";
  return (
    <section aria-label="Confirmation" className="rounded-card bg-page p-3">
      <h3 className="text-[13px] leading-[18px] font-semibold text-muted">
        {changes.length === 1 ? "Confirm this change" : `Confirm these ${changes.length} changes`}
      </h3>
      <ul className={`mt-2 flex flex-col gap-1.5 ${changes.length > SCROLLS_PAST ? "max-h-60 overflow-y-auto" : ""}`}>
        {changes.map((change, number) => (
          <li key={number} className="flex items-start gap-2">
            <Pencil size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 flex-none text-muted" />
            <span className="break-words">{change}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn btn-secondary" disabled={busy || disabled} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || disabled} onClick={onConfirm}>
          Confirm
        </button>
      </div>
    </section>
  );
}
