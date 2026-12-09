<template>
  <PageContainer>
    <PageHeader title="Contacts" description="People who have written to your inbox">
      <template #actions>
        <div class="relative w-full sm:w-72">
          <Icon
            name="lucide:search"
            class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
          />
          <Input v-model="search" placeholder="Search by name or email" class="pl-9" @input="onSearchInput" />
        </div>
      </template>
    </PageHeader>

    <!-- Loading -->
    <div v-if="isLoading" class="divide-y overflow-hidden rounded-lg border bg-card">
      <div v-for="i in 6" :key="i" class="flex items-center gap-3 px-4 py-3">
        <Skeleton class="h-8 w-8 shrink-0 rounded-full" />
        <div class="min-w-0 flex-1 space-y-1.5">
          <Skeleton class="h-4 w-40" />
          <Skeleton class="h-3 w-56" />
        </div>
        <Skeleton class="h-3 w-16" />
      </div>
    </div>

    <!-- Inbox switched off for this project -->
    <Empty v-else-if="supportDisabled" class="border" data-testid="support-disabled">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name="lucide:life-buoy" /></EmptyMedia>
        <EmptyTitle class="text-[15px] font-semibold">Inbox is switched off for this project</EmptyTitle>
        <EmptyDescription v-if="projectRole === 'admin'">Switch it on under Project settings, Tools.</EmptyDescription>
        <EmptyDescription v-else class="flex items-center justify-center gap-1.5">
          <Icon name="lucide:lock" class="w-3.5 h-3.5" />
          Project admins can switch Inbox on.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent v-if="projectRole === 'admin'">
        <Button as-child variant="outline">
          <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
        </Button>
      </EmptyContent>
    </Empty>

    <!-- Error -->
    <Empty v-else-if="error" class="border" role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name="lucide:alert-circle" class="text-destructive" /></EmptyMedia>
        <EmptyTitle class="text-[15px] font-semibold">Failed to load contacts</EmptyTitle>
        <EmptyDescription>{{ error }}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" @click="initProjectContext">
          <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
          Try again
        </Button>
      </EmptyContent>
    </Empty>

    <!-- Empty state -->
    <Empty v-else-if="contacts.length === 0" class="border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name="lucide:users" /></EmptyMedia>
        <EmptyTitle class="text-[15px] font-semibold">
          {{ search ? 'No contacts match your search' : 'No contacts yet' }}
        </EmptyTitle>
        <EmptyDescription>
          Contacts appear here once someone reaches out to your project through your inbox.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>

    <!-- List -->
    <div v-else class="space-y-3">
      <div class="divide-y overflow-hidden rounded-lg border bg-card">
        <NuxtLink
          v-for="item in contacts"
          :key="item.id"
          :to="`/inbox/contacts/${item.id}`"
          prefetch-on="interaction"
          class="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors"
        >
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <Avatar class="h-8 w-8 shrink-0">
              <AvatarFallback>{{ initials(item.name || item.email) }}</AvatarFallback>
            </Avatar>
            <div class="min-w-0">
              <p class="text-sm font-medium truncate">{{ item.name || item.email || 'Unnamed contact' }}</p>
              <p v-if="item.name && item.email" class="text-[13px] text-muted-foreground truncate">
                {{ item.email }}
              </p>
            </div>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <Badge v-if="item.blockedAt" variant="danger">Blocked</Badge>
            <span class="text-xs text-muted-foreground">{{ formatDate(item.createdAt) }}</span>
            <Icon name="lucide:chevron-right" class="w-4 h-4 text-muted-foreground" />
          </div>
        </NuxtLink>
      </div>

      <div v-if="hasMore" class="flex justify-center">
        <Button variant="outline" size="sm" :disabled="isLoadingMore" @click="loadContacts(false)">
          <Icon v-if="isLoadingMore" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
          {{ isLoadingMore ? 'Loading...' : 'Load more' }}
        </Button>
      </div>
    </div>
  </PageContainer>
</template>

<script>
import { loadActiveProject } from '~/lib/active-project'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'
const SEARCH_DEBOUNCE_MS = 300

export default {
  name: 'SupportContactsPage',

  data() {
    return {
      activeProjectId: '',
      projectRole: null,
      supportDisabled: false,
      contacts: [],
      isLoading: true,
      isLoadingMore: false,
      error: null,
      search: '',
      nextCursor: null,
      hasMore: false,
      searchDebounceTimer: null,
    }
  },

  created() {
    useHead({ title: 'Contacts · Inbox' })
  },
  async mounted() {
    await this.initProjectContext()
    if (import.meta.client) {
      window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
    }
  },

  beforeUnmount() {
    if (import.meta.client) {
      window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
    }
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer)
  },

  methods: {
    async handleActiveProjectChanged() {
      await this.initProjectContext()
    },

    async initProjectContext() {
      this.isLoading = true
      this.error = null

      try {
        const activeContext = await loadActiveProject()
        const activeProjectData = activeContext?.project

        if (!activeProjectData?.id) {
          this.error = 'No active project found'
          this.isLoading = false
          return
        }

        this.activeProjectId = activeProjectData.id
        this.projectRole = activeProjectData.role || null
        this.supportDisabled = activeContext.modules?.supportEnabled === false
        if (this.supportDisabled) {
          this.isLoading = false
          return
        }
        await this.loadContacts(true)
      } catch {
        this.error = 'Something went wrong. Please try again.'
        this.isLoading = false
      }
    },

    onSearchInput() {
      if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer)
      this.searchDebounceTimer = setTimeout(() => {
        this.loadContacts(true)
      }, SEARCH_DEBOUNCE_MS)
    },

    async loadContacts(reset) {
      if (!this.activeProjectId) return

      if (reset) {
        this.isLoading = true
        this.nextCursor = null
      } else {
        this.isLoadingMore = true
      }
      this.error = null

      try {
        const response = await $fetch('/api/support/contacts', {
          params: {
            projectId: this.activeProjectId,
            search: this.search || undefined,
            limit: 25,
            cursor: reset ? undefined : this.nextCursor || undefined,
          },
        })

        const page = response?.data?.contacts || []
        this.contacts = reset ? page : [...this.contacts, ...page]
        this.hasMore = Boolean(response?.data?.hasMore)
        this.nextCursor = response?.data?.nextCursor || null
      } catch {
        this.error = 'Something went wrong. Please try again.'
      } finally {
        this.isLoading = false
        this.isLoadingMore = false
      }
    },

    initials(value) {
      if (!value) return '?'
      const parts = value.trim().split(/\s+/)
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
    },

    formatDate(date) {
      if (!date) return ''
      const d = new Date(date)
      const now = new Date()
      const diffMs = now.getTime() - d.getTime()
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

      if (diffDays === 0) return 'Today'
      if (diffDays === 1) return 'Yesterday'
      if (diffDays < 7) return `${diffDays} days ago`
      if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`
      return d.toLocaleDateString()
    },
  },
}
</script>
