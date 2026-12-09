export type GoogleClient = { phone?: string; desktop?: { id?: string; secret?: string } };
export const GOOGLE_CLIENT_FILE: string;
export function googleClient(env?: Record<string, string | undefined>): GoogleClient | null;
export const GOOGLE_KEYS: string[];
export function builtinSecret(name: string, stored: (name: string) => string | null, env?: Record<string, string | undefined>): string | null;
