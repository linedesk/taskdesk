export const AGY_SYSTEM: string;
export function isExecutable(p: string): boolean;
export function resolveAgyIn(opts: {
  home?: string;
  pathVar?: string;
  system?: string;
  systemOnly?: boolean;
  exec?: (p: string) => boolean;
}): string | null;
export function agyBin(opts?: { systemOnly?: boolean; home?: string; pathVar?: string }): string | null;
