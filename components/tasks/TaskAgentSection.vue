<template>
  <section :class="headless ? 'hidden' : 'space-y-2'" :data-testid="headless ? null : 'task-agent'">
    <template v-if="!headless">
      <h3 class="flex items-center gap-2 text-sm font-semibold">
        <slot name="switch" />Agent
        <span class="ml-auto text-xs font-normal text-muted-foreground" data-testid="task-agent-status">{{
          statusText
        }}</span>
      </h3>

      <div v-if="!data && !error" class="space-y-2" data-testid="task-agent-loading">
        <Skeleton class="h-20 w-full" />
        <Skeleton class="h-7 w-48" />
      </div>
      <div v-else-if="error && !data" class="flex items-center gap-2 text-sm" data-testid="task-agent-error">
        <span class="text-destructive">{{ error }}</span>
        <Button variant="outline" size="sm" @click="load()">Retry</Button>
      </div>
      <div v-else-if="data" class="space-y-2">
        <pre
          class="max-h-32 overflow-hidden whitespace-pre-wrap break-words rounded-md border bg-muted/40 px-2.5 py-2 font-mono text-xs leading-relaxed text-muted-foreground"
          data-testid="task-agent-preview"
          >{{ preview }}</pre
        >
        <div class="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" data-testid="task-agent-copy" @click="copyPrompt()">
            <Icon name="lucide:copy" class="mr-1.5 h-3.5 w-3.5" />Copy prompt
          </Button>
          <Button variant="ghost" size="sm" data-testid="task-agent-edit" @click="openEditor()">Edit</Button>
          <Button
            v-if="data.handoff.available"
            size="sm"
            :disabled="starting"
            data-testid="task-agent-start"
            @click="start()"
          >
            <Icon
              :name="starting ? 'lucide:loader-2' : 'lucide:play'"
              class="mr-1.5 h-3.5 w-3.5"
              :class="starting ? 'animate-spin' : ''"
            />
            {{ startLabel }}
          </Button>
        </div>
        <p v-if="data.lastHandoff" class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant="success" data-testid="task-agent-handed">
            <Icon name="lucide:check" class="mr-1 h-3 w-3" />Handed to {{ data.lastHandoff.agent || 'agent' }}
          </Badge>
          <span>{{ handedDetail }}</span>
        </p>
        <p v-if="!data.handoff.available" class="text-xs text-muted-foreground" data-testid="task-agent-reason">
          {{ data.handoff.message }}
          <NuxtLink
            v-if="data.handoff.setupUrl"
            :to="data.handoff.setupUrl"
            class="underline underline-offset-2 hover:text-foreground"
            data-testid="task-agent-setup"
            >Set up agent handoff</NuxtLink
          >
        </p>
      </div>
    </template>

    <Dialog :open="editing" @update:open="editing = $event">
      <DialogContent class="flex max-h-[90dvh] flex-col gap-3 sm:max-w-[640px]" data-testid="task-agent-dialog">
        <DialogHeader>
          <DialogTitle>Agent prompt · {{ taskKey }}</DialogTitle>
          <DialogDescription>
            Built from the task. Edits apply to this copy or handoff only; change the task to keep them.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          ref="editor"
          v-model="draft"
          :maxlength="maxLength"
          aria-label="Agent prompt"
          class="min-h-[40dvh] flex-1 resize-none font-mono text-xs"
          data-testid="task-agent-text"
        />
        <DialogFooter class="flex-row flex-wrap items-center gap-2 sm:justify-between">
          <span class="text-xs text-muted-foreground">
            <button
              v-if="edited"
              type="button"
              class="underline underline-offset-2 hover:text-foreground"
              data-testid="task-agent-reset"
              @click="draft = data ? data.prompt : ''"
            >
              Undo edits
            </button>
            <template v-else>{{ statusText }}</template>
          </span>
          <span class="flex gap-2">
            <Button variant="outline" size="sm" data-testid="task-agent-dialog-copy" @click="copyPrompt(draft)">
              <Icon name="lucide:copy" class="mr-1.5 h-3.5 w-3.5" />Copy
            </Button>
            <Button
              v-if="data && data.handoff.available"
              size="sm"
              :disabled="starting || !draft.trim()"
              data-testid="task-agent-dialog-start"
              @click="start(draft)"
            >
              <Icon name="lucide:play" class="mr-1.5 h-3.5 w-3.5" />{{ startLabel }}
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { AGENT_PROMPT_MAX_LENGTH, agentStartLabel } from '~/lib/agent-prompt'
import { apiErrorMessage } from '~/lib/api-error'
import { formatRelative } from '~/lib/status-monitors'

