# Command palette, phase 1 (issue #125)

One palette for the dashboard, opened with ⌘K / Ctrl+K or the "Search or run a command…" field in the header (a
search button in the phone top bar). Phase 1 has no record search and no new server calls: it lists actions,
pages and projects, and runs them. Stacked on the Tasks series (#138), so Tasks actions are included.

## Pieces

- `components/ui/command/`: shadcn-vue Command, added with the CLI (local import tweaks only).
- `lib/command-actions.ts`: the typed registry. Each action names its group, title, icon, optional keywords and
  shortcut, what it runs, and the same visibility rules as the sidebar (`SidebarVisibilityRule`: `module`,
  `requiresOrg`, `hideInAllProjects`, `requiresProjectAdmin`, `requiresTasksAnywhere`). `getCommandSections()`
  builds the visible groups in the issue's order: This page, Create, Go to, Views, Switch project.
  - Create: static entries in `CREATE_ACTIONS`. A tool adds one entry.
  - Go to: derived from `SIDEBAR_NAV_GROUPS` through `getVisibleNavGroups`, so it always matches the sidebar,
    including the per-product Feedback boards, plus `EXTRA_GOTO_ACTIONS` for settings pages the sidebar doesn't
    list.
  - Views: reserved in the order and left out while empty; saved task views (Tasks stage 04A) add entries here.
  - Switch project: All projects and each project, with the switcher's Alt+0…9 shortcuts.
- `lib/command-palette.ts`: the shared state (`open`), the ⌘K matcher, and page registration. A page registers
  "This page" actions and handlers for create actions it can run in place (`setPageCommands(owner, …)` /
  `clearPageCommands(owner)`).
- `lib/project-switch.ts`: the project switch the switcher already did (set active, remember last project, clear
  caches, announce, leave project-only pages), now shared by `ProjectSwitcher` and the palette.
- `components/CommandPalette.vue`: mounted once in `layouts/dashboard.vue`; `CommandPaletteTrigger.vue` in the
  desktop header and the phone top bar.

## Running create actions

A create action names a handler and a fallback URL. If the open page registered the handler, the palette calls it
(the page's own dialog opens, e.g. the Tasks quick-create that `N` opens). Otherwise it navigates to the fallback,
which opens the same dialog through `?new=1`:

| Action            | Rule                                                  | Handler / fallback                                                |
| ----------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| New feedback      | `feedbackEnabled`                                     | feedback page / `/feedback?new=1`                                 |
| Changelog entry   | `changelogEnabled` (All projects: the project picker) | changelog page / `/dashboard/changelog?new=1`                     |
| New task          | `tasksEnabled`, not in All projects                   | board or task page / `/tasks?new=1`                               |
| New personal task | Tasks on anywhere or personal tasks (as the sidebar)  | personal board, My tasks, personal task / `/tasks/personal?new=1` |

The `N` shortcut shows next to a task action only on pages where `N` works (the page registered the handler).
Inbox has no "new email" UI yet, so there is no Inbox create action.

## This page (task page)

Mark done, Assign to me / Unassign me (when the user is a project member), Move to project / Move to personal
(the existing dialogs, same rules as the buttons) and Delete (the existing confirm dialog). All use the page's
existing methods; nothing new on the server.

## Tests

- Unit: `tests/command-actions.test.ts` (visibility, order, All projects, shortcuts, handler fallback) and the
  shortcut matcher.
- Playwright: `tests/e2e/command-palette.spec.ts`: ⌘K/Ctrl+K opens and closes, arrows/Enter/Esc and focus return,
  filtering, a create action, a project switch, and a disabled tool's actions missing.
