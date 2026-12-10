<template>
  <NuxtLayout name="clean">
    <AuthCard
      wide
      :title="title"
      description="Choose what this app may see and do in Veerify, as you"
      :loading="isLoading && !fatalError"
    >
      <div class="grid gap-5" data-testid="oauth-consent">
        <div v-if="isLoading && !fatalError" class="grid gap-3" data-testid="oauth-consent-loading">
          <Skeleton class="h-5 w-2/3" />
          <Skeleton class="h-4 w-full" />
          <Skeleton class="h-16 w-full" />
          <Skeleton class="h-16 w-full" />
          <Skeleton class="h-8 w-full" />
        </div>

        <div v-else-if="fatalError" class="grid gap-3 text-center" role="alert" data-testid="oauth-consent-error">
          <Icon name="lucide:circle-x" class="mx-auto h-8 w-8 text-muted-foreground" />
          <p class="text-sm">{{ fatalError }}</p>
          <Button v-if="canRetry" variant="outline" size="sm" class="mx-auto" @click="load">Retry</Button>
        </div>

        <div v-else-if="leaving" class="grid gap-2 text-center" data-testid="oauth-consent-leaving">
          <Icon name="lucide:loader-2" class="mx-auto h-6 w-6 animate-spin text-muted-foreground" />
          <p class="text-sm text-muted-foreground">
            {{ grantId ? 'Saving…' : `Returning to ${request.client.name}…` }}
          </p>
        </div>

        <div v-else class="grid gap-5" data-testid="oauth-consent-request">
          <div class="grid gap-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-sm font-medium" data-testid="oauth-client-name">{{ request.client.name }}</p>
              <Badge v-if="request.client.verifiedHost" variant="success" data-testid="oauth-client-verified">
                {{ request.client.verifiedHost }}
              </Badge>
              <Badge v-else variant="warning" data-testid="oauth-client-unverified">Not verified</Badge>
            </div>
            <p v-if="!grantId" class="text-xs text-muted-foreground" data-testid="oauth-client-redirect">
              After you answer, you go back to <strong>{{ request.redirectHost }}</strong
              >. Only continue if you started connecting this app yourself.
            </p>
            <p v-else class="text-xs text-muted-foreground" data-testid="oauth-client-change-note">
              Removing permissions or projects applies at once. Adding some makes the app sign in again quietly before
              it can use them.
            </p>
          </div>

          <fieldset class="grid gap-2">
            <legend class="mb-2 text-sm font-medium">Permissions</legend>
            <label
              v-for="scope in request.scopes"
              :key="scope"
              class="flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5"
              :data-testid="`oauth-scope-${scope}`"
            >
              <Checkbox
                class="mt-0.5"
                :model-value="effectiveScopes.includes(scope)"
                :disabled="isScopeLocked(scope)"
                :aria-label="scopeInfo[scope].label"
                @update:model-value="toggleScope(scope, $event)"
              />
              <span class="grid gap-0.5">
                <span class="text-sm">{{ scopeInfo[scope].label }}</span>
                <span class="text-xs text-muted-foreground">{{ scopeInfo[scope].description }}</span>
                <span v-if="isScopeLocked(scope)" class="text-xs text-muted-foreground">
                  Needs “{{ scopeInfo[scopeRequires[scope]].label }}”.
                </span>
              </span>
            </label>
          </fieldset>

          <fieldset class="grid gap-2">
            <legend class="mb-2 text-sm font-medium">Projects</legend>
            <label
              v-if="usesTasks"
              class="flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2"
              data-testid="oauth-personal"
            >
              <Checkbox
                :model-value="includePersonal"
                aria-label="My personal tasks"
                @update:model-value="includePersonal = $event === true"
              />
              <span class="text-sm">My personal tasks</span>
            </label>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button
                  variant="outline"
                  class="w-full justify-between font-normal"
                  data-testid="oauth-projects"
                  aria-label="Projects this app may use"
                >
                  <span class="truncate">{{ projectsSummary }}</span>
                  <Icon name="lucide:chevrons-up-down" class="h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" class="w-(--reka-dropdown-menu-trigger-width) max-h-80">
                <DropdownMenuCheckboxItem
                  :model-value="allProjects"
                  data-testid="oauth-all-projects"
                  @update:model-value="allProjects = $event === true"
                  @select.prevent
                >
                  <span class="grid gap-0.5">
                    <span>All projects</span>
                    <span class="text-xs text-muted-foreground">Every workspace, including projects you get later</span>
                  </span>
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator v-if="request.projects.length" />
                <template v-for="group in projectGroups" :key="group.id">
                  <DropdownMenuLabel v-if="projectGroups.length > 1" class="text-xs text-muted-foreground">
                    {{ group.name }}
                  </DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    v-for="project in group.projects"
                    :key="project.id"
                    :model-value="allProjects || projectIds.includes(project.id)"
                    :data-testid="`oauth-project-${project.id}`"
                    @update:model-value="toggleProject(project.id, $event)"
                    @select.prevent
                  >
                    <span class="flex w-full items-center justify-between gap-3">
                      <span class="truncate">{{ project.name }}</span>
                      <span class="shrink-0 text-xs text-muted-foreground">{{ toolsText(project) }}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                </template>
              </DropdownMenuContent>
            </DropdownMenu>
            <p v-if="allProjects" class="text-xs text-muted-foreground" data-testid="oauth-all-projects-note">
              The app can use every project you can open, in every workspace, including ones you join or create later.
            </p>
            <p v-else-if="request.projects.length === 0" class="text-xs text-muted-foreground">
              You cannot open any project yet. Choose All projects to include the ones you get later.
            </p>
          </fieldset>

          <p v-if="actionError" class="text-sm text-destructive" role="alert" data-testid="oauth-consent-action-error">
            {{ actionError }}
          </p>

          <div class="grid grid-cols-2 gap-3">
            <Button data-testid="oauth-allow" :disabled="!canAllow || !!isSubmitting" @click="submit('approve')">
              <Icon v-if="isSubmitting === 'approve'" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              {{ grantId ? 'Save' : 'Allow' }}
            </Button>
            <Button data-testid="oauth-deny" variant="outline" :disabled="!!isSubmitting" @click="submit('deny')">
              <Icon v-if="isSubmitting === 'deny'" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              {{ grantId ? 'Cancel' : 'Deny' }}
            </Button>
          </div>
          <p class="text-center text-xs text-muted-foreground">
            You can change or disconnect it any time in Settings → Integrations.
          </p>
        </div>
      </div>
    </AuthCard>
  </NuxtLayout>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import {
  OAUTH_SCOPE_INFO,
  OAUTH_SCOPE_REQUIRES,
  OAUTH_SCOPES,
  OAUTH_SCOPES_OFF_BY_DEFAULT,
  grantedScopes,
} from '~/lib/oauth-scopes'

