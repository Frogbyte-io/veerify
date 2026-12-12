# Stage 12L: compact task panel

Issue #292. Stacked on #291 (12K, AI summary), which sits on #275 (12A UI). User feedback on the task side panel:
the top (Status, Assignees, Priority, Due, Labels, Epic rows) "takes too much space; move what you can to the full
view only", and "it should be simple to see that they can be clicked to edit them".

## Goal

The panel (`TaskDetailPanel`: the docked pane from 1024px and the phone sheet) shows a task's properties in two short
lines under the title instead of a six-row field list, each part plainly a control. The full view (`TaskFullView` /
`TaskFullModal`, the `/tasks/<key>` page) keeps every field as before.

## Layout (panel, full width)

1. Title.
2. **Property chips**, one wrapping row (`TaskDetailFields`): Status (with the Ready / Blocked badge inside),
   Assignees (avatars + the name, or the first name + `+N`), Due (red when overdue, amber today), Priority (signal
   icon + label). Each is a `TaskPropertyChip`: bordered pill with a chevron like the list's filter chips, hover
   background, pointer cursor, tooltip ("Change status"), focus ring; 32px tall on phones, 28px from `sm`. It opens
   its picker in a popover, on phones in a bottom sheet (like `TaskFilterChip`). Empty values are dashed chips:
   `+ Assignee`, `+ Due date`, `+ Priority`.
3. **Context line**, small and muted: Epic · area · labels, only the parts that are set, separated by `·`; each part is
   a link-styled button (underline on hover) that opens its picker (epic list; `TaskLabelPicker` for labels, shown as
   coloured dots + names). Missing epic / labels get small dashed `+ Epic` / `+ Label` buttons at the end of the line.
   The area part is a slot (`#area`) between epic and labels; Stage 12G (not in this stack) fills it (#287).
4. Summary (12K) and the clamped description.
5. Needs / Unlocks chip rows (12A's `TaskDependencies`, `grid` layout, in their own `<dl>` with an `auto` label
   column).
6. Waiting box (12A), comments, composer.

Compact pane (< 360px): title, the Status / Assignees / Due chips, Done and Open (unchanged otherwise). Hidden pane:
unchanged.

### Pickers

| Part      | Picker                                                                                  | Test ids kept                                                    |
| --------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Status    | `TaskFilterOptions` with status icons; Waiting asks why first (12A)                     | `task-detail-status`, `task-detail-status-<status>`              |
| Assignees | `TaskFilterOptions`, multiple, searchable; stays open                                   | `task-detail-assignees`, `task-detail-assignee-<id>`             |
| Due       | date input with Set (or Enter) + Today / Tomorrow / Next week (`dueQuickPicks`) + Clear | `task-detail-due` (chip), `-due-input`, `-due-set`, `-due-clear` |
| Priority  | `TaskFilterOptions` with priority icons                                                 | `task-detail-priority`, `task-detail-priority-<p>`               |
| Epic      | `TaskFilterOptions`, searchable, "No epic" first                                        | `task-detail-epic`, `task-detail-epic-<id>` / `-none`            |
| Labels    | `TaskLabelPicker` (search, create, toggle)                                              | `task-detail-labels`, `task-detail-labels-option-<n>`            |

`TaskFilterOptions` gains two additive options: `optionTestid` (a prefix, so the panel's pickers keep their test
ids) and a `lead` slot (icons before an option's label).

## Full view only

Start date, the full label editor (removable label chips), GitHub details (`TaskGithubBadges`; the header's issue
button and ⋯ → Open on GitHub stay), activity history. The panel never had start date, activity or the Agent
section; 12C's Agent section stays full-view only with "Copy agent prompt" in the panel's ⋯ menu when 12C lands
(#287).

## Choose fields… (`lib/task-pane.ts`)

- `PANE_PARTS`: status, assignees, due, priority, epic, labels, description, dependencies, comments (no `github`).
  `panePartsFor(personal)` drops assignees, epic and labels for personal tasks.
- Choose fields… shows one box with a switch per part (`TaskPanePartSwitch`, `task-pane-part-<key>`); the pane
  behind it updates live (no dimmed preview rows any more).
- Stored prefs get `v: 2`. `migratePaneOff` keeps every known key (each kept its meaning, so a part someone switched
  off stays off) and drops the retired `github`. Unit tests in `tests/task-pane.test.ts`.

## Files

- `components/tasks/TaskPropertyChip.vue` (new): chip / link trigger, popover or phone sheet, `picker` slot.
- `components/tasks/TaskDetailFields.vue`: rewritten as chips + context line.
- `components/tasks/TaskDetailPanel.vue`: new order, Choose fields… box, dependencies `<dl>`.
- `components/tasks/TaskFilterOptions.vue`: `optionTestid`, `lead` slot.
- `lib/task-pane.ts`, `tests/task-pane.test.ts`.
- Playwright: `tasks-panel-moves` (due via the picker), `tasks-pane`, `tasks-dependencies`, `tasks-summary` and new
  checks in `tasks-pane` for the chips, empty chips and the context line.

## Cross-stage (#287)

- 12L + 12G: the area in the panel's context line (`#area` slot of `TaskDetailFields`; a `PANE_PARTS` entry `area`
  and its switch).
- 12L + 12B: the checklist goes after Needs / Unlocks in the panel.
- 12L + 12C: the Agent section stays out of the panel; "Copy agent prompt" in the panel's ⋯ menu.

## Decisions made without the user

- Two small dashed `+ Epic` / `+ Label` buttons instead of one `+` with a menu: one click to the picker, and the
  label picker cannot be opened from another menu without changing it.
- Choose fields… lists all switches in one box and the pane updates live, instead of a switch next to each chip:
  chips have no label column to hold a switch.
- A typed due date is saved with Set or Enter, not on every `change`: Chrome reports each typed date segment as a
  change, so saving on change wrote half-typed dates. Quick choices reuse `dueQuickPicks` (the bulk bar's Today /
  Tomorrow / Next week). A date before the start date is refused by the server as before (toast).
- The chips are 28px from `sm` up and 32px on phones; the filter chips' 32px everywhere made the panel's two lines
  look heavy next to the 18px title.
- Epic and labels each have one picker in a fixed place (epic first, labels last, `·` only between set parts), so
  adding the first label or removing the last does not swap the open picker for another one.
- Assignee picks made while a save is in flight wait in a small queue and are applied one by one (the picker stays
  open for several picks; the panel refuses a second save of the same field meanwhile).
- `TaskDetailFields` keeps its name (only the panel uses it) so 12B / 12G / 12C merges touch one known file.
