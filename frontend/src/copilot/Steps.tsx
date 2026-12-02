import { Check, CircleAlert, LoaderCircle, Pencil, Search } from "lucide-react";

import type { StepEvent } from "./queries";

const STATE_WORDS = { working: "Working", done: "Done", failed: "Failed" } as const;

function StateIcon({ state }: { state: StepEvent["state"] }) {
  const common = { size: 16, strokeWidth: 1.75, "aria-hidden": true, className: "mt-0.5 flex-none" };
  if (state === "working")
    return <LoaderCircle {...common} className="mt-0.5 flex-none animate-spin text-sea-green-text" />;
  if (state === "failed") return <CircleAlert {...common} className="mt-0.5 flex-none text-raspberry-text" />;
  return <Check {...common} />;
}

/**
 * A tool the Copilot used, as it happens (Z4): what it is doing in plain words, then what it asked for and what it
 * found. Each state has its own icon and words, so colour is never the only sign.
 */
export function Steps({ step }: { step: StepEvent }) {
  const Kind = step.kind === "change" ? Pencil : Search;
  const found = [step.detail, step.summary].filter(Boolean).join(": ");
  return (
    <li className="flex min-h-9 items-start gap-2.5 py-1.5">
      <Kind size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 flex-none text-muted" />
      <div className="min-w-0 flex-1">
        <div className="font-medium break-words">
          {step.label}
          <span className="sr-only">. {STATE_WORDS[step.state]}.</span>
        </div>
        {found && <div className="text-[13px] leading-[18px] break-words text-muted">{found}</div>}
      </div>
      <StateIcon state={step.state} />
    </li>
  );
}