/** Lines of the prompt shown in the section; the rest is in Edit. */
const PREVIEW_LINES = 5

/**
 * The Agent section of a task (Stage 12C): the prompt an agent gets (`GET …/agent-prompt`, the same text the agent
 * handoff sends), Copy, Edit (a dialog; edits apply to that copy or handoff only) and Start, shown only when the task
 * can be handed to the workspace agent now; otherwise one line says why. `api` is the task's route
 * (`/api/tasks/projects/<space>/<id>`); `version` (the task's `updatedAt`) marks the prompt stale when the task
 * changes (as does `refresh()`, for links and handoffs). A stale prompt is read again only while the section is on
 * screen, or on Copy / Edit; Start sends the server's own prompt anyway.
 *
 * The parent's ⋯ → Copy agent prompt calls `copyPrompt()`. `headless` renders only the Edit dialog (the copy
 * fallback) and reads nothing until asked: for that menu item when the section itself is not shown.
 */
export default {
  name: 'TaskAgentSection',
  props: {
    api: { type: String, required: true },
    taskKey: { type: String, default: '' },
    version: { type: String, default: '' },
    headless: { type: Boolean, default: false },
  },
  emits: ['handed'],
  data() {
    return {
      data: null,
      loading: false,
      error: '',
      request: 0,
      editing: false,
      draft: '',
      starting: false,
      /** On screen now (always false when headless). */
      visible: false,
      /** The task changed since the prompt was read. */
      stale: false,
      /** Counts task changes, so a read that started before one does not clear `stale`. */
      changes: 0,
    }
  },
  computed: {
    maxLength() {
      return AGENT_PROMPT_MAX_LENGTH
    },
    preview() {
      const lines = (this.data?.prompt || '').split('\n')
      return lines.length > PREVIEW_LINES ? `${lines.slice(0, PREVIEW_LINES).join('\n')}\n…` : lines.join('\n')
    },
    startLabel() {
      const label = agentStartLabel(this.data?.handoff.agentName)
      return this.data?.lastHandoff ? 'Start again' : label
    },
    statusText() {
      if (!this.data) return ''
      return this.data.handoff.agentName ? `${this.data.handoff.agentName} connected` : 'No agent connected'
    },
    handedDetail() {
      const last = this.data?.lastHandoff
      if (!last) return ''
      const by = last.byName ? `by ${last.byName} · ` : ''
      return `${by}${formatRelative(last.at)}. The agent reports back as a comment.`
    },
    edited() {
      return Boolean(this.data) && this.draft !== this.data.prompt
    },
  },
  watch: {
    version() {
      this.refresh()
    },
  },
  mounted() {
    if (this.headless) return
    if (typeof IntersectionObserver === 'undefined') {
      this.visible = true
      this.load()
      return
    }
    this.observer = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting)
      if (visible === this.visible) return
      this.visible = visible
      if (visible && (!this.data || this.stale) && !this.loading) this.load({ quiet: Boolean(this.data) })
    })
    this.observer.observe(this.$el)
  },
  beforeUnmount() {
    this.unmounted = true
    this.request++
    this.observer?.disconnect()
  },
  methods: {
    /** The task (or its links, epic, handoffs) changed: read the prompt again now if it is on screen, else later. */
    refresh() {
      this.changes++
      // An open dialog follows too, so its draft, Undo edits and Start compare with the current prompt.
      if ((this.visible && !this.headless) || this.editing) this.load({ quiet: true })
      else if (this.data) this.stale = true
    },
    /**
     * Reads the prompt. Resolves with it, or undefined when the read failed; a read overtaken by a newer one resolves
     * with the newer one's result, so callers waiting for it (Copy) are not left without a prompt.
     */
    load(options) {
      const promise = this.read(options)
      this.current = promise
      return promise
    },
    async read({ quiet = false } = {}) {
      if (!this.api) return
      const request = ++this.request
      const changes = this.changes
      const api = this.api
      if (!quiet) this.loading = true
      this.error = ''
      try {
        const response = await $fetch(`${api}/agent-prompt`)
        if (request !== this.request) return this.unmounted ? undefined : this.current
        // An open, unedited draft follows the new prompt; an edited one is kept as it is.
        if (this.editing && this.data && this.draft === this.data.prompt) this.draft = response.data.prompt
        this.data = response.data
        // A change while this read was on its way still needs another read.
        if (changes === this.changes) this.stale = false
        return response.data
      } catch (err) {
        if (request !== this.request) return this.unmounted ? undefined : this.current
        // A quiet refresh keeps the prompt shown.
        if (!quiet || !this.data) this.error = apiErrorMessage(err, 'Could not load the agent prompt')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async openEditor() {
      if (!this.data) return
      if (this.stale) await this.load({ quiet: true })
      this.draft = this.data.prompt
      this.editing = true
    },
    /**
     * Copies `text` (the built prompt by default, read first when not loaded or stale). Call it straight from the
     * click: a prompt still to be read goes to the clipboard as a pending `ClipboardItem`, which keeps the click's
     * permission (Safari, Firefox refuse a plain write after an await). When the browser blocks the clipboard, the
     * editor opens with the text selected so it can be copied by hand.
     */
    async copyPrompt(text) {
      if (text !== undefined || (this.data && !this.stale)) {
        await this.writeClipboard(text !== undefined ? text : this.data.prompt)
        return
      }
      // A failed re-read of a stale prompt still copies the one already shown.
      const pending = this.load({ quiet: Boolean(this.data) }).then((loaded) => {
        const prompt = loaded?.prompt ?? this.data?.prompt
        if (prompt === undefined) throw new Error('Could not load the agent prompt')
        return prompt
      })
      // Without a handler, a failed read would also be reported as unhandled while the clipboard waits for it.
      pending.catch(() => {})
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        try {
          const blob = pending.then((value) => new Blob([value], { type: 'text/plain' }))
          blob.catch(() => {})
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
          toast.success('Prompt copied')
          return
        } catch {
          // Not supported this way, or refused: the plain write and the manual fallback below.
        }
      }
      let value
      try {
        value = await pending
      } catch {
        toast.error('Could not load the agent prompt')
        return
      }
      await this.writeClipboard(value)
    },
    async writeClipboard(value) {
      try {
        await navigator.clipboard.writeText(value)
        toast.success('Prompt copied')
      } catch {
        this.draft = value
        this.editing = true
        this.$nextTick(() => {
          const el = this.$refs.editor?.$el || this.$refs.editor
          el?.focus?.()
          el?.select?.()
        })
        toast.error('Copy is blocked here. The text is selected: press Ctrl+C or ⌘C.')
      }
    },
    async start(edited) {
      if (this.starting || !this.data?.handoff.available) return
      const prompt = edited !== undefined && edited !== this.data.prompt ? edited : undefined
      this.starting = true
      try {
        const response = await $fetch(`${this.api}/agent-handoff`, {
          method: 'POST',
          body: prompt !== undefined ? { prompt } : {},
        })
        this.editing = false
        toast.success(`Sent ${this.taskKey || 'the task'} to ${response.data.agent}. It reports back as a comment.`)
        this.$emit('handed', response.data)
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not hand the task to the agent'))
        // The reason may have changed (webhook removed, task done): show what is true now.
        this.load({ quiet: true })
      } finally {
        this.starting = false
      }
    },
  },
}
</script>
