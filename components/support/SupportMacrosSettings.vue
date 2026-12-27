<template>
  <SettingsSection
    id="macros"
    class="scroll-mt-16"
    title="Macros"
    description="Several changes and a reply under one name, run from a conversation or on several selected ones. Everyone who works in this project can use and edit them."
    data-testid="support-macros"
  >
    <template v-if="!draft" #actions>
      <Button size="sm" data-testid="support-macro-new" :disabled="isLoading || Boolean(error)" @click="startNew">
        <Icon name="lucide:plus" class="h-4 w-4" />
        New macro
      </Button>
    </template>

    <div v-if="isLoading" class="space-y-2 p-4">
      <Skeleton v-for="i in 2" :key="i" class="h-12 w-full" />
    </div>
    <div v-else-if="error" class="p-4 text-sm">
      <p class="mb-2 text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <form v-else-if="draft" class="grid gap-4 p-4" data-testid="support-macro-editor" @submit.prevent="save">
      <Field class="gap-2">
        <FieldLabel for="support-macro-name">Name</FieldLabel>
        <Input id="support-macro-name" v-model="draft.name" maxlength="80" placeholder="Refund sent" />
      </Field>

      <Field class="gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel for="support-macro-reply">Reply to the customer (optional)</FieldLabel>
          <select
            v-if="cannedResponses.length"
            :class="selectClasses + ' w-auto max-w-56 text-xs'"
            aria-label="Copy the text of a canned response"
            data-testid="support-macro-canned"
            @change="copyCannedResponse"
          >
            <option value="">Copy a canned response…</option>
            <option v-for="response in cannedResponses" :key="response.id" :value="response.id">
              {{ response.title }}
            </option>
          </select>
        </div>
        <Textarea
          id="support-macro-reply"
          v-model="draft.reply"
          rows="5"
          placeholder="Hi {{contact.name}}, your refund is on its way. {{agent.name}}"
        />
        <FieldDescription class="text-xs">
          On one conversation it opens in the editor, for you to check and send. On several, you confirm before it is
          sent.
        </FieldDescription>
      </Field>

      <div class="grid gap-4 sm:grid-cols-3">
        <Field class="gap-2">
          <FieldLabel for="support-macro-status">Status</FieldLabel>
          <select id="support-macro-status" v-model="draft.status" :class="selectClasses">
            <option value="">Don't change</option>
            <option v-for="(label, value) in statusLabels" :key="value" :value="value">{{ label }}</option>
          </select>
        </Field>
        <Field class="gap-2">
          <FieldLabel for="support-macro-priority">Priority</FieldLabel>
          <select id="support-macro-priority" v-model="draft.priority" :class="selectClasses">
            <option value="">Don't change</option>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
            <option value="none">No priority</option>
          </select>
        </Field>
        <Field class="gap-2">
          <FieldLabel for="support-macro-assignee">Assignee</FieldLabel>
          <select id="support-macro-assignee" v-model="draft.assignTo" :class="selectClasses">
            <option value="">Don't change</option>
            <option value="me">Whoever runs the macro</option>
            <option value="none">Nobody</option>
            <option v-if="formerAssignee" :value="draft.assignTo">{{ formerAssignee }} (no access)</option>
            <option v-for="person in members" :key="person.userId" :value="person.userId">
              {{ person.userName || person.userEmail }}
            </option>
          </select>
        </Field>
      </div>

      <Field v-if="tags.length" class="gap-2">
        <FieldLabel>Add tags</FieldLabel>
        <div class="flex flex-wrap gap-1.5" role="group" aria-label="Add tags">
          <button
            v-for="tag in tags"
            :key="tag.id"
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs hover:bg-accent disabled:opacity-50"
            :class="draft.addTagIds.includes(tag.id) ? 'border-primary bg-primary/10 font-medium' : ''"
            :aria-pressed="String(draft.addTagIds.includes(tag.id))"
            :disabled="!draft.addTagIds.includes(tag.id) && draft.addTagIds.length >= maxTags"
            :data-testid="`support-macro-tag-${tag.id}`"
            @click="toggleTag(tag.id)"
          >
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: tagColor(tag) }" />
            {{ tag.name }}
          </button>
        </div>
      </Field>
    </form>

    <p v-else-if="!macros.length" class="px-4 py-3 text-sm text-muted-foreground" data-testid="support-macros-none">
      No macros yet.
    </p>
    <div v-else class="divide-y">
      <div
        v-for="macro in macros"
        :key="macro.id"
        class="flex items-start justify-between gap-3 px-4 py-3"
        data-testid="support-macro-row"
      >
        <div class="min-w-0 space-y-0.5">
          <p class="text-sm font-medium">{{ macro.name }}</p>
          <p v-if="summary(macro)" class="text-[13px] text-muted-foreground">{{ summary(macro) }}</p>
          <p v-if="macro.reply" class="line-clamp-2 whitespace-pre-wrap text-[13px] text-muted-foreground">
            “{{ macro.reply }}”
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            data-testid="support-macro-edit"
            :aria-label="`Edit macro ${macro.name}`"
            :disabled="deletingId === macro.id"
            @click="edit(macro)"
          >
            <Icon name="lucide:pencil" class="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            data-testid="support-macro-delete"
            :aria-label="`Delete macro ${macro.name}`"
            :disabled="deletingId === macro.id"
            @click="remove(macro)"
          >
            <Icon name="lucide:trash-2" class="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>

    <template v-if="draft" #footer>
      <Button variant="outline" :disabled="isSaving" @click="draft = null">Cancel</Button>
      <Button data-testid="support-macro-save" :disabled="isSaving || !canSave" @click="save">
        <Icon v-if="isSaving" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
        {{ draft.id ? 'Save macro' : 'Add macro' }}
      </Button>
    </template>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { SUPPORT_MACRO_MAX_TAGS, SUPPORT_MACRO_STATUS_LABELS, supportMacroSummary } from '~/lib/support-macros'
