<template>
  <div class="grid gap-6">
    <SettingsSection
      title="Public status page"
      description="Pick the monitors your customers can see. The page shows each one's state, daily uptime and outages of the last 90 days, including those from before you publish it."
    >
      <template v-if="pageUrl && published.length > 0 && project.isPublic" #actions>
        <Button variant="outline" size="sm" as="a" :href="pageUrl" target="_blank" data-testid="status-page-open">
          <Icon name="lucide:external-link" class="mr-1.5 h-4 w-4" />
          Open page
        </Button>
      </template>

      <div v-if="isLoading" class="space-y-3 p-4">
        <Skeleton v-for="n in 3" :key="n" class="h-9 w-full" />
      </div>
      <div v-else-if="error" class="p-4 text-sm">
        <p class="mb-2 text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>
      <template v-else>
        <div
          v-if="project.isPublic === false"
          class="flex flex-wrap items-center justify-between gap-3 bg-warning/5 px-4 py-3 text-sm"
          data-testid="status-page-private"
        >
          <p class="flex min-w-0 items-start gap-2">
            <Icon name="lucide:lock" class="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            This project is private, so visitors cannot open the page until the project is public.
          </p>
          <Button v-if="canManage" variant="outline" size="sm" as-child>
            <NuxtLink to="/project/settings?tab=general">Change visibility</NuxtLink>
          </Button>
        </div>
        <p v-if="monitors.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">
          No monitors yet. Add one on the Status page first.
        </p>
        <SettingsRow
          v-for="monitor in monitors"
          :key="monitor.id"
          :label="monitor.name"
          :description="typeLabel(monitor)"
          :icon="typeIcon(monitor)"
          stack
          :data-testid="`status-page-monitor-${monitor.id}`"
        >
          <template v-if="canManage">
            <Input
              v-model="names[monitor.id]"
              maxlength="80"
              class="min-w-0 flex-1 sm:w-56 sm:flex-none"
              :aria-label="`Public name of ${monitor.name}`"
              placeholder="Public name"
              :disabled="saving === monitor.id"
              data-testid="status-page-name"
              @change="saveName(monitor)"
              @keydown.enter="$event.target.blur()"
            />
            <Switch
              :model-value="monitor.publicVisible"
              :disabled="saving !== null || (!monitor.publicVisible && !names[monitor.id]?.trim())"
              :aria-label="`Show ${monitor.name} on the status page`"
              data-testid="status-page-toggle"
              @update:model-value="setVisible(monitor, $event)"
            />
          </template>
          <template v-else>
            <span v-if="monitor.publicVisible" class="text-sm">{{ monitor.publicName }}</span>
            <Badge :variant="monitor.publicVisible ? 'success' : 'muted'">
              {{ monitor.publicVisible ? 'Published' : 'Not published' }}
            </Badge>
          </template>
        </SettingsRow>
        <p v-if="monitors.length > 0" class="bg-muted/40 px-4 py-2.5 text-[13px] text-muted-foreground">
          Visitors see only the public name, never the monitored address or why a check failed.
        </p>
      </template>
    </SettingsSection>

    <StatusPageDomain
      v-if="!isLoading && !error"
      :project-id="project.id"
      :can-manage="canManage"
      :page-is-live="published.length > 0 && project.isPublic === true"
      @change="domain = $event"
    />

    <SettingsSection
      v-if="published.length > 0 && project.isPublic && pageUrl"
      title="Badge"
      description="Shows the current state on your website or in a README, and links to the page."
      padded
    >
      <div class="space-y-3">
        <img :src="badgeUrl" alt="Status badge preview" height="20" data-testid="status-page-badge" />
        <div class="flex items-start gap-2">
          <pre
            class="min-w-0 flex-1 overflow-x-auto rounded-md bg-muted px-3 py-2.5 font-mono text-[13px] whitespace-pre-wrap break-all"
            data-testid="status-page-badge-snippet"
            >{{ badgeSnippet }}</pre
          >
          <Button variant="outline" size="icon" title="Copy snippet" aria-label="Copy snippet" @click="copySnippet">
            <Icon :name="copied ? 'lucide:check' : 'lucide:copy'" class="h-4 w-4" />
          </Button>
        </div>
      </div>
    </SettingsSection>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { buildPublicStatusUrl } from '~/lib/public-board-url'
