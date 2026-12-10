// The toast at the bottom: what just happened, with Undo, Open it and Next task where they apply. App.tsx keeps its
// state; the design gallery shows it with a long text (the design audit checks it at every width).
import { useT } from "./i18n.ts";
import { Kbd } from "./ui.tsx";
import { ariaKeys } from "./keys.ts";

export type ToastState = { text: string; undo?: boolean; next?: string; open?: string };

export function Toast({ toast, onUndo, onOpen, onNext }: { toast: ToastState; onUndo: () => void; onOpen: () => void; onNext: () => void }) {
  const tr = useT();
  return (
    <div className="toast" role="status">
      {toast.text}
      {toast.undo && (
        <button type="button" className="toast-undo" onClick={onUndo} data-tip={tr("Undo · Z")} data-hint="undo" aria-keyshortcuts={ariaKeys("Z")}>
          {tr("Undo")} <Kbd hint>Z</Kbd>
        </button>
      )}
      {toast.open && (
        <button type="button" className="toast-btn go" onClick={onOpen} data-tip={tr("Open that task")}>
          {tr("Open it")}
        </button>
      )}
      {toast.next && (
        <button type="button" className="toast-btn go" onClick={onNext} data-tip={tr("Next task that needs you · →")} data-hint="next" aria-keyshortcuts={ariaKeys("→")}>
          {tr("Next task")} <Kbd hint>→</Kbd>
        </button>
      )}
    </div>
  );
}
