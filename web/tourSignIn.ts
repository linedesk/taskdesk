import { plainText, signInFrom, type SignIn } from './termlinks.ts';

export type BrowserProvider = 'claude' | 'codex' | 'antigravity';

const AUTH_HOSTS: Record<BrowserProvider, readonly string[]> = {
  claude: ['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com'],
  codex: ['auth.openai.com', 'chatgpt.com'],
  antigravity: ['accounts.google.com'],
};

/** CLI output may be split across frames. Wait for the full URL and only open the selected provider's sign-in. */
export function tourSignIn(output: string, provider: BrowserProvider): (SignIn & { pasteCode: boolean }) | null {
  const end = Math.max(output.lastIndexOf('\n'), output.lastIndexOf('\r'));
  if (end < 0) return null;
  const found = signInFrom(output.slice(0, end + 1), (link) => {
    try {
      const url = new URL(link);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && AUTH_HOSTS[provider].includes(url.hostname);
    } catch {
      return false;
    }
  });
  return found && {
    ...found,
    pasteCode: /paste (?:the )?(?:authorization )?code here/i.test(plainText(output)),
  };
}

/** Open from the click in a web browser. Electron opens the actual provider URL in the user's browser instead. */
export function reserveLoginTab(): Window | null {
  if (navigator.userAgent.includes('Electron')) return null;
  const tab = window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  return tab;
}
