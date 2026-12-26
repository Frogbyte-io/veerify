<template>
  <PageContainer data-testid="status-settings-page">
    <PageHeader title="Status settings" description="Who hears about outages, and what visitors see">
      <template #actions>
        <Button variant="outline" size="sm" as-child>
          <NuxtLink to="/dashboard/status" data-testid="status-settings-back">
            <Icon name="lucide:activity" class="mr-2 h-4 w-4" />
            Back to monitors
          </NuxtLink>
        </Button>
      </template>
    </PageHeader>

    <SettingsTabs
      v-if="isLoading || ready"
      :tabs="tabs"
      default-tab="alerts"
      test-id-prefix="status-settings"
      :loading="isLoading"
      :skeleton-count="1"
    >
      <template #default="{ active }">
        <div v-show="active === 'alerts'" class="grid gap-6" data-testid="status-settings-alerts">
          <SettingsSection
            title="Email alerts"
            description="One email when a monitor goes down and one when it recovers. Monitors with email alerts off are skipped. Each member chooses for themselves."
          >
            <SettingsRow icon="lucide:mail" label="Email me status alerts for this project" label-for="status-email-me">
              <Switch
                id="status-email-me"
                :model-value="subscribed"
                :disabled="savingSubscription"
                aria-label="Email me status alerts"
                data-testid="status-settings-email-toggle"
                @update:model-value="setSubscribed"
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            v-if="canManage"
            title="Who gets alert emails"
            description="Members of this project who turned alert emails on."
            data-testid="status-settings-subscribers"
          >
            <p v-if="subscribers.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">
              Nobody yet. Without email subscribers, only Discord hears about outages.
            </p>
            <SettingsRow
              v-for="person in subscribers"
              :key="person.userId"
              :label="person.name"
              :description="person.email"
              data-testid="status-settings-subscriber"
            >
              <template #leading>
                <Avatar class="h-7 w-7">
                  <AvatarImage v-if="person.image" :src="person.image" :alt="person.name" />
                  <AvatarFallback class="text-xs">{{ initials(person.name) }}</AvatarFallback>
                </Avatar>
              </template>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            title="Discord alerts"
            description="Discord webhooks are set up for the whole project. Tick Monitor down and Monitor back up on a webhook to post outages there; it reminds every 30 minutes until someone acknowledges."
          >
            <template v-if="canManage" #actions>
              <Button variant="outline" size="sm" as-child>
                <NuxtLink to="/project/settings?tab=integrations" data-testid="status-settings-integrations-link">
                  <Icon name="lucide:plug" class="mr-1.5 h-4 w-4" />
                  Manage in Integrations
                </NuxtLink>
              </Button>
            </template>
            <template v-if="canManage">
              <div v-if="webhooksError" class="p-4 text-sm">
                <p class="mb-2 text-destructive">{{ webhooksError }}</p>
                <Button variant="outline" size="sm" @click="loadWebhooks">
                  <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
                  Retry
                </Button>
              </div>
              <p v-else-if="webhooks.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">
                No Discord webhooks in this project yet.
              </p>
              <template v-else>
                <SettingsRow
                  v-for="hook in webhooks"
                  :key="hook.id"
                  icon="lucide:message-circle"
                  :label="hook.name"
                  :muted="!hook.enabled"
                  data-testid="status-settings-webhook"
                >
                  <Badge v-if="!hook.enabled" variant="muted">Off</Badge>
                  <Badge v-for="event in statusEvents(hook)" :key="event" variant="info">
                    {{ event === 'monitor_down' ? 'Monitor down' : 'Monitor back up' }}
                  </Badge>
                  <Badge v-if="hook.mentionOnDown && hook.events.includes('monitor_down')" variant="warning">
                    @here
                  </Badge>
                  <span v-if="statusEvents(hook).length === 0" class="text-[13px] text-muted-foreground">
                    No status events
                  </span>
                </SettingsRow>
              </template>
            </template>
            <p v-else class="flex items-center gap-1.5 px-4 py-3 text-sm text-muted-foreground">
              <Icon name="lucide:lock" class="h-3.5 w-3.5" />
              Project admins set up Discord alerts.
            </p>
          </SettingsSection>
        </div>
        <div v-if="active === 'page' && ready" data-testid="status-settings-page-tab">
          <StatusPageSettings :key="project.id" :project="project" :organization="organization" />
        </div>
      </template>
    </SettingsTabs>

    <div v-else-if="noProject" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      Status works in a project. Create one under Workspace settings first.
    </div>

    <div
      v-else-if="isAll"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
      data-testid="status-settings-all-projects"
    >
      Status settings belong to one project. Pick a project in the switcher to change its settings.
    </div>

    <ToolSwitchedOff v-else-if="statusOff" tool="Status" icon="lucide:activity" :is-admin="isAdmin" />

    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <p class="mb-3 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="init">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </div>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'
