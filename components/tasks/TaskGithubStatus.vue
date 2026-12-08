<template>
  <Card data-testid="task-github-status">
    <CardContent class="flex flex-wrap items-center gap-x-2 gap-y-1 p-4 text-sm">
      <Icon name="lucide:github" class="h-4 w-4 text-muted-foreground" />
      <Skeleton v-if="isLoading" class="h-4 w-64" />
      <span v-else-if="notConfigured" class="text-muted-foreground" data-testid="task-github-status-text">
        GitHub is not set up on this server.
      </span>
      <span v-else-if="error" class="text-destructive">
        {{ error }}
        <Button variant="link" size="sm" class="h-auto p-0" @click="load">Retry</Button>
      </span>
      <span v-else data-testid="task-github-status-text">
        <template v-if="status.accounts.length">
          GitHub connected:
          {{
            status.accounts
              .map((account) => (account.suspended ? `${account.login} (suspended)` : account.login))
              .join(', ')
          }}.
        </template>
        <template v-else>No GitHub account connected to this workspace.</template>
        <NuxtLink to="/workspace?tab=github" class="ml-1 underline underline-offset-2" data-testid="task-github-manage">
          Manage in Workspace settings
        </NuxtLink>
      </span>
    </CardContent>
  </Card>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { isGithubNotConfigured } from '~/lib/github-install'

/** One line in Tasks settings: the workspace's GitHub connection, managed in Workspace settings → GitHub. */
export default {
  name: 'TaskGithubStatus',

  props: {
    projectId: { type: String, required: true },
  },

  data() {
    return { isLoading: true, error: null, notConfigured: false, status: { accounts: [] } }
  },

  watch: {
    projectId() {
      this.load()
    },
  },

  mounted() {
    this.load()
  },

  methods: {
    async load() {
      const projectId = this.projectId
      this.isLoading = true
      this.error = null
      this.notConfigured = false
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/github`)
        if (projectId === this.projectId) this.status = response.data
      } catch (err) {
        if (projectId !== this.projectId) return
        // 503 GITHUB_NOT_CONFIGURED: the server has no GitHub App.
        if (isGithubNotConfigured(err)) this.notConfigured = true
        else this.error = apiErrorMessage(err, 'Could not load the GitHub status')
      } finally {
        if (projectId === this.projectId) this.isLoading = false
      }
    },
  },
}
</script>
