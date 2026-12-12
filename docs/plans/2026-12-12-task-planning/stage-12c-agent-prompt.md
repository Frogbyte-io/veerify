# Stage 12C — Agent prompt and Start in T3 Implementation Plan

**Goal:** Every task shows an **Agent** section with the prompt an agent would get (the same text the agent handoff
sends), Copy and Edit, and **Start in T3** (the workspace's agent handoff) only when it can run. Covers VEER-57, issue
#258. Program plan: `README.md` in this folder (decision 10, outline 12C).

**Architecture:** one pure prompt builder in `lib/agent-prompt.ts`, used by the server for the handoff payload and the
new `GET …/agent-prompt` route (the UI never builds the prompt itself, so the two cannot drift). The handoff service
(`server/services/agent-handoff/`) loads the prompt context (epic, labels, links) inside its send transaction and
accepts an edited prompt. A REST handoff route lets the panel (and personal API keys) start a handoff; the MCP tool
`hand_off_to_agent` keeps working through the same service.

## What exists (2026-12-12)

- `server/services/agent-handoff/index.ts`: one webhook per workspace (`agent_webhook`), `handOffTask()` with locks,
  cooldown (5 min per task), 30 per user per hour, `agent_handoff` log rows, a `handed_to_agent` activity entry on
  success; `buildHandoffPayload()` builds `prompt` from key, title, project, link, description, note, report-back.
- Only caller: MCP connection tool `hand_off_to_agent` (`server/mcp/connection/tools.ts`, OAuth grants). No REST route,
  no UI to start a handoff. The webhook is set up in Workspace settings → Integrations (`WorkspaceAgentHandoff`).
- Task panel `components/tasks/TaskDetailPanel.vue` (⋯ menu, parts from `lib/task-pane.ts`) and the task body
  `components/tasks/TaskFullView.vue`.

## Decisions made without the user

1. **Prompt built on the server only.** `lib/agent-prompt.ts` is pure and could run in the browser, but the panel shows
   the text from `GET …/agent-prompt`, so preview, Copy and the handoff are always the same text from the same data.
2. **Extension points are typed optional inputs, already rendered.** `AgentPromptInput` has `checklist`, `needs`,
   `unlocks` and `area`; the builder prints them when present. 12A / 12B / 12G only fill them in
   `loadAgentPromptContext()` (`server/services/agent-handoff/prompt-context.ts`). The same goes for the Start rule:
   `agentHandoffBlocker()` takes optional `readiness` and `agentArea`; absent means "not blocked" / "any area".
3. **Rule order** for why Start is not offered: personal task → done → blocked (12A) → area not agent-workable (12G) →
   no active webhook. Personal tasks still show the section with Copy (a prompt is useful anywhere), only never hand off.
4. **The server enforces the same rule.** `handOffTask()` calls `agentHandoffBlocker()` on the locked row (after the
   access re-check) and refuses with `TASK_DONE` (later `TASK_BLOCKED` / `AGENT_AREA`), for the REST route and the MCP
   tool alike, so the button rule is not only cosmetic and 12A / 12G only extend one function.
5. **Edits apply to one copy or handoff.** `POST …/agent-handoff` takes `prompt` (max 20 000 characters); when given,
   the payload's `prompt` is that text, the rest of the payload (task, reportBack) is still built from the locked rows.
   Nothing is stored. The note field of the MCP tool stays (the REST route also takes `note`).
6. **Personal API keys may hand off** (`POST …/agent-handoff` uses `requireTasksAccess`), like the MCP tool: same
   cooldown and hourly limit. `grantId` stays null for these.
7. **Button label.** The webhook has a name (placeholder "e.g. T3 Code"): the button says "Start in {name}"; with the
   default name "Agent" it says "Hand to agent".
8. **"Handed to agent" chip** comes from the latest `handed_to_agent` activity entry (agent name, who, when), returned
   by `GET …/agent-prompt` as `lastHandoff`. Start stays available after a handoff (the server's 5 minute cooldown
   applies), labelled "Start again".
9. **Section placement.** In the panel after Description (a part `agent` that Choose fields… can switch off), and in
   `TaskFullView` after Links. Copy agent prompt in the panel's ⋯ menu works even with the part switched off.
10. **Setup link** for "no webhook": `/workspace?tab=integrations`; members who cannot set it up read "Ask a workspace
    admin to set up agent handoff" with the same link (the page itself says who can change it).
11. **Follow-ups (#270).** A prompt still to be read is copied as a pending `ClipboardItem` started in the click, so
    Safari / Firefox keep the click's permission; if that is refused the plain write runs, then the Edit dialog with the
    text selected. When the section is not shown (part off, compact pane) the panel keeps a headless
    `TaskAgentSection` that renders only that dialog and reads nothing until Copy. `GET …/agent-prompt` takes the epic
    and labels from the task DTO and reads only links (`loadAgentPromptContext(…, known)`; the handoff still reads all
    three in its own transaction). Task changes only mark the prompt stale; it is read again when the section scrolls
    into view (`IntersectionObserver`) or on Copy / Edit. Start needs no fresh read: the server builds its own prompt.

## Tasks

### Task 1: Shared builder and rule (`lib/agent-prompt.ts`)

- `AgentPromptInput` (key, title, description, url, project, commentsUrl, epic, labels, links, note + optional
  checklist / needs / unlocks / area), `buildAgentPrompt(input)`.
- `agentHandoffBlocker(input)` → `'personal' | 'done' | 'blocked' | 'area' | 'no_webhook' | null`,
  `agentHandoffBlockerText()`.
- Unit tests `tests/agent-prompt.test.ts`: format compatible with the old payload (first lines, report-back line),
  optional parts printed only when present, rule order.

### Task 2: Server

- `server/services/agent-handoff/prompt-context.ts`: `loadAgentPromptContext(executor, taskRow)` reads epic (key,
  title), labels (names) and links (url, title) of a task.
- `buildHandoffPayload` uses `buildAgentPrompt`; `handOffTask` loads the context in its send transaction, takes
  `prompt` (override) and refuses done tasks.
- `GET /api/tasks/projects/[projectId]/[taskRef]/agent-prompt` (personal space too): `{ prompt, handoff: { available,
reason, message, agentName, setupUrl }, lastHandoff }`.
- `POST /api/tasks/projects/[projectId]/[taskRef]/agent-handoff` `{ prompt?, note? }`: 409 for each refusal code,
  publishes the tasks change.
- OpenAPI docs on both; `corepack yarn openapi:check`.
- Integration test `tests/integration/task-agent-prompt.test.ts`: prompt with epic/labels/links, availability per
  reason, handoff with an edited prompt reaches the sender, done refused, personal refused, API key works.

### Task 3: UI

- `components/tasks/TaskAgentSection.vue`: preview (first lines), Copy prompt, Edit (dialog with textarea, Copy, Start),
  Start / reason line / Handed chip. Copy falls back to selecting the text when the clipboard is blocked.
- Panel: part `agent`, ⋯ → Copy agent prompt. Full view: the section after Links.
- Playwright `tests/e2e/task-agent-prompt.spec.ts` (1280 and 390): section shows, reason line without webhook, Copy
  agent prompt from ⋯, Edit dialog.

### Task 4: Docs and gates

- `docs/mcp.md`: the REST route next to `hand_off_to_agent`; `.agents/CLAUDE.md`: one line that the prompt comes only
  from `buildAgentPrompt`.
- `harness:verify`, review, ready.

## Review (2026-12-12)

The `sol-loop` reviewer (GPT Sol) could not run in this environment (no Codex CLI, no Sol model offered), so the
branch was reviewed with `code-review` at high effort. Fixed: the prompt refreshes after link changes and realtime /
panel reloads, an unedited open draft follows the new prompt, the server uses `agentHandoffBlocker` after its access
re-check, one `taskPageUrl` for preview and handoff, `POST …/agent-handoff` authenticates before refusing a personal
task. Declined as follow-ups: copying when the Agent part is off fetches first (Safari / Firefox may refuse the
clipboard there), the prompt route re-reads epic and labels the DTO already has, the prompt reloads after every save.