const TABS = [
  { id: 'alerts', label: 'Alerts', icon: 'lucide:bell' },
  { id: 'page', label: 'Status page', icon: 'lucide:globe' },
]

/** `/dashboard/status/settings`: alerts and the public status page of the active project. */
export default {
  name: 'StatusSettingsPage',

  data() {
    return {
      tabs: TABS,
      project: null,
      organization: null,
      isAll: false,
      noProject: false,
      statusOff: false,
      isLoading: true,
      error: null,
      subscribed: false,
      canManage: false,
      subscribers: [],
      savingSubscription: false,
      webhooks: [],
      webhooksError: null,
      loadToken: 0,
    }
  },

  computed: {
    isAdmin() {
      return this.project?.role === 'admin'
    },
    ready() {
      return Boolean(this.project) && !this.isAll && !this.noProject && !this.statusOff && !this.error
    },
  },

  created() {
    useHead({ title: 'Status settings' })
  },

  async mounted() {
    window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
    await this.init()
  },

  beforeUnmount() {
    window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
  },

  methods: {
    initials(name) {
      return (
        String(name || '?')
          .split(/\s+/)
          .map((part) => part[0])
          .join('')
          .slice(0, 2)
          .toUpperCase() || '?'
      )
    },

    statusEvents(hook) {
      return (hook.events || []).filter((event) => event === 'monitor_down' || event === 'monitor_up')
    },

    async init() {
      const token = ++this.loadToken
      this.isLoading = true
      this.error = null
      this.statusOff = false
      this.noProject = false
      this.isAll = false
      try {
        const context = await loadActiveProject()
        if (token !== this.loadToken) return
        if (!context?.project) {
          this.noProject = true
          this.project = null
          return
        }
        this.project = context.project
        this.organization = context.organization || null
        this.isAll = context.scope === 'all'
        if (this.isAll) return
        if (context.modules?.statusEnabled === false) {
          this.statusOff = true
          return
        }
        const response = await $fetch(`/api/status/projects/${context.project.id}/subscription`)
        if (token !== this.loadToken) return
        this.subscribed = Boolean(response.data.subscribed)
        this.canManage = Boolean(response.data.canManage)
        this.subscribers = response.data.subscribers || []
        if (this.canManage) await this.loadWebhooks()
      } catch (err) {
        if (token !== this.loadToken) return
        if (apiErrorStatus(err) === 403 && /not enabled/i.test(apiErrorMessage(err, ''))) this.statusOff = true
        else this.error = apiErrorMessage(err, 'Could not load status settings')
      } finally {
        if (token === this.loadToken) this.isLoading = false
      }
    },

    async loadWebhooks() {
      this.webhooksError = null
      const projectId = this.project.id
      try {
        const response = await $fetch(`/api/projects/${this.project.slug}/discord-webhooks`)
        if (this.project?.id !== projectId) return
        this.webhooks = Array.isArray(response?.data) ? response.data : []
      } catch (err) {
        if (this.project?.id !== projectId) return
        this.webhooksError = apiErrorMessage(err, 'Could not load Discord webhooks')
      }
    },

    async setSubscribed(value) {
      this.savingSubscription = true
      const previous = this.subscribed
      const projectId = this.project.id
      this.subscribed = value
      try {
        await $fetch(`/api/status/projects/${projectId}/subscription`, {
          method: 'PUT',
          body: { subscribed: value },
        })
        toast.success(value ? 'You will get an email when a monitor goes down' : 'Status emails turned off')
      } catch (err) {
        if (this.project?.id === projectId) this.subscribed = previous
        toast.error(apiErrorMessage(err, 'Could not change your email setting'))
        this.savingSubscription = false
        return
      }
      // The setting is saved; a failed refresh only leaves the list stale. The switch stays disabled until the
      // list is refreshed, so a second toggle cannot race this response.
      try {
        if (this.canManage) {
          const response = await $fetch(`/api/status/projects/${projectId}/subscription`)
          if (this.project?.id === projectId) this.subscribers = response.data.subscribers || []
        }
      } catch {
        // Shown on the next load.
      } finally {
        this.savingSubscription = false
      }
    },
  },
}
</script>