import { publicApiBase } from '~/lib/public-cache'
import { monitorTypeOption } from '~/lib/status-monitors'

/** Status settings → Status page: which monitors the public status page lists, and under what name. */
export default {
  name: 'StatusPageSettings',

  props: {
    project: { type: Object, required: true },
    organization: { type: Object, default: null },
  },

  data() {
    return {
      isLoading: true,
      error: null,
      canManage: false,
      // The page's own domain (StatusPageDomain), or null
      domain: null,
      monitors: [],
      // Public name drafts by monitor id; an unpublished monitor starts with its own name as the suggestion
      names: {},
      saving: null,
      copied: false,
    }
  },

  computed: {
    published() {
      return this.monitors.filter((monitor) => monitor.publicVisible)
    },
    pageUrl() {
      if (!import.meta.client || !this.organization?.slug) return ''
      return buildPublicStatusUrl({
        orgSlug: this.organization.slug,
        project: this.project,
        appDomain: useRuntimeConfig().public.appDomain || 'localhost',
        protocol: window.location.protocol,
        port: window.location.port,
        statusDomain: this.domain?.status === 'active' ? this.domain.hostname : null,
      })
    },
    badgeUrl() {
      const path = `${publicApiBase(this.organization.slug, this.project.slug)}/status/badge.svg`
      return `${new URL(this.pageUrl).origin}${path}`
    },
    badgeSnippet() {
      return `<a href="${this.pageUrl}"><img src="${this.badgeUrl}" alt="Status" height="20"></a>`
    },
  },

  async mounted() {
    await this.load()
  },

  methods: {
    typeLabel(monitor) {
      return monitorTypeOption(monitor.type)?.label || monitor.type
    },
    typeIcon(monitor) {
      return monitorTypeOption(monitor.type)?.icon || 'lucide:activity'
    },

    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(`/api/status/projects/${this.project.id}/monitors`)
        this.canManage = Boolean(response.data.canManage)
        this.monitors = response.data.monitors
        this.names = Object.fromEntries(this.monitors.map((m) => [m.id, m.publicName || m.name]))
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the monitors')
      } finally {
        this.isLoading = false
      }
    },

    async save(monitor, body) {
      this.saving = monitor.id
      try {
        const response = await $fetch(`/api/status/projects/${this.project.id}/monitors/${monitor.id}`, {
          method: 'PATCH',
          body,
        })
        monitor.publicVisible = response.data.publicVisible
        monitor.publicName = response.data.publicName
        return true
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the status page'))
        return false
      } finally {
        this.names[monitor.id] = monitor.publicName || this.names[monitor.id]
        this.saving = null
      }
    },

    async setVisible(monitor, publicVisible) {
      const publicName = this.names[monitor.id].trim()
      const saved = await this.save(monitor, publicVisible ? { publicVisible, publicName } : { publicVisible })
      if (saved) toast.success(publicVisible ? 'Added to the status page' : 'Removed from the status page')
    },

    /** Only a published monitor's name is live; a draft is sent with the switch. */
    async saveName(monitor) {
      if (!monitor.publicVisible) return
      const publicName = this.names[monitor.id].trim()
      if (!publicName || publicName === monitor.publicName) {
        this.names[monitor.id] = monitor.publicName
        return
      }
      if (await this.save(monitor, { publicName })) toast.success('Public name saved')
    },

    async copySnippet() {
      try {
        await navigator.clipboard.writeText(this.badgeSnippet)
        this.copied = true
        setTimeout(() => (this.copied = false), 2000)
      } catch {
        toast.error('Could not copy. Select the text instead.')
      }
    },
  },
}
</script>
