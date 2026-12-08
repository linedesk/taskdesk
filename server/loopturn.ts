// The parts of a loop-engine turn (agentloop.ts) that know Taskdesk's providers: where to call (address, key, headers),
// the model's context window, tool names the API accepts, and the session's own prompt. Used by runLoopTurn in
// runner.ts. Tests: agentloop.test.ts.
import { createHash } from 'node:crypto';
import { KINDS, type Provider } from './providers.ts';

/** A function name chat completions accept (^[a-zA-Z0-9_-]{1,64}$) for an MCP tool, unique per server and tool. */
export function loopFunctionName(server: string, tool: string): string {
  const raw = `mcp__${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (raw.length <= 64) return raw;
  const hash = createHash('sha256').update(`${server}\0${tool}`).digest('hex').slice(0, 8);
  return `${raw.slice(0, 55)}_${hash}`;
}

/** Address and headers of a provider for the loop. OpenRouter and local servers take a bearer key; a custom
 *  (Anthropic-style) endpoint gets the key as x-api-key too. */
export function loopEndpoint(p: Provider, key: string | null): { baseUrl: string; apiKey: string | null; headers: Record<string, string> } {
  const baseUrl = (p.baseUrl ?? KINDS[p.kind].baseUrl ?? '').replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (p.kind === 'openrouter') Object.assign(headers, { 'HTTP-Referer': 'https://taskdesk.dev', 'X-Title': 'Taskdesk' });
  if (p.kind === 'anthropic' && key) headers['x-api-key'] = key;
  return { baseUrl, apiKey: key, headers };
}

const windows = new Map<string, { at: number; value: number }>();
/** Context windows of OpenRouter's models (its public list), kept for 12 h. */
let routerList: { at: number; list: Map<string, number> } | null = null;

/**
 * The model's context window in tokens: TASKDESK_LOOP_CONTEXT, else OpenRouter's model list, else Ollama's own
 * `/api/show`, else 32k for local servers and 128k for other endpoints.
 */
export async function loopWindow(p: Provider, model: string, key: string | null, f: typeof fetch = fetch): Promise<number> {
  const env = Number(process.env.TASKDESK_LOOP_CONTEXT);
  if (env > 0) return env;
  const id = `${p.id}\0${model}`;
  const hit = windows.get(id);
  if (hit && Date.now() - hit.at < 12 * 3_600_000) return hit.value;
  let value = p.kind === 'ollama' || p.kind === 'lmstudio' ? 32_768 : 128_000;
  try {
    if (p.kind === 'openrouter') {
      if (!routerList || Date.now() - routerList.at > 12 * 3_600_000) {
        const r = await f('https://openrouter.ai/api/v1/models', { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15_000) });
        const j = (await r.json()) as { data?: { id: string; context_length?: number }[] };
        routerList = { at: Date.now(), list: new Map((j.data ?? []).filter((m) => (m.context_length ?? 0) > 0).map((m) => [m.id, m.context_length!])) };
      }
      value = routerList.list.get(model) ?? value;
    } else if (p.kind === 'ollama') {
      const r = await f(`${(p.baseUrl ?? KINDS.ollama.baseUrl)!.replace(/\/+$/, '')}/api/show`, { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) });
      const j = (await r.json()) as { model_info?: Record<string, unknown> };
      const n = Object.entries(j.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1];
      if (typeof n === 'number' && n > 0) value = n;
    }
  } catch {
    /* the default */
  }
  windows.set(id, { at: Date.now(), value });
  return value;
}

/** The start of the loop's system prompt: what Claude Code's own prompt says for a Claude Code session. */
export function loopIntro(cwd: string, person: string): string {
  return `You are an autonomous agent that works for ${person} in Taskdesk, on this computer, in the folder ${cwd}. Work with the tools until the task is done: read before you change, change only what the task needs, check your work (run the tests or the command), then say in a few sentences what you did. Today is ${new Date().toISOString().slice(0, 10)}.\n`;
}

export const LOOP_NOTE = `
## In this session (Taskdesk agent loop)
Your own tools: Bash (a shell command in the task folder; each call is a new shell), Read, Write, Edit (exact text replacement; Read first), Glob and Grep. The Taskdesk tools above are functions named mcp__taskdesk__<tool> (mcp__taskdesk__ask_user, mcp__taskdesk__report_done, …). The task's connectors are functions named mcp__<connector>__<tool>; when a connector's tools are not in your list, mcp__connectors__call_tool reaches them (\`server\`, \`tool\`, \`arguments\`; without \`tool\` it lists them). Skills, subagents, web search and TaskCreate do not exist here: skip what you do not have and say so in your summary.
`;
