<template>
  <div v-if="found" class="space-y-1" data-testid="task-inbox-conversation">
    <span class="text-xs text-muted-foreground">Inbox conversation</span>
    <NuxtLink
      :to="link"
      class="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent"
      data-testid="task-inbox-conversation-link"
      @click.prevent="open"
    >
      <Icon name="lucide:inbox" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 truncate">{{ found.subject || 'No subject' }}</span>
    </NuxtLink>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { activeProjectStore, invalidateActiveProject } from '~/lib/active-project'
import { apiErrorMessage } from '~/lib/api-error'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'

/**
 * The Inbox conversation a task was created from. Shown only to people who can open that conversation (its own
 * route checks the inbox); for everyone else nothing shows.
 */
export default {
  name: 'TaskInboxConversation',
  props: { conversationId: { type: String, required: true } },
  data() {
    return { found: null, request: 0 }
  },
  computed: {
    link() {
      const query = { conversationId: this.found.id }
      if (this.found.inboxId) query.inboxId = this.found.inboxId
      return { path: '/inbox', query }
    },
  },
  watch: {
    conversationId() {
      this.found = null
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    /**
     * The Inbox page starts from the active project, so a conversation of another project (whose Inbox may be off or
     * show other inboxes) is opened by switching to its project first, as the Inbox's own "open in project" does.
     * All projects shows every project's conversations and stays as it is.
     */
    async open() {
      const projectId = this.found?.projectId
      const context = activeProjectStore.context
      const switchTo = projectId && context?.scope !== 'all' && context?.project?.id !== projectId
      if (switchTo) {
        try {
          await $fetch('/api/projects/active', { method: 'POST', body: { projectId } })
          clearDashboardBootstrapCache()
          invalidateActiveProject()
        } catch (err) {
          toast.error(apiErrorMessage(err, 'Could not switch to the conversation’s project'))
          return
        }
      }
      await navigateTo(this.link)
      // The sidebar and project switcher follow the switch.
      if (switchTo) window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: { projectId } }))
    },
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`/api/support/conversations/${encodeURIComponent(this.conversationId)}`)
        if (request === this.request) this.found = response.data?.conversation || null
      } catch {
        // No access (or gone): show nothing.
        if (request === this.request) this.found = null
      }
    },
  },
}
</script>
