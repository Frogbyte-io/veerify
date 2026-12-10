# UI component library

Veerify's dashboard is compact and flat. This page is the reference for building screens. The live gallery is
`/dev/ui` (only in `yarn dev`).

## Decisions

| Area      | Choice                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------------- |
| Neutrals  | Slate: hue 255, faint chroma. `background < card < muted/accent < border < input`                                    |
| Primary   | Calm blue `oklch(0.53 0.17 258)` light, `oklch(0.62 0.165 258)` dark                                                 |
| Status    | `success`, `warning`, `destructive`, `info` tokens (Tailwind `text-success`, etc.)                                   |
| Density   | 32px controls (`h-8`), 12px row padding, 14px text, 13px secondary text                                              |
| Radius    | `--radius: 0.5rem`: controls `rounded-md` (6px), panels `rounded-lg` (8px)                                           |
| Elevation | Flat. Borders only; shadows on popovers, menus, dialogs, sheets and toasts (form controls keep shadcn's `shadow-xs`) |
| Type      | Geist (sans), Geist Mono (code, ids, numbers in tables). Page titles 22px semibold                                   |

## Rules

1. **No nested cards.** A surface (border + background) never sits inside another surface. Inside a panel, separate
   items with hairlines (`divide-y`, `border-t`), spacing or a muted background, not another bordered box.
2. **One panel per section.** Settings and forms use `SettingsSection` + `SettingsRow` (below). A page is a
   `PageContainer` with a `PageHeader` followed by sections; do not wrap a whole page in a `Card`.
3. **Flat.** No `shadow-md`/`shadow-lg` on in-page surfaces and no hover lift (`hover:-translate-y-*`). Hover is a
   background change (`hover:bg-accent`/`hover:bg-muted/50`).
4. **Compact.** Use component defaults (`Button` is 32px, `size="sm"` 28px). Panel padding `p-4`, rows `px-4 py-3`,
   gaps between sections `gap-5`/`gap-6`. Avoid `p-6`/`p-8` except on empty states.
5. **Tokens, not raw colours.** Use `Badge` variants `success`, `warning`, `info`, `danger`, `muted` (soft tint) for
   status. Do not write `bg-green-100 text-green-800 dark:…`. Brand/data colours that users pick (project colours,
   status colours from the DB) are the exception.
6. **Icons are muted and unboxed** in rows and lists (`text-muted-foreground`, `h-4 w-4`). The tinted icon tile is
   reserved for empty states (`Empty` with `EmptyMedia variant="icon"`).
7. Headings: page `PageHeader` (22px), section `text-[15px] font-semibold` (from `SettingsSection`), row `text-sm
font-medium`. Descriptions `text-[13px] text-muted-foreground`.

## Layout components (`components/page/`)

| Component         | Use                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `PageContainer`   | Width (`default`, `narrow`, `full`) and vertical rhythm of a dashboard page                                                |
| `PageHeader`      | Title, description, back link, actions                                                                                     |
| `SettingsTabs`    | Settings sub-navigation: plain list on desktop, underline tabs on phones                                                   |
| `SettingsSection` | Heading + description + one panel. Props: `padded`, `bare`, `tone="danger"`, `layout="columns"`; slots `actions`, `footer` |
| `SettingsRow`     | Row in a section panel: `icon`, `label`, `description`, control in the default slot, `muted`, `stack`                      |

```vue
<SettingsSection title="Notifications" description="Choose what we email you about.">
  <SettingsRow icon="lucide:message-square" label="New feedback" description="When someone posts feedback.">
    <Switch v-model="prefs.feedback" aria-label="New feedback" />
  </SettingsRow>
  <SettingsRow label="Digest" description="A daily summary instead of single emails." stack>
    <Select v-model="prefs.digest">…</Select>
  </SettingsRow>
</SettingsSection>

<SettingsSection title="Profile" padded>
  <FieldGroup>
    <Field>
      <FieldLabel for="name">Name</FieldLabel>
      <Input id="name" v-model="name" />
    </Field>
  </FieldGroup>
  <template #footer>
    <Button :disabled="saving" @click="save">Save</Button>
  </template>
</SettingsSection>

<SettingsSection title="Delete project" tone="danger" padded>…</SettingsSection>
```

Lists of records inside a section: `SettingsSection` with `SettingsRow`s, or `bare` with a `Table` wrapped in
`rounded-lg border`. Item-like lists outside settings can use the shadcn `Item` components (`ItemGroup`, `Item`,
`ItemContent`, `ItemTitle`, `ItemDescription`, `ItemActions`, `ItemSeparator`).

`Card` is still available for stand-alone tiles (an overview metric, a grid of choices). A `Card` must not contain
another `Card` or bordered box, and must not sit inside a `SettingsSection`.

## shadcn-vue components (`components/ui/`)

Generated with `npx shadcn-vue@latest add <name>` (shadcn-vue 2.9, reka-ui 2.12, New York style). Available: alert,
avatar, badge, button, button-group, card, checkbox, dialog, dropdown-menu, empty, field, input, input-group, item,
kbd, label, popover, radio-group, scroll-area, select, separator, sheet, sidebar, skeleton, sonner, spinner, switch,
table, tabs, textarea, toggle, toggle-group, tooltip.

After regenerating, check these local changes are still there (the CLI overwrites them):

- Imports: `cn` from `@/lib/utils` (the CLI may write `from "cn"`), icons from `lucide-vue-next`.
- Density: `button` default `h-8`, `sm` `h-7`, `lg` `h-9`, `icon` `size-8`; `input`, `input-group`, `select`
  trigger, `toggle`, `tabs` list `h-8`; `table` head `h-9 px-3 text-muted-foreground`, cells `px-3 py-2`; `item`
  default `py-3 px-4 gap-3`.
- `card`: `rounded-lg py-4 gap-4`, no shadow; header/content/footer `px-4`. `dialog` content `p-5`.
- `badge`: `rounded-md px-1.5`, plus the soft `success`/`warning`/`info`/`danger`/`muted` variants.
- `sheet/SheetContent.vue`: `showCloseButton` prop (default `true`); `false` keeps the close button for screen
  readers only (`sr-only`). Slides in 200 ms and out 150 ms, `ease-out` (upstream: 500 / 300 ms, which feels slow on
  phones).
- `sidebar/SidebarProvider.vue`: keeps the open state in `localStorage` (our version, not upstream's cookie).
- `command/Command.vue`: filters again when items mount while a search is typed (the command palette's record search
  results arrive after the text changed); upstream filters only on text changes. It also ignores spaces around the typed text
  (upstream compares the raw text, so a trailing space hid every result).
