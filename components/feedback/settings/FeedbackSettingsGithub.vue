<template>
  <div class="space-y-6">
    <FeedbackSettingsGithubApp ref="app" :project="project" @loaded="onAppLoaded" @failed="appFailed = true" />
    <SettingsSection
      v-if="showLegacy"
      title="Old GitHub integration"
      description="The per-project OAuth integration. It keeps working until the project moves to the GitHub app."
      data-testid="feedback-github-legacy"
    >
      <div v-if="isLoading" class="space-y-3 p-4">
        <Skeleton class="h-8 w-full" />
        <Skeleton class="h-8 w-full" />
        <Skeleton class="h-8 w-full" />
      </div>

      <div v-else-if="displayError" class="p-4">
        <p class="text-sm text-destructive">{{ displayError }}</p>
        <Button variant="outline" size="sm" class="mt-3" @click="retryLoadIntegration"> Try Again </Button>
      </div>

      <div v-else class="divide-y">
        <SettingsRow
          v-if="appView && appView.appConfigured && hasLegacy"
          icon="lucide:arrow-right-left"
          label="Move to the GitHub app"
          :description="migrationText"
        >
          <Button
            variant="outline"
            :disabled="isMigrating || migrated"
            data-testid="feedback-github-migrate"
            @click="migrate"
          >
            <Icon v-if="isMigrating" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            {{ migrated ? 'Moved' : 'Move' }}
          </Button>
        </SettingsRow>
        <SettingsRow
          icon="lucide:github"
          label="GitHub account connection"
          description="Use OAuth to authorize repository access for this project."
        >
          <Button variant="outline" data-testid="github-connect" :disabled="isConnecting" @click="connectGithub">
            <Icon v-if="isConnecting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            <Icon v-else-if="isGithubConnected" name="lucide:check" class="mr-2 h-4 w-4 text-success" />
            <Icon v-else name="lucide:link" class="mr-2 h-4 w-4" />
            {{ githubConnectLabel }}
          </Button>
        </SettingsRow>

        <SettingsRow
          label="Repository"
          label-for="github-repo-select"
          description="Pick the repository where Veerify should create and sync issues."
          stack
        >
          <select
            id="github-repo-select"
            v-model="form.repoFullName"
            data-testid="github-repo-select"
            class="flex h-8 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:w-72"
            :disabled="isLoadingRepos || repos.length === 0"
          >
            <option value="" disabled>
              {{ repoPlaceholder }}
            </option>
            <option v-for="repo in repos" :key="repo.id" :value="repo.fullName">
              {{ repo.fullName }}
            </option>
          </select>
        </SettingsRow>

        <SettingsRow label="Sync enabled" description="Enable GitHub synchronization features.">
          <Switch v-model="form.syncEnabled" data-testid="github-sync-enabled" aria-label="Sync enabled" />
        </SettingsRow>
        <SettingsRow label="Auto-create issues" description="Create GitHub issues automatically for new feedback.">
          <Switch
            v-model="form.autoCreateIssues"
            data-testid="github-auto-create-issues"
            aria-label="Auto-create issues"
          />
        </SettingsRow>
        <SettingsRow label="Auto-sync issue status" description="Use webhook updates to sync feedback status.">
          <Switch
            v-model="form.autoSyncStatus"
            data-testid="github-auto-sync-status"
            aria-label="Auto-sync issue status"
          />
        </SettingsRow>
      </div>

      <template v-if="!isLoading && !displayError" #footer>
        <Button :disabled="isSaving || !canSave || !hasChanges" data-testid="github-save-settings" @click="save">
          <Icon v-if="isSaving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Save GitHub Settings
        </Button>
      </template>
    </SettingsSection>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

