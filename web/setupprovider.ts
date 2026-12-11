// The cloud provider picked in the server setup (web/TourWhere.tsx). Kept across a remount of the tour or a restart
// of the app, so the watch page names the same provider and shows its user data (#1332).
const KEY = 'taskdesk.setupProvider';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function savedProvider(store: Store | undefined = globalThis.localStorage): string {
  try {
    return store?.getItem(KEY) || 'digitalocean';
  } catch {
    return 'digitalocean';
  }
}

export function saveProvider(id: string, store: Store | undefined = globalThis.localStorage): void {
  try {
    store?.setItem(KEY, id);
  } catch {
    // Storage blocked or full: the pick still holds until the tour closes.
  }
}
