// How hard Claude thinks before it acts (Claude Code's effort), per task. Like Claude Code desktop it sits next to the
// model under the reply box. No level of its own = Auto: Claude Code's default, or what the routing mode sets
// (Quality: high; server/modelroute.ts). Shared by the web (the picker) and the server (the `effort` action, runner.ts).

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v);

/** The word for a level (English; the web translates it). */
export const EFFORT_LABEL: Record<Effort | 'auto', string> = {
  auto: 'Auto',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** One step up or down from a level (Auto counts as Medium), for ⌥↑ / ⌥↓ style keys; ends stay. */
export function stepEffort(e: Effort | undefined, dir: 1 | -1): Effort {
  const i = EFFORTS.indexOf(e ?? 'medium');
  return EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, i + dir))];
}
