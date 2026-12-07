<template>
  <div v-if="found" class="space-y-1" data-testid="task-inbox-conversation">
    <span class="text-xs text-muted-foreground">Inbox conversation</span>
    <NuxtLink
      :to="link"
      class="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent"
      data-testid="task-inbox-conversation-link"
    >
      <Icon name="lucide:inbox" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 truncate">{{ found.subject || 'No subject' }}</span>
    </NuxtLink>
  </div>
</template>

<script>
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