export default {
  name: 'FeedbackSettingsGithub',
  props: {
    project: {
      type: Object,
      required: true,
    },
    integrationResourceState: {
      type: Object,
      required: true,
    },
    reposResourceState: {
      type: Object,
      required: true,
    },
    ensureIntegrationLoaded: {
      type: Function,
      default: null,
    },
    refreshIntegration: {
      type: Function,
      default: null,
    },
    ensureReposLoaded: {
      type: Function,
      default: null,
    },
    refreshRepos: {
      type: Function,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['github-integration-updated', 'github-repos-invalidated'],
  data() {
    return {
      /** The App section's view (07C2): decides whether this old section shows and offers the move. */
      appView: null,
      /** The App section could not load: an existing old integration still shows, so it can be used and changed. */
      appFailed: false,
      isMigrating: false,
      migration: null,
      isSaving: false,
      isConnecting: false,
      form: {
        repoFullName: '',
        syncEnabled: true,
        autoCreateIssues: false,
        autoSyncStatus: true,
      },
    }
  },
  computed: {
    /** An old integration that has not moved to the App (a moved one keeps its row, but no longer does anything). */
    hasLegacy() {
      const current = this.integration
      return Boolean(current && !current.movedToApp && (current.repoFullName || current.hasAccessToken))
    },
    /** Shown while the App is not set up, or while an old integration still exists (07C2). */
    showLegacy() {
      if (!this.appView) return this.appFailed && this.hasLegacy
      return !this.appView.appConfigured || this.hasLegacy
    },
    migrated() {
      return this.migration?.status === 'migrated'
    },
    migrationText() {
      const reasons = {
        no_installation: 'Connect a GitHub account in Workspace settings → GitHub first.',
        repo_not_reachable: 'Give the Veerify app access to this repository on GitHub first.',
        github_unavailable: 'GitHub could not be reached. Try again.',
        one_way_repository: 'The repository syncs GitHub → Veerify only on the app; make it two-way first.',
      }
      if (this.migration?.status === 'migrated') {
        return `Moved: ${this.migration.linked} linked issues${this.migration.missing ? `, ${this.migration.missing} links not moved (issue gone, in another repository, a pull request or linked elsewhere)` : ''}.`
      }
      if (this.migration?.reason) return reasons[this.migration.reason] || 'Not moved yet.'
      // Not moved without a reason: the old integration changed while it was moving.
      if (this.migration) return 'Not moved yet. Try again.'
      return 'Files feedback as “GitHub issue only” on the app, keeps your auto-create choice and existing links, and stops this integration.'
    },
    integration() {
      return this.integrationResourceState?.data || null
    },
    repos() {
      return Array.isArray(this.reposResourceState?.data) ? this.reposResourceState.data : []
    },
    isLoading() {
      return ['idle', 'loading'].includes(this.integrationResourceState?.status) && !this.integration
    },
    isLoadingRepos() {
      return this.reposResourceState?.status === 'loading'
    },
    displayError() {
      if (this.integrationResourceState?.status !== 'error') return null
      return this.integrationResourceState?.error || 'Failed to load GitHub integration settings'
    },
    canSave() {
      return Boolean(this.form.repoFullName)
    },
    isGithubConnected() {
      return Boolean(this.integration?.hasAccessToken || this.$route.query.githubConnected === '1')
    },
    githubConnectLabel() {
      return this.isGithubConnected ? 'Connected' : 'Connect GitHub'
    },
    repoPlaceholder() {
      if (this.isLoadingRepos) return 'Loading repositories...'
      if (this.repos.length === 0) return 'Connect GitHub to load repositories'
      return 'Select a repository'
    },
    hasChanges() {
      const current = this.integration
      if (!current) return this.canSave

      return (
        this.form.repoFullName !== (current.repoFullName || '') ||
        this.form.syncEnabled !== Boolean(current.syncEnabled) ||
        this.form.autoCreateIssues !== Boolean(current.autoCreateIssues) ||
        this.form.autoSyncStatus !== Boolean(current.autoSyncStatus)
      )
    },
  },
  watch: {
    integration: {
      async handler(integration) {
        this.populateForm(integration)
        if (this.isActive) {
          await this.loadReposIfAvailable()
        }
      },
      immediate: true,
      deep: true,
    },
    isActive: {
      async handler(isActive) {
        if (!isActive) return
        await this.loadReposIfAvailable()
      },
      immediate: true,
    },
  },
  async mounted() {
    if (this.$route.query.githubConnected !== '1') return

    toast.success('GitHub connected successfully. Select a repository to finish setup.')

    if (this.refreshIntegration) {
      await this.refreshIntegration().catch(() => {})
    }

    await this.loadReposIfAvailable({ force: true })

    const query = { ...this.$route.query }
    delete query.githubConnected
    this.$router.replace({ query, hash: '#github' })
  },
  methods: {
    onAppLoaded(view) {
      this.appView = view
      this.appFailed = false
    },
    async migrate() {
      this.isMigrating = true
      try {
        const response = await $fetch(`/api/projects/${this.project.slug}/feedback-github/migrate`, { method: 'POST' })
        this.migration = response.data
        if (this.migration.status === 'migrated') {
          // This section goes once the move finished, so the counts (and links not moved) go in the toast.
          toast.success('Moved to the GitHub app', { description: this.migrationText })
          this.refreshIntegration?.()
          // The move may have turned on "GitHub issue only": the app section shows what was saved.
          this.$refs.app?.load()
        } else toast.error('Not moved yet: see the note')
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Could not move to the GitHub app')
      } finally {
        this.isMigrating = false
      }
    },
    populateForm(integration) {
      this.form.repoFullName = integration?.repoFullName || ''
      this.form.syncEnabled = integration?.syncEnabled !== false
      this.form.autoCreateIssues = integration?.autoCreateIssues === true
      this.form.autoSyncStatus = integration?.autoSyncStatus !== false
    },
    async retryLoadIntegration() {
      if (!this.refreshIntegration) return
      await this.refreshIntegration().catch(() => {})
    },
    async loadReposIfAvailable(options = {}) {
      if (!this.isActive || !this.ensureReposLoaded) return

      const hasOauthCallback = this.$route.query.githubConnected === '1'
      if (!this.integration?.hasAccessToken && !hasOauthCallback) return

      if (options.force && this.refreshRepos) {
        await this.refreshRepos().catch(() => {})
        return
      }

      await this.ensureReposLoaded().catch(() => {})
    },
    async connectGithub() {
      this.isConnecting = true

      try {
        const response = await $fetch(`/api/projects/${this.project.slug}/github/connect`)
        const authorizationUrl = response?.data?.authorizationUrl

        if (!authorizationUrl) {
          throw new Error('Missing authorization URL')
        }

        window.location.href = authorizationUrl
      } catch (err) {
        console.error('Failed to start GitHub OAuth:', err)
        toast.error(err?.data?.error?.message || 'Failed to connect GitHub')
        this.isConnecting = false
      }
    },
    async save() {
      if (this.isSaving || !this.canSave || !this.hasChanges) return
      this.isSaving = true

      try {
        const hadAccessToken = Boolean(this.integration?.hasAccessToken)
        const payload = {
          repoFullName: this.form.repoFullName,
          syncEnabled: this.form.syncEnabled,
          autoCreateIssues: this.form.autoCreateIssues,
          autoSyncStatus: this.form.autoSyncStatus,
        }

        const response = await $fetch(`/api/projects/${this.project.slug}/github`, {
          method: 'PUT',
          body: payload,
        })

        const nextIntegration = response?.data || null
        this.$emit('github-integration-updated', nextIntegration)

        if (hadAccessToken !== Boolean(nextIntegration?.hasAccessToken)) {
          this.$emit('github-repos-invalidated')
        }

        if (this.isActive && nextIntegration?.hasAccessToken) {
          await this.loadReposIfAvailable({ force: hadAccessToken !== Boolean(nextIntegration?.hasAccessToken) })
        }

        toast.success('GitHub settings saved')
      } catch (err) {
        console.error('Failed to save GitHub integration:', err)
        toast.error(err?.data?.error?.message || 'Failed to save GitHub settings')
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
