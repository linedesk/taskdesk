// The tour's computer-use screens (web/Onboarding.tsx): 'computer' asks whether agents may use apps on this computer,
// 'access' turns on Cua Driver's two macOS permissions. The permissions screen shows only where it can do something:
// after a yes, and only when this computer's Taskdesk service knows Cua Driver (GET /api/mac-permissions answers).
// The desktop app on a server gets no answer there ('none': the server is not a Mac), so the screen could only say
// "Cua Driver is not on this computer yet"; it is left out and the setup checklist's computer-use item does it later.
import type { CuaPermissions } from './api.ts';

/** `cu`: the answer of the 'computer' screen (null: not picked yet). `cua`: GET /api/mac-permissions, 'none' when it
 *  failed, null while it loads. A Cua Driver that is not installed yet still shows the screen on a Mac: the yes starts
 *  its install, and the screen has Install too. */
export function accessShown(cu: boolean | null, cua: CuaPermissions | 'none' | null): boolean {
  return cu !== false && cua !== 'none';
}
