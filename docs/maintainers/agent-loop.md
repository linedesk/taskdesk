# Taskdesk's own agent loop (engine `loop`)

OpenRouter, local models (Ollama, LM Studio) and custom endpoints ran only on Claude Code (`ANTHROPIC_BASE_URL` +
`apiKeyHelper`). A fresh install without Claude Code could not use them, and the welcome tour asked to install Claude
Code first. The `loop` engine runs them without Claude Code: a small coding agent inside the Taskdesk service.

## When it runs

`engineOf(p)` in `server/providers.ts` (`ownLoop`):

- Only provider kinds in `LOOP_KINDS`: `openrouter`, `ollama`, `lmstudio`, `anthropic` (custom endpoint).
- Never on a shared server (multiplayer): the loop's tools would run as the service user (see "Not yet").
- `TASKDESK_OWN_LOOP=1`: on for all of them; `TASKDESK_OWN_LOOP=0`: off for all of them.
- Else the provider's own setting `loop: true` (`POST /api/providers/<id>` `{loop: true}`), and always when Claude Code
  is not installed (`claudeCodeInstalled`: `TASKDESK_CLAUDE`, the usual folders, the PATH).

Nothing changes for an install that has Claude Code and does not turn it on. `/api/providers` reports `engine: 'loop'`
and its caps, so the UI hides what the engine cannot do.

## Caps (`server/engines.ts`)

| cap | loop | why |
| --- | --- | --- |
| rewind, forkSession | no | no file checkpoints; a fork starts a new session with a handover |
| compact | yes | `/compact` and the ⤡ button summarize the session |
| liveMessages | no | messages that come while it works start the next turn |
| incognito | no | |
| elsewhere | no | runs in the service's process, only on this computer or server |
| sharedServer | no | tools run as the service user |
| contextSize | yes | `reportedContext` from the API's usage |

## The turn (`server/agentloop.ts`, glue in `runLoopTurn` in `server/runner.ts`, provider parts in `server/loopturn.ts`)

- One OpenAI-compatible `POST …/v1/chat/completions` per step, `stream: true` with `stream_options.include_usage`,
  `tools` as functions. OpenRouter, Ollama, LM Studio and most gateways speak it (the Anthropic API too, through its
  OpenAI-compatible endpoint). Key as `Authorization: Bearer`; custom endpoints also get `x-api-key`. Network errors and
  5xx are tried 3 times.
- Step: model call → its text becomes a chat message → each tool call runs → results go back → next call, until an
  answer without tool calls (or 150 steps).
- Built-in tools, with Claude Code's names and argument names so the chat shows them as usual: `Bash` (bash -c in the
  task folder, timeout default 2 min, at most 10, process group killed on timeout or Stop), `Read`, `Write`, `Edit`
  (exact replacement, unique unless `replace_all`), `Glob` (`fs.globSync`), `Grep` (ripgrep, else grep -rnE). Output is
  cut in the middle at 30k characters. Commands get the service's env without provider keys, plus `TASKDESK_TASK`.
- Taskdesk tools and the task's connectors: the same set as Codex and Antigravity (`engineServers`), called in process
  (`handleMcp`, `handleEngineMcp`), no HTTP. Function names `mcp__<server>__<tool>` (made valid and at most 64
  characters, `loopFunctionName`). All connector tools while the total stays under 80, else only `connectors.call_tool`
  (lists and calls every tool). Taskdesk tool calls get no chat row (like Codex).
- A failed tool (an error, invalid JSON arguments, an unknown tool) goes back to the model as `Error: …`; the turn goes
  on.
- Errors: 402, 429 and quota texts → a limit (the existing fallback to the next provider); 401/403 → "check the key";
  others → the turn's error.
- The orchestrator and small calls (`oneShot`, `askSmall`) use one plain call on the same provider (`loopOneShot`).

## Session state

- One JSON file per session: `<data>/loop/<sessionId>.json` (`{id, messages, updatedAt}`, mode 600), written after every
  step (temp file + rename). The system prompt is not stored; it is built every turn (`loopIntro` + `agentAppend` +
  memory + `LOOP_NOTE`).
- `Task.sessionId` = `loop-<uuid>`, `sessionProvider` = the provider. The runner's handover rules work unchanged: a move
  to another provider, place or owner starts a new session with the conversation so far. A session id that is not a
  loop session (the same provider ran on Claude Code before the setting changed) starts a new loop session with the
  handover transcript.
- Resume: the next turn loads the file. A turn a restart or Stop cut off after the model asked for tools: each tool call
  without a result gets one that says it was interrupted (`repair`), else the API refuses the conversation.

## Compaction

- The window: `TASKDESK_LOOP_CONTEXT`, else OpenRouter's model list (`context_length`), else Ollama's `/api/show`, else
  32k for local servers and 128k for others.
- Before a step, when the last call used more than 75 % of it: the older part (up to the current turn's person message)
  is summarized by one call without tools; the session becomes the summary note + the current turn. When the current
  turn alone is the bulk, all is summarized and the agent is told to go on. A `compact` chat row with both sizes and the
  summary; a manual `/compact` is only that.

## Usage

Every call is one `observeUsage` row (model, input without cached, cached reads, output) with the provider kind, so
OpenRouter counts as paid per use. OpenRouter's own cost (`usage.include`) also adds to `Task.costUsd`.

## Not yet

- Shared servers: tools would need to run as the task's owner (the run-as wrapper has no plain shell mode for this; a
  `bash` mode plus file tools through it is the next step). Until then `ownLoop` is off in multiplayer.
- Live messages during a turn, rewind, fork of a session, images in tool results (they become `[image]`), web search,
  subagents, skills, a step list (TaskCreate).
- A turn does not survive a restart of the service in the middle: the next turn resumes the saved session.
- No UI switch yet: the setting is the API (`loop` on the provider) or `TASKDESK_OWN_LOOP`.
