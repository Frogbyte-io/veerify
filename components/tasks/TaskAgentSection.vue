<template>
  <section class="space-y-2" data-testid="task-agent">
    <h3 class="flex items-center gap-2 text-sm font-semibold">
      <slot name="switch" />Agent
      <span class="ml-auto text-xs font-normal text-muted-foreground" data-testid="task-agent-status">{{
        statusText
      }}</span>
    </h3>

    <div v-if="loading && !data" class="space-y-2" data-testid="task-agent-loading">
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
 * (`/api/tasks/projects/<space>/<id>`); `version` (the task's `updatedAt`) reloads the prompt when the task changes.
 * The parent's ⋯ → Copy agent prompt calls `copyPrompt()`.
 */
export default {
  name: 'TaskAgentSection',
  props: {
    api: { type: String, required: true },
    taskKey: { type: String, default: '' },
    version: { type: String, default: '' },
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
      this.load({ quiet: true })
    },
  },
  mounted() {
    this.load()
  },
  beforeUnmount() {
    this.request++
  },
  methods: {
    async load({ quiet = false } = {}) {
      if (!this.api) return
      const request = ++this.request
      const api = this.api
      if (!quiet) this.loading = true
      this.error = ''
      try {
        const response = await $fetch(`${api}/agent-prompt`)
        if (request !== this.request) return
        // An open, unedited draft follows the new prompt; an edited one is kept as it is.
        if (this.editing && this.data && this.draft === this.data.prompt) this.draft = response.data.prompt
        this.data = response.data
        return response.data
      } catch (err) {
        if (request !== this.request) return
        // A quiet refresh keeps the prompt shown.
        if (!quiet || !this.data) this.error = apiErrorMessage(err, 'Could not load the agent prompt')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    openEditor() {
      if (!this.data) return
      this.draft = this.data.prompt
      this.editing = true
    },
    /**
     * Copies `text` (the built prompt by default, read first when not loaded yet). When the browser blocks the
     * clipboard, the editor opens with the text selected so it can be copied by hand.
     */
    async copyPrompt(text) {
      let value = text
      if (value === undefined) {
        const loaded = this.data || (await this.load())
        if (!loaded) {
          toast.error('Could not load the agent prompt')
          return
        }
        value = loaded.prompt
      }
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
