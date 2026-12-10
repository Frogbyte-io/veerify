/**
 * Shared state of the command palette (⌘K / Ctrl+K), mounted once in `layouts/dashboard.vue`.
 *
 * Pages add to it while they are open: "This page" actions, and handlers for create actions they can run in
 * place (the Tasks board opens its own quick-create for "New task" instead of navigating). A page registers with
 * `setPageCommands(this, …)` whenever its commands change and calls `clearPageCommands(this)` on unmount; only
 * the latest owner's commands are kept, so a page leaving late never removes the next page's.
 *
 * The registry of actions themselves lives in `lib/command-actions.ts`.
 */
import { markRaw, reactive } from 'vue'

export interface PageCommand {
  id: string
  title: string
  icon: string
  /** Extra words that match while typing. */
  keywords?: string[]
  /** Keys shown next to the action, e.g. `['N']`. */
  shortcut?: string[]
  /** Opens a dialog of the page: the palette then doesn't hand focus back to where it was. */
  opensDialog?: boolean
  run: () => void | Promise<void>
}

/** Runs a create action in place; it always opens the page's own dialog. */
export interface PageHandler {
  /** `text`: what was typed, for actions that start from it (New task from a search). */
  run: (text?: string) => void | Promise<void>
  /** Shown next to the action while this page handles it (the page's own shortcut for it). */
  shortcut?: string[]
}

export interface PageCommands {
  actions?: PageCommand[]
  /** By handler name (`CommandRun.handler` in `lib/command-actions.ts`). */
  handlers?: Record<string, PageHandler>
}

export const commandPalette = reactive({
  open: false,
  page: { actions: [], handlers: {} } as Required<PageCommands>,
})

let pageOwner: unknown = null

export function setPageCommands(owner: unknown, commands: PageCommands) {
  // Module state is shared by every server request: pages register in the browser only.
  if (typeof window === 'undefined') return
  pageOwner = owner
  // Functions and component state are not made deeply reactive.
  commandPalette.page = markRaw({ actions: commands.actions ?? [], handlers: commands.handlers ?? {} })
}

export function clearPageCommands(owner: unknown) {
  if (pageOwner !== owner) return
  pageOwner = null
  commandPalette.page = markRaw({ actions: [], handlers: {} })
}

export function openCommandPalette() {
  commandPalette.open = true
}

export function closeCommandPalette() {
  commandPalette.open = false
}

/** ⌘K on macOS, Ctrl+K elsewhere (either is accepted everywhere). Works while typing in a field. */
export function isCommandPaletteShortcut(event: {
  key: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false
  if (event.key === 'k' || event.key === 'K') return true
  // Non-Latin layouts (Cyrillic, Greek…) still mean the K key; a Latin layout that puts another letter there doesn't.
  return event.code === 'KeyK' && !/^[a-z]$/i.test(event.key)
}

/** The modifier label for the shortcut hint: ⌘ on Apple devices, Ctrl elsewhere. */
export function paletteModifierLabel(platform: string): string {
  return /Mac|iPhone|iPad/.test(platform) ? '⌘' : 'Ctrl'
}
