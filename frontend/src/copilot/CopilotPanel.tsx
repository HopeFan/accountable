import { CircleAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { LoadFailed } from "../components/LoadFailed";
import { Answer } from "./Answer";
import { Confirmation } from "./Confirmation";
import { useCopilotPanel } from "./CopilotProvider";
import { MAX_QUESTION, type Item } from "./conversation";
import { PROBLEMS, useCopilotStatus } from "./queries";
import { Steps } from "./Steps";

const EXAMPLES = [
  "Which deals are closing this month?",
  "Which follow-ups are overdue?",
  "Which invoices are overdue?",
];
const NOTE =
  "Your questions and the records the Copilot reads are sent to OpenRouter and the company that runs the model.";
const EMPTY_WORDS =
  "Ask about your organizations, contacts, deals, invoices and bills, or ask for a change to a deal, contact or note.";

function ProblemLine({ item, onTryAgain }: { item: Extract<Item, { kind: "problem" }>; onTryAgain: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p className="flex items-start gap-2 text-raspberry-text">
        <span className="sr-only">Problem: </span>
        <CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 flex-none" />
        <span className="break-words">{item.text}</span>
      </p>
      {item.tryAgain && (
        <button type="button" className="btn btn-secondary" onClick={onTryAgain}>
          Try again
        </button>
      )}
    </div>
  );
}

/** The Copilot's panel beside the page (Z1 to Z5, Z17, Z18, Z20). It's a region, not a dialog, so the page stays usable. */
export function CopilotPanel() {
  const { open, close, conversation, send, tryAgain, confirm, cancel, reset } = useCopilotPanel();
  if (!open) return null;
  return <Panel conversation={conversation} {...{ close, send, tryAgain, confirm, cancel, reset }} />;
}

type PanelProps = Pick<
  ReturnType<typeof useCopilotPanel>,
  "conversation" | "close" | "send" | "tryAgain" | "confirm" | "cancel" | "reset"
>;

function Panel({ conversation, close, send, tryAgain, confirm, cancel, reset }: PanelProps) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const status = useCopilotStatus(true);
  const off = status.data?.available === false;

  useEffect(() => box.current?.focus(), []);
  // Confirm and Cancel move focus to the message box before their card shrinks to a line, so the keyboard, and Escape, still work.
  // Escape closes it from anywhere inside it, and a page's own Escape is left alone (Z1).
  useEffect(() => {
    const element = root.current;
    const onKey = (event: globalThis.KeyboardEvent) => event.key === "Escape" && close();
    element?.addEventListener("keydown", onKey);
    return () => element?.removeEventListener("keydown", onKey);
  }, [close]);
  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [conversation.items]);

  // Off, Send drops its Sea Green, which at 60% opacity still looked on in dark mode.
  const sendOff = off || conversation.working || !text.trim();

  function submit() {
    if (off || !text.trim()) return;
    if (send(text)) setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <section
      aria-label="Copilot"
      ref={root}
      className="fixed top-[76px] right-3 bottom-3 z-30 flex w-[420px] max-w-[calc(100vw-24px)] flex-col rounded-panel bg-raised shadow-(--shadow-popover)"
    >
      <header className="flex flex-none items-center gap-2 px-4 pt-3.5 pb-2">
        <h2 className="text-[17px] leading-6 font-semibold">Copilot</h2>
        {status.data && (
          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted">{status.data.model}</span>
        )}
        <button
          type="button"
          className="ml-auto flex-none rounded-control px-2 py-1 font-medium text-muted hover:text-ink"
          onClick={reset}
        >
          New chat
        </button>
        <button type="button" className="icon-btn flex-none" aria-label="Close" onClick={close}>
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </header>
      <div ref={scroller} aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-2">
        {status.isError && <LoadFailed error={status.error} onRetry={() => void status.refetch()} />}
        {off && <Problem code={status.data?.problem ?? "no_key"} />}
        {!off && conversation.items.length === 0 && (
          <Empty
            onPick={(example) => {
              setText(example);
              box.current?.focus();
            }}
          />
        )}
        <Items
          conversation={conversation}
          {...{ tryAgain }}
          confirm={(id) => {
            box.current?.focus();
            confirm(id);
          }}
          cancel={(id) => {
            box.current?.focus();
            cancel(id);
          }}
        />
      </div>
      <div className="flex-none px-4 pt-2 pb-3.5">
        <div className="flex items-end gap-2">
          <textarea
            ref={box}
            value={text}
            rows={1}
            maxLength={MAX_QUESTION}
            disabled={off}
            aria-label="Message the Copilot"
            placeholder="Ask a question or ask for a change"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            className="input max-h-[7.5rem] min-h-9 flex-1 resize-none rounded-control [field-sizing:content]"
          />
          <button
            type="button"
            className={`btn flex-none ${sendOff ? "btn-secondary text-muted" : "btn-primary"}`}
            disabled={sendOff}
            onClick={submit}
          >
            Send
          </button>
        </div>
        <p className="mt-2 text-[13px] leading-[18px] text-muted">{NOTE}</p>
      </div>
    </section>
  );
}

function Problem({ code }: { code: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 text-raspberry-text">
      <CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 flex-none" />
      <span>{PROBLEMS[code] ?? PROBLEMS.unreachable}</span>
    </p>
  );
}

function Empty({ onPick }: { onPick: (example: string) => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-muted">{EMPTY_WORDS}</p>
      {EXAMPLES.map((example) => (
        <button
          key={example}
          type="button"
          className="btn btn-secondary h-auto min-h-9 py-1.5 text-left whitespace-normal"
          onClick={() => onPick(example)}
        >
          {example}
        </button>
      ))}
    </div>
  );
}

type ItemsProps = Pick<PanelProps, "conversation" | "confirm" | "cancel" | "tryAgain">;

function Items({ conversation, confirm, cancel, tryAgain }: ItemsProps) {
  const groups: Item[][] = [];
  for (const item of conversation.items) {
    const last = groups.at(-1);
    if (item.kind === "step" && last?.[0].kind === "step") last.push(item);
    else groups.push([item]);
  }
  return (
    <>
      {groups.map((group) => {
        const [first] = group;
        if (first.kind === "step") {
          return (
            <ul key={first.key} className="flex flex-col">
              {group.map((item) => item.kind === "step" && <Steps key={item.key} step={item.step} />)}
            </ul>
          );
        }
        return <One key={first.key} item={first} {...{ confirm, cancel, tryAgain, working: conversation.working }} />;
      })}
    </>
  );
}

type OneProps = { item: Item; working: boolean } & Pick<PanelProps, "confirm" | "cancel" | "tryAgain">;

function One({ item, working, confirm, cancel, tryAgain }: OneProps) {
  switch (item.kind) {
    case "user":
      return (
        <div className="ml-8 self-end rounded-card bg-page px-3 py-2 break-words whitespace-pre-wrap">{item.text}</div>
      );
    case "answer":
      return <Answer text={item.text} />;
    case "done":
      return item.ok ? (
        <Answer text={item.text} />
      ) : (
        <ProblemLine
          item={{ kind: "problem", key: item.key, code: "partly", text: item.text, tryAgain: false }}
          onTryAgain={tryAgain}
        />
      );
    case "problem":
      return <ProblemLine item={item} onTryAgain={tryAgain} />;
    case "confirmation":
      return (
        <Confirmation
          changes={item.changes}
          outcome={item.outcome}
          disabled={working && item.outcome !== "confirming"}
          onConfirm={() => confirm(item.id)}
          onCancel={() => cancel(item.id)}
        />
      );
    default:
      return null;
  }
}
