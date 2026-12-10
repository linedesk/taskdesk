// The effort picker next to the model under the reply box (like Claude Code desktop's "Opus · Medium"): how hard
// Claude thinks for this task. ⌥E or ⌘K › Effort… open it (the `taskdesk:effort` event). Rules in effort.ts.
import { useEffect, useRef, useState } from 'react';
import { api, type Task } from './api.ts';
import { EFFORTS, EFFORT_LABEL, type Effort } from './effort.ts';
import { I } from './icons.tsx';
import { useT } from './i18n.ts';
import { Menu } from './ui.tsx';

export const OPEN_EFFORT = 'taskdesk:effort';

const HINT: Record<Effort | 'auto', string> = {
  auto: "The model's default",
  low: 'Fast, for small edits',
  medium: 'Balanced',
  high: 'Thinks longer, fewer mistakes',
  xhigh: 'For hard problems',
  max: 'The most thinking, uses the most of your limits',
};

export function EffortPicker({ task }: { task: Task }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const now: Effort | 'auto' = task.effort ?? 'auto';
  useEffect(() => {
    const show = () => setOpen(true);
    // ⌥E (by the key's place, since ⌥E types a dead key on a Mac).
    const key = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.code !== 'KeyE') return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener(OPEN_EFFORT, show);
    window.addEventListener('keydown', key);
    return () => (window.removeEventListener(OPEN_EFFORT, show), window.removeEventListener('keydown', key));
  }, []);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopImmediatePropagation(), setOpen(false));
    document.addEventListener('mousedown', off);
    window.addEventListener('keydown', esc, true);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
    return () => (document.removeEventListener('mousedown', off), window.removeEventListener('keydown', esc, true));
  }, [open]);
  const pick = (e: Effort | 'auto') => {
    setOpen(false);
    if (e !== now) void api.setEffort(task.id, e, now).catch(() => {});
  };
  return (
    <span className="effort" ref={ref}>
      <button /* design-lint: allow a text link like the model name next to it (ModelLabel) */ type="button" className="link-btn effort-btn" aria-haspopup="menu" aria-expanded={open} data-tip={tr('Effort: how hard Claude thinks for this task · ⌥E')} onClick={() => setOpen((o) => !o)}>
        {tr(EFFORT_LABEL[now])}
      </button>
      {open && (
        <Menu up className="effort-menu" label={tr('Effort')}>
          <div className="menu-label">{tr('Effort')}</div>
          {(['auto', ...EFFORTS] as const).map((e) => (
            <button
              type="button"
              key={e}
              role="menuitemradio"
              aria-checked={now === e}
              onClick={() => pick(e)}
              onKeyDown={(k) => {
                if (k.key !== 'ArrowDown' && k.key !== 'ArrowUp') return;
                k.preventDefault();
                const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('.effort-menu button') ?? [])];
                const i = items.indexOf(k.currentTarget);
                items[(i + (k.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
              }}
            >
              <span className="effort-name">{tr(EFFORT_LABEL[e])}</span>
              <span className="effort-hint">{tr(HINT[e])}</span>
              <span className="effort-check">{now === e && <I.check />}</span>
            </button>
          ))}
        </Menu>
      )}
    </span>
  );
}
