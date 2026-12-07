// To-dos and Workflows beside a task (web/side.ts): the whole To-dos page or the Workflows page right of the chat,
// with a head to switch between them (⇧J / ⇧V), open the page on its own and hide it, and a divider to drag.
import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { I } from "./icons.tsx";
import { clampShare, type SideView } from "./side.ts";

export function SidePane({
  view,
  counts,
  onView,
  onPage,
  onClose,
  onShare,
  children,
}: {
  view: SideView;
  counts: Record<SideView, number | null>;
  onView: (v: SideView) => void;
  onPage: () => void;
  onClose: () => void;
  /** The side's new share of the room right of the sidebar, while the divider is dragged. */
  onShare: (share: number) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const drag = (e: ReactPointerEvent) => {
    const pane = ref.current;
    const main = pane?.parentElement?.querySelector<HTMLElement>(":scope > main");
    if (!pane || !main) return;
    e.preventDefault();
    const left = main.getBoundingClientRect().left;
    const right = pane.getBoundingClientRect().right;
    document.body.classList.add("dock-dragging");
    const move = (ev: PointerEvent) => onShare(clampShare((right - ev.clientX) / (right - left)));
    const up = () => {
      document.body.classList.remove("dock-dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const key = view === "todos" ? "⇧J" : "⇧V";
  return (
    <aside ref={ref} className="side-split" aria-label={view === "todos" ? "To-dos beside the task" : "Workflows beside the task"}>
      <div className="dock-resize" onPointerDown={drag} onDoubleClick={() => onShare(0.5)} data-tip="Drag to make it wider or narrower · double-click: half and half" />
      <div className="sl-head">
        <div className="seg sl-seg" role="tablist" aria-label="Beside the task">
          <button type="button" role="tab" aria-selected={view === "todos"} className={view === "todos" ? "on" : ""} onClick={() => onView("todos")} data-tip="To-dos beside the task · ⇧J">
            To-dos {counts.todos !== null && <span className="sl-n">{counts.todos}</span>}
          </button>
          <button type="button" role="tab" aria-selected={view === "workflows"} className={view === "workflows" ? "on" : ""} onClick={() => onView("workflows")} data-tip="Workflows beside the task · ⇧V">
            Workflows {counts.workflows !== null && <span className="sl-n">{counts.workflows}</span>}
          </button>
        </div>
        <span className="sp" />
        <button type="button" className="icon-btn" onClick={onPage} aria-label="Open the whole page" data-tip={view === "todos" ? "Open the whole page · G T" : "Open the whole page · G F"}>
          <I.expand />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Hide" data-tip={`Hide · ${key}`}>
          <I.close />
        </button>
      </div>
      <div className="side-split-body">{children}</div>
    </aside>
  );
}
