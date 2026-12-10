<template>
  <div class="space-y-6">
    <FeedbackSettingsGithubApp ref="app" :project="project" @loaded="onAppLoaded" @failed="onAppFailed" />
    <SettingsSection
      v-if="showLegacy"
      title="Old GitHub integration"
      :description="legacyDescription"
      data-testid="feedback-github-legacy"
    >
      <div v-if="isLoading" class="space-y-3 p-4">
        <Skeleton class="h-8 w-full" />
        <Skeleton class="h-8 w-full" />
      </div>

      <div v-else-if="displayError" class="p-4">
        <p class="text-sm text-destructive">{{ displayError }}</p>
        <Button variant="outline" size="sm" class="mt-3" @click="retryLoadIntegration"> Try Again </Button>
      </div>

      <div v-else class="divide-y">
        <SettingsRow
          icon="lucide:github"
          label="Repository"
          description="Issues linked here keep syncing until the move."
        >
          <span class="font-mono text-sm" data-testid="feedback-github-legacy-repo">
            {{ integration?.repoFullName || 'None' }}
          </span>
        </SettingsRow>
        <SettingsRow
          v-if="appView && appView.appConfigured"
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
        <p v-else-if="appView" class="p-4 text-sm text-muted-foreground" data-testid="feedback-github-legacy-setup-app">
          {{ setupText }}
        </p>
      </div>
    </SettingsSection>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

/** Plural of `noun` for `count` (`issue` → `issues`, `link` → `links`). */
function counted(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/**
 * Feedback settings → GitHub: the GitHub app section, and below it the old per-project integration while a project
 * still has one (07C2). The old integration is read-only: it keeps syncing the issues it linked, cannot be changed or
 * create issues, and offers the move to the app.
 */
export default {
  name: 'FeedbackSettingsGithub',
  // The settings panel passes every section the same props (repositories, loaders, ...); unused ones stay off the DOM.
  inheritAttrs: false,
  props: {
    project: {
      type: Object,
      required: true,
    },
    integrationResourceState: {
      type: Object,
      required: true,
    },
    refreshIntegration: {
      type: Function,
      default: null,
    },
  },
  data() {
    return {
      /** The App section's view (07C2): decides whether the move is offered. */
      appView: null,
      /** The App section could not load: an old integration still shows. */
      appFailed: false,
      isMigrating: false,
      migration: null,
    }
  },
  computed: {
    /** An old integration that has not moved to the App (a moved one keeps its row, but no longer does anything). */
    hasLegacy() {
      const current = this.integration
      return Boolean(current && !current.movedToApp && current.repoFullName)
    },
    showLegacy() {
      return this.hasLegacy
    },
    legacyDescription() {
      const base = 'Read-only: it keeps syncing the issues it already linked, but no longer creates issues.'
      if (this.appView?.appConfigured)
        return `${base} File new issues through the GitHub app above, and move this project to it.`
      return base
    },
    /** Why the move is not offered: the App is not set up on this server, or the workspace has not connected it. */
    setupText() {
      if (this.appView && !this.appView.appConfigured) {
        return 'Moving needs the GitHub app, which is not set up on this server yet.'
      }
      return 'Connect a GitHub account in Workspace settings → GitHub, then move this project to the GitHub app.'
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
        const missing = this.migration.missing
          ? `, ${counted(this.migration.missing, 'link')} not moved (issue gone, in another repository, a pull request or linked elsewhere)`
          : ''
        return `Moved: ${counted(this.migration.linked, 'linked issue')}${missing}.`
      }
      if (this.migration?.reason) return reasons[this.migration.reason] || 'Not moved yet.'
      // Not moved without a reason: the old integration changed while it was moving.
      if (this.migration) return 'Not moved yet. Try again.'
      return 'Files feedback as “GitHub issue only” on the app, keeps the existing links, and stops this integration.'
    },
    integration() {
      return this.integrationResourceState?.data || null
    },
    isLoading() {
      return ['idle', 'loading'].includes(this.integrationResourceState?.status) && !this.integration
    },
    displayError() {
      if (this.integrationResourceState?.status !== 'error') return null
      return this.integrationResourceState?.error || 'Failed to load GitHub integration settings'
    },
  },
  methods: {
    /** The App section could not load (again): what it said before may be stale, so no App guidance shows. */
    onAppFailed() {
      this.appView = null
      this.appFailed = true
    },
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
    async retryLoadIntegration() {
      if (!this.refreshIntegration) return
      await this.refreshIntegration().catch(() => {})
    },
  },
}
</script>
