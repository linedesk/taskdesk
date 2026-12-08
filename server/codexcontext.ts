import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

export type ContextUsage = { used: number; capacity: number };

export function codexUsage(params: Record<string, unknown> | undefined, threadId: string): ContextUsage | undefined {
  if (params?.threadId !== threadId) return;
  const usage = params.tokenUsage as { last?: { totalTokens?: unknown }; modelContextWindow?: unknown } | undefined;
  const used = usage?.last?.totalTokens;
  const capacity = usage?.modelContextWindow;
  if (typeof used === 'number' && Number.isSafeInteger(used) && used >= 0
    && typeof capacity === 'number' && Number.isSafeInteger(capacity) && capacity > 0) return { used, capacity };
}

/** Resume the saved thread's metadata to receive its latest context report. No model turn is started. */
export async function readCodexContext(child: ChildProcess, threadId: string): Promise<ContextUsage | undefined> {
  return (await threadOperation(child, threadId))?.usage;
}

export async function compactCodexThread(child: ChildProcess, threadId: string, signal: AbortSignal) {
  return threadOperation(child, threadId, signal);
}

async function threadOperation(child: ChildProcess, threadId: string, compact?: AbortSignal): Promise<{ usage?: ContextUsage } | undefined> {
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout) {
    child.kill();
    return;
  }
  const lines = createInterface({ input: stdout, crlfDelay: Infinity });
  stderr?.resume();
  return new Promise((resolve) => {
    let finished = false;
    let usage: ContextUsage | undefined;
    let compactTurn: string | undefined;
    const abort = () => finish();
    const finish = (result?: { usage?: ContextUsage }) => {
      if (finished) return;
      finished = true;
      compact?.removeEventListener('abort', abort);
      clearTimeout(timer);
      lines.close();
      child.kill();
      resolve(result);
    };
    const timer = setTimeout(finish, compact ? 180_000 : 3000);
    child.once('error', () => finish());
    child.once('exit', () => finish());
    stdin.on('error', () => finish());
    const send = (message: object) => stdin.write(JSON.stringify(message) + '\n');
    lines.on('line', (line) => {
      try {
        const m = JSON.parse(line);
        if (m.id === 1 && m.result) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'thread/resume', params: { threadId, excludeTurns: true } });
        } else if (m.id === 2 && m.result && compact) {
          send({ id: 3, method: 'thread/compact/start', params: { threadId } });
        } else if (m.error && (m.id === 1 || m.id === 2 || m.id === 3)) {
          finish();
        } else if (m.method === 'thread/tokenUsage/updated') {
          const report = codexUsage(m.params, threadId);
          if (report) {
            usage = report;
            if (!compact) finish({ usage });
          }
        } else if (compact && m.params?.threadId === threadId) {
          if (m.method === 'turn/started') {
            compactTurn = m.params.turn?.id;
            usage = undefined;
          } else if (m.method === 'turn/completed' && compactTurn && m.params.turn?.id === compactTurn) {
            finish(m.params.turn.status === 'completed' ? { usage } : undefined);
          }
        }
      } catch {
        // Ignore stray CLI output.
      }
    });
    compact?.addEventListener('abort', abort, { once: true });
    if (compact?.aborted) return finish();
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'taskdesk', version: '1' }, capabilities: null } });
  });
}