const ERROR_TEXT = {
  invalid_client: 'This app is not registered with Veerify, or its registration could not be checked.',
  invalid_request: 'The app sent an invalid request.',
  rate_limited: 'Too many requests. Wait a minute and start again from the app.',
}

export default {
  name: 'OAuthConsentPage',
  data() {
    return {
      isLoading: true,
      fatalError: '',
      canRetry: false,
      request: null,
      chosenScopes: [],
      projectIds: [],
      allProjects: false,
      includePersonal: false,
      isSubmitting: null,
      actionError: '',
      leaving: false,
      scopeInfo: OAUTH_SCOPE_INFO,
      scopeRequires: OAUTH_SCOPE_REQUIRES,
    }
  },
  computed: {
    requestId() {
      const value = this.$route.query.request
      return typeof value === 'string' ? value : ''
    },
    /** Set when changing an existing connection (Settings → Integrations → Change). */
    grantId() {
      const value = this.$route.query.grant
      return typeof value === 'string' && !this.requestId ? value : ''
    },
    returnPath() {
      return this.grantId ? `/oauth/consent?grant=${this.grantId}` : `/oauth/consent?request=${this.requestId}`
    },
    title() {
      if (!this.request) return 'Connect an app'
      return this.grantId ? `Change ${this.request.client.name}` : `Connect ${this.request.client.name}`
    },
    effectiveScopes() {
      return this.request ? grantedScopes(this.request.scopes, this.chosenScopes) : []
    },
    usesTasks() {
      return this.effectiveScopes.includes('tasks:read')
    },
    projectGroups() {
      const groups = []
      for (const project of this.request?.projects ?? []) {
        let group = groups.find((g) => g.id === project.organizationId)
        if (!group) {
          group = { id: project.organizationId, name: project.organizationName, projects: [] }
          groups.push(group)
        }
        group.projects.push(project)
      }
      return groups
    },
    projectsSummary() {
      if (this.allProjects) return 'All projects'
      const names = (this.request?.projects ?? []).filter((p) => this.projectIds.includes(p.id)).map((p) => p.name)
      if (names.length === 0) return 'Choose projects'
      return names.length <= 2 ? names.join(', ') : `${names.length} projects`
    },
    canAllow() {
      if (this.effectiveScopes.length === 0) return false
      return this.allProjects || this.projectIds.length > 0 || (this.usesTasks && this.includePersonal)
    },
  },
  mounted() {
    useHead({ title: 'Connect an app' })
    this.load()
  },
  methods: {
    async load() {
      const error = this.$route.query.error
      if (typeof error === 'string') {
        // Only our own wording: the query is attacker-controlled, so free text from it is never shown.
        this.fatalError = ERROR_TEXT[error] || 'The app sent a request Veerify cannot accept. Start again from the app.'
        this.isLoading = false
        return
      }
      if (!this.requestId && !this.grantId) {
        this.fatalError = 'Start connecting from the app you want to connect (for example ChatGPT).'
        this.isLoading = false
        return
      }
      this.isLoading = true
      this.fatalError = ''
      this.canRetry = false
      try {
        if (this.grantId) {
          // Changing a connection: every permission can be chosen; the current ones start ticked.
          const response = await $fetch(`/api/user/connected-apps/${encodeURIComponent(this.grantId)}`)
          const app = response.data
          this.request = { client: app.client, scopes: [...OAUTH_SCOPES], projects: app.projects }
          this.chosenScopes = [...app.scopes]
          this.includePersonal = app.includePersonal
          this.allProjects = app.allProjects === true
          this.projectIds = app.projectIds.filter((id) => app.projects.some((p) => p.id === id))
        } else {
          const response = await $fetch(`/api/oauth/requests/${encodeURIComponent(this.requestId)}`)
          this.request = response.data
          this.chosenScopes = this.request.scopes.filter((scope) => !OAUTH_SCOPES_OFF_BY_DEFAULT.includes(scope))
          this.includePersonal = false
          // New connections start with every project (all workspaces, including later ones); untick to choose.
          this.allProjects = true
          this.projectIds = []
        }
      } catch (err) {
        const status = apiErrorStatus(err)
        if (status === 401) {
          await navigateTo('/login?redirect=' + encodeURIComponent(this.returnPath))
          return
        }
        this.fatalError = apiErrorMessage(err, 'Could not load this request.')
        this.canRetry = !status || status >= 500
      } finally {
        this.isLoading = false
      }
    },
    isScopeLocked(scope) {
      const needs = OAUTH_SCOPE_REQUIRES[scope]
      return Boolean(needs) && !this.chosenScopes.includes(needs)
    },
    toggleScope(scope, value) {
      if (value === true) {
        if (!this.chosenScopes.includes(scope)) this.chosenScopes = [...this.chosenScopes, scope]
      } else {
        this.chosenScopes = this.chosenScopes.filter((s) => s !== scope)
      }
    },
    toggleProject(id, value) {
      if (this.allProjects) {
        if (value === true) return
        // Unticking one project under "All projects" keeps every other project the user can open now.
        this.allProjects = false
        this.projectIds = this.request.projects.map((p) => p.id).filter((p) => p !== id)
        return
      }
      this.projectIds =
        value === true ? [...new Set([...this.projectIds, id])] : this.projectIds.filter((p) => p !== id)
    },
    toolsText(project) {
      const on = []
      if (project.feedbackEnabled) on.push('Feedback')
      if (project.tasksEnabled) on.push('Tasks')
      if (project.supportEnabled) on.push('Inbox')
      return on.length ? on.join(' · ') : 'Feedback, Tasks and Inbox off'
    },
    async saveGrant(action) {
      try {
        if (action === 'approve') {
          await $fetch(`/api/user/connected-apps/${encodeURIComponent(this.grantId)}`, {
            method: 'PUT',
            body: {
              scopes: this.effectiveScopes,
              projectIds: this.allProjects ? [] : this.projectIds,
              allProjects: this.allProjects,
              includePersonal: this.usesTasks && this.includePersonal,
            },
          })
        }
        this.leaving = true
        await navigateTo('/settings?tab=integrations')
      } catch (err) {
        const status = apiErrorStatus(err)
        if (status === 401) {
          await navigateTo('/login?redirect=' + encodeURIComponent(this.returnPath))
          return
        }
        if (status === 404) {
          this.fatalError = 'This app is no longer connected.'
          return
        }
        this.actionError = apiErrorMessage(err, 'Something went wrong. Try again.')
      } finally {
        this.isSubmitting = null
      }
    },
    async submit(action) {
      if (this.isSubmitting) return
      this.isSubmitting = action
      this.actionError = ''
      if (this.grantId) {
        await this.saveGrant(action)
        return
      }
      try {
        const body =
          action === 'approve'
            ? {
                scopes: this.effectiveScopes,
                projectIds: this.allProjects ? [] : this.projectIds,
                allProjects: this.allProjects,
                includePersonal: this.usesTasks && this.includePersonal,
              }
            : undefined
        const response = await $fetch(`/api/oauth/requests/${encodeURIComponent(this.requestId)}/${action}`, {
          method: 'POST',
          body,
        })
        this.leaving = true
        window.location.assign(response.data.redirectUrl)
      } catch (err) {
        const status = apiErrorStatus(err)
        if (status === 401) {
          await navigateTo('/login?redirect=' + encodeURIComponent(this.returnPath))
          return
        }
        if (status === 404 || status === 409 || status === 410) {
          this.fatalError = apiErrorMessage(err, 'This request is no longer valid. Start again from the app.')
          return
        }
        this.actionError = apiErrorMessage(err, 'Something went wrong. Try again.')
      } finally {
        this.isSubmitting = null
      }
    },
  },
}
</script>
