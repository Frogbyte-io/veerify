<template>
  <div data-testid="settings-status-panel" class="space-y-6">
    <SettingsSection title="Instance Status" description="Health checks for self-hosted services.">
      <template #actions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="isLoading"
          data-testid="status-refresh"
          @click="loadStatus"
        >
          <Icon v-if="isLoading" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:refresh-cw" class="h-4 w-4" />
          Refresh
        </Button>
      </template>

      <div v-if="isLoading" class="divide-y">
        <div v-for="i in 3" :key="i" class="flex items-start justify-between gap-3 px-4 py-3">
          <div class="space-y-1.5">
            <Skeleton class="h-4 w-32" />
            <Skeleton class="h-3.5 w-56" />
          </div>
          <Skeleton class="h-5 w-12" />
        </div>
      </div>

      <div v-else-if="error" class="bg-destructive/5 px-4 py-3">
        <p class="text-sm text-destructive">{{ error }}</p>
      </div>

      <template v-else>
        <div class="grid grid-cols-3 divide-x">
          <div class="px-4 py-3">
            <p class="text-xs text-muted-foreground">Healthy</p>
            <p class="text-xl font-semibold text-success tabular-nums" data-testid="status-summary-ok">
              {{ summary.ok }}
            </p>
          </div>
          <div class="px-4 py-3">
            <p class="text-xs text-muted-foreground">Warnings</p>
            <p class="text-xl font-semibold text-warning tabular-nums" data-testid="status-summary-warn">
              {{ summary.warn }}
            </p>
          </div>
          <div class="px-4 py-3">
            <p class="text-xs text-muted-foreground">Errors</p>
            <p class="text-xl font-semibold text-destructive tabular-nums" data-testid="status-summary-error">
              {{ summary.error }}
            </p>
          </div>
        </div>

        <div
          v-for="status in statuses"
          :key="status.key"
          class="flex items-start justify-between gap-3 px-4 py-3"
          :data-testid="`status-service-${status.key}`"
        >
          <div>
            <p class="text-sm font-medium">{{ status.label }}</p>
            <p class="text-[13px] text-muted-foreground">{{ status.message }}</p>
          </div>
          <Badge :variant="status.level === 'error' ? 'danger' : status.level === 'warn' ? 'warning' : 'success'">
            {{ status.level.toUpperCase() }}
          </Badge>
        </div>

        <p class="px-4 py-2.5 text-xs text-muted-foreground">
          Last checked:
          <span data-testid="status-checked-at">{{ formattedCheckedAt }}</span>
        </p>
      </template>
    </SettingsSection>
  </div>
</template>

<script>
export default {
  name: 'WorkspaceStatus',
  data() {
    return {
      isLoading: true,
      error: '',
      statuses: [],
      checkedAt: '',
      summary: {
        ok: 0,
        warn: 0,
        error: 0,
      },
    }
  },
  computed: {
    formattedCheckedAt() {
      if (!this.checkedAt) return 'n/a'
      return new Date(this.checkedAt).toLocaleString()
    },
  },
  async mounted() {
    await this.loadStatus()
  },
  methods: {
    async loadStatus() {
      this.isLoading = true
      this.error = ''
      try {
        const response = await $fetch('/api/system/status')
        this.statuses = response?.data?.statuses || []
        this.summary = response?.data?.summary || { ok: 0, warn: 0, error: 0 }
        this.checkedAt = response?.data?.checkedAt || ''
      } catch (error) {
        console.error('Failed to load system status:', error)
        this.error = error?.data?.error?.message || 'Unable to load system status'
      } finally {
        this.isLoading = false
      }
    },
  },
}
</script>