import { supportTagColor } from '~/lib/support-tags'

/** Inbox settings → Macros (#41). */
export default {
  name: 'SupportMacrosSettings',

  props: {
    projectId: { type: String, required: true },
    members: { type: Array, default: () => [] },
    selectClasses: { type: String, default: '' },
  },

  data() {
    return {
      macros: [],
      tags: [],
      cannedResponses: [],
      isLoading: true,
      error: '',
      draft: null,
      isSaving: false,
      deletingId: null,
      statusLabels: SUPPORT_MACRO_STATUS_LABELS,
      maxTags: SUPPORT_MACRO_MAX_TAGS,
    }
  },

  computed: {
    canSave() {
      const { name, reply, status, priority, assignTo, addTagIds } = this.draft
      return Boolean(name.trim() && (reply.trim() || status || priority || assignTo || addTagIds.length))
    },

    /** The person a macro assigns to who can no longer open the project, so the choice does not look empty. */
    formerAssignee() {
      const { assignTo, assigneeName } = this.draft
      if (!assignTo || ['me', 'none'].includes(assignTo)) return ''
      return this.members.some((person) => person.userId === assignTo) ? '' : assigneeName || 'Former teammate'
    },
  },

  watch: {
    projectId() {
      this.draft = null
      void this.load()
    },
  },

  mounted() {
    void this.load()
  },

  methods: {
    summary: supportMacroSummary,
    tagColor: supportTagColor,

    async load() {
      const projectId = this.projectId
      this.isLoading = true
      this.error = ''
      try {
        const params = { projectId }
        const [macros, tags, canned] = await Promise.all([
          $fetch('/api/support/macros', { params }),
          $fetch('/api/support/tags', { params }),
          $fetch('/api/support/canned-responses', { params }),
        ])
        if (projectId !== this.projectId) return
        this.macros = macros?.data?.macros || []
        this.tags = tags?.data?.tags || []
        this.cannedResponses = canned?.data?.cannedResponses || []
      } catch (err) {
        if (projectId === this.projectId) this.error = apiErrorMessage(err, 'Could not load the macros.')
      } finally {
        if (projectId === this.projectId) this.isLoading = false
      }
    },

    startNew() {
      this.draft = { id: null, name: '', reply: '', status: '', priority: '', assignTo: '', addTagIds: [] }
    },

    edit(macro) {
      const { status = '', priority, assignTo = '', addTagIds = [] } = macro.actions
      this.draft = {
        id: macro.id,
        name: macro.name,
        reply: macro.reply || '',
        status,
        priority: priority === null ? 'none' : priority || '',
        assignTo,
        assigneeName: macro.assigneeName,
        addTagIds: [...addTagIds],
      }
    },

    toggleTag(id) {
      const { addTagIds } = this.draft
      this.draft.addTagIds = addTagIds.includes(id) ? addTagIds.filter((tagId) => tagId !== id) : [...addTagIds, id]
    },

    copyCannedResponse(event) {
      const response = this.cannedResponses.find((item) => item.id === event.target.value)
      event.target.value = ''
      if (!response) return
      const typed = this.draft.reply.trimEnd()
      this.draft.reply = typed ? `${typed}\n\n${response.body}` : response.body
    },

    async save() {
      if (this.isSaving || !this.canSave) return
      const projectId = this.projectId
      const { id, name, reply, status, priority, assignTo, addTagIds } = this.draft
      const actions = {}
      if (status) actions.status = status
      if (priority) actions.priority = priority === 'none' ? null : priority
      if (assignTo) actions.assignTo = assignTo
      if (addTagIds.length) actions.addTagIds = addTagIds
      const body = { name: name.trim(), actions, reply: reply.trim() || null }
      this.isSaving = true
      try {
        const response = id
          ? await $fetch(`/api/support/macros/${encodeURIComponent(id)}`, { method: 'PUT', body })
          : await $fetch('/api/support/macros', { method: 'POST', body: { ...body, projectId } })
        if (projectId !== this.projectId) return
        const saved = response?.data?.macro
        this.macros = [...this.macros.filter((macro) => macro.id !== saved.id), saved].sort((a, b) =>
          a.name.localeCompare(b.name)
        )
        this.draft = null
        toast.success(id ? 'Macro saved' : 'Macro added')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the macro'))
      } finally {
        this.isSaving = false
      }
    },

    async remove(macro) {
      if (!confirm(`Delete the macro ${macro.name}?`)) return
      this.deletingId = macro.id
      try {
        await $fetch(`/api/support/macros/${encodeURIComponent(macro.id)}`, { method: 'DELETE' })
        this.macros = this.macros.filter((item) => item.id !== macro.id)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the macro'))
      } finally {
        this.deletingId = null
      }
    },
  },
}
</script>
