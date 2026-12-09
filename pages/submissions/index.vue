<template>
  <PageContainer>
    <PageHeader title="My Submissions" description="All feedback you've submitted across projects" />

    <!-- Loading: filter row, then the list -->
    <div v-if="isLoading" class="space-y-4">
      <div class="flex items-center gap-2">
        <Skeleton v-for="n in 4" :key="n" class="h-8 w-20" />
      </div>
      <div class="divide-y overflow-hidden rounded-lg border bg-card">
        <div v-for="n in 4" :key="n" class="flex items-center justify-between gap-4 px-4 py-3">
          <div class="flex-1 space-y-2">
            <Skeleton class="h-4 w-1/2" />
            <Skeleton class="h-3.5 w-3/4" />
            <Skeleton class="h-3 w-1/3" />
          </div>
          <Skeleton class="h-5 w-16" />
        </div>
      </div>
    </div>

    <!-- Error -->
    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <Icon name="lucide:alert-circle" class="mx-auto mb-2 h-6 w-6 text-destructive" />
      <p class="mb-2 text-sm font-medium">Failed to load submissions</p>
      <p class="text-sm text-muted-foreground mb-4">{{ error }}</p>
      <Button variant="outline" @click="loadSubmissions">
        <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
        Try again
      </Button>
    </div>

    <!-- Empty state -->
    <div v-else-if="submissions.length === 0" class="rounded-lg border bg-card px-4 py-12 text-center">
      <div class="mb-3 flex justify-center">
        <div class="flex size-10 items-center justify-center rounded-lg bg-muted">
          <Icon name="lucide:message-square" class="h-5 w-5 text-muted-foreground" />
        </div>
      </div>
      <p class="mb-1 font-medium">No submissions yet</p>
      <p class="text-sm text-muted-foreground max-w-sm mx-auto">
        When you submit feedback on public boards, your submissions will appear here so you can track their progress.
      </p>
    </div>

    <!-- Submissions list -->
    <div v-else class="space-y-4">
      <!-- Status filter -->
      <div class="flex items-center gap-2 flex-wrap">
        <Button
          v-for="filter in statusFilters"
          :key="filter.value"
          :variant="activeFilter === filter.value ? 'default' : 'outline'"
          size="sm"
          @click="activeFilter = filter.value"
        >
          {{ filter.label }}
          <Badge v-if="filter.count > 0" variant="secondary" class="ml-1.5 text-xs">
            {{ filter.count }}
          </Badge>
        </Button>
      </div>

      <!-- List -->
      <div class="divide-y overflow-hidden rounded-lg border bg-card">
        <NuxtLink
          v-for="item in filteredSubmissions"
          :key="item.id"
          :to="`/feedback/${item.id}`"
          prefetch-on="interaction"
          class="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors"
        >
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium">{{ item.title }}</p>
            <p v-if="item.body" class="text-sm text-muted-foreground truncate mt-0.5">
              {{ item.body }}
            </p>
            <div class="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
              <span class="flex items-center gap-1">
                <Icon name="lucide:package" class="w-3 h-3" />
                {{ item.projectName || 'Unknown project' }}
              </span>
              <span>{{ formatDate(item.createdAt) }}</span>
              <span v-if="item.commentCount > 0" class="flex items-center gap-1">
                <Icon name="lucide:message-circle" class="w-3 h-3" />
                {{ item.commentCount }}
              </span>
            </div>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <Badge :variant="getStatusVariant(item.status)" class="text-xs">
              {{ formatStatus(item.status) }}
            </Badge>
            <div class="flex items-center gap-1 text-sm text-muted-foreground">
              <Icon name="lucide:arrow-up" class="w-4 h-4" />
              <span class="font-medium">{{ item.voteCount }}</span>
            </div>
          </div>
        </NuxtLink>
      </div>

      <!-- Pagination -->
      <div v-if="totalPages > 1" class="flex items-center justify-between">
        <p class="text-sm text-muted-foreground">Page {{ page }} of {{ totalPages }} ({{ totalCount }} submissions)</p>
        <div class="flex gap-2">
          <Button variant="outline" size="sm" :disabled="page <= 1" @click="goToPage(page - 1)"> Previous </Button>
          <Button variant="outline" size="sm" :disabled="page >= totalPages" @click="goToPage(page + 1)"> Next </Button>
        </div>
      </div>
    </div>
  </PageContainer>
</template>

<script>
export default {
  name: 'SubmissionsPage',

  data() {
    return {
      submissions: [],
      isLoading: true,
      error: null,
      page: 1,
      totalCount: 0,
      totalPages: 1,
      activeFilter: 'all',
    }
  },

  computed: {
    filteredSubmissions() {
      if (this.activeFilter === 'all') return this.submissions
      return this.submissions.filter((s) => s.status === this.activeFilter)
    },

    statusFilters() {
      const counts = {}
      for (const s of this.submissions) {
        counts[s.status] = (counts[s.status] || 0) + 1
      }
      return [
        { value: 'all', label: 'All', count: this.submissions.length },
        { value: 'open', label: 'Open', count: counts.open || 0 },
        { value: 'in_progress', label: 'In Progress', count: counts.in_progress || 0 },
        { value: 'planned', label: 'Planned', count: counts.planned || 0 },
        { value: 'completed', label: 'Completed', count: counts.completed || 0 },
      ].filter((f) => f.value === 'all' || f.count > 0)
    },
  },

  created() {
    useHead({ title: 'My submissions' })
  },
  async mounted() {
    await this.loadSubmissions()
  },

  methods: {
    async loadSubmissions() {
      this.isLoading = true
      this.error = null

      try {
        const response = await $fetch('/api/user/submissions', {
          params: { page: this.page, limit: 20 },
        })
        this.submissions = response?.data || []
        this.totalCount = response?.pagination?.totalCount || 0
        this.totalPages = response?.pagination?.totalPages || 1
      } catch (error) {
        this.error = 'Something went wrong. Please try again.'
        console.error('Error loading submissions:', error)
      } finally {
        this.isLoading = false
      }
    },

    async goToPage(newPage) {
      this.page = newPage
      await this.loadSubmissions()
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

    formatStatus(status) {
      const labels = {
        open: 'Open',
        in_progress: 'In Progress',
        planned: 'Planned',
        completed: 'Completed',
        closed: 'Closed',
        declined: 'Declined',
      }
      return labels[status] || status
    },

    getStatusVariant(status) {
      if (status === 'completed') return 'success'
      if (status === 'in_progress' || status === 'planned') return 'info'
      return 'muted'
    },
  },
}
</script>
