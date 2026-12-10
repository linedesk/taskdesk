import { I } from "./icons.tsx";
import { useT } from "./i18n.ts";

/** The eye button on a sidebar row's hover: hides the row on this device (web/sidehide.ts). */
export function SideHide({ name, onHide, className = "" }: { name: string; onHide: () => void; className?: string }) {
  const tr = useT();
  return (
    <button type="button" className={`side-hide ${className}`.trim()} onClick={onHide} aria-label={tr("Hide {name} in the sidebar", { name })} data-tip={tr("Hide in the sidebar · ⌘K brings it back")}>
      <I.eyeOff />
    </button>
  );
}
