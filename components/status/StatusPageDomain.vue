<template>
  <SettingsSection
    title="Custom domain"
    description="Give the status page an address of its own, such as status.example.com. It also stays on your public site."
    data-testid="status-domain"
  >
    <div v-if="isLoading" class="p-4"><Skeleton class="h-9 w-full" /></div>
    <div v-else-if="error" class="p-4 text-sm">
      <p class="mb-2 text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </div>
    <template v-else>
      <form v-if="canManage" class="p-4" @submit.prevent="save">
        <Field>
          <FieldLabel for="status-domain-input">Domain</FieldLabel>
          <div class="flex flex-wrap gap-2">
            <Input
              id="status-domain-input"
              v-model="hostname"
              maxlength="253"
              placeholder="status.example.com"
              class="min-w-0 flex-1 basis-48 font-mono"
              autocapitalize="off"
              spellcheck="false"
              :disabled="busy !== null"
              data-testid="status-domain-input"
            />
            <Button type="submit" :disabled="busy !== null || !changed" data-testid="status-domain-save">
              <Icon v-if="busy === 'save'" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              Save
            </Button>
            <Button
              v-if="domain"
              type="button"
              variant="outline"
              :disabled="busy !== null"
              data-testid="status-domain-remove"
              @click="remove"
            >
              <Icon name="lucide:unlink" class="h-4 w-4" />
              Remove
            </Button>
          </div>
          <FieldDescription class="text-[13px]">
            Use a subdomain you control, and not the one your public site uses.
          </FieldDescription>
        </Field>
      </form>
      <p v-else-if="!domain" class="px-4 py-3 text-sm text-muted-foreground">
        No domain yet. Project admins can connect one.
      </p>

      <SettingsRow v-if="domain" :label="domain.hostname" :description="statusText">
        <Badge :variant="badge.variant" data-testid="status-domain-state" :data-state="domain.status">
          {{ badge.label }}
        </Badge>
        <Button
          v-if="canManage"
          variant="outline"
          size="sm"
          :disabled="busy !== null"
          data-testid="status-domain-verify"
          @click="verify"
        >
          <Icon v-if="busy === 'verify'" name="lucide:loader-2" class="h-3.5 w-3.5 animate-spin" />
          <Icon v-else name="lucide:search-check" class="h-3.5 w-3.5" />
          Check DNS
        </Button>
      </SettingsRow>

      <template v-if="domain && domain.status !== 'active' && domain.dnsRecords.length > 0">
        <p class="bg-muted/40 px-4 py-2 text-[13px] text-muted-foreground">
          Add these records with your DNS provider, then check DNS. Changes can take a while to spread.
        </p>
        <div
          v-for="record in domain.dnsRecords"
          :key="`${record.type}-${record.name}-${record.value}`"
          class="grid gap-2 px-4 py-3 text-[13px] sm:grid-cols-[4rem_1fr_1fr]"
          data-testid="status-domain-record"
        >
          <span class="font-mono">{{ record.type }}</span>
          <div v-for="field in ['name', 'value']" :key="field" class="flex min-w-0 items-start gap-1">
            <code class="min-w-0 flex-1 break-all font-mono">{{ record[field] }}</code>
            <Button
              variant="ghost"
              size="icon"
              class="h-6 w-6 shrink-0"
              :aria-label="`Copy the ${record.type} ${field}`"
              @click="copy(record[field])"
            >
              <Icon name="lucide:copy" class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </template>
    </template>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

const BADGES = {
  active: { variant: 'success', label: 'Connected' },
  error: { variant: 'danger', label: 'Error' },
}

/** Status settings → Status page → Custom domain: the domain that opens the status page at its root. */
export default {
  name: 'StatusPageDomain',

  props: {
    projectId: { type: String, required: true },
    canManage: { type: Boolean, default: false },
    /** Whether visitors can open the page now (public project, something published) */
    pageIsLive: { type: Boolean, default: false },
  },

  emits: ['change'],

  data() {
    return {
      isLoading: true,
      error: null,
      domain: null,
      hostname: '',
      // 'save' | 'remove' | 'verify' while a request runs
      busy: null,
    }
  },

  computed: {
    api() {
      return `/api/status/projects/${this.projectId}/domain`
    },
    changed() {
      const value = this.hostname.trim().toLowerCase()
      return value !== '' && value !== this.domain?.hostname
    },
    badge() {
      return BADGES[this.domain.status] || { variant: 'warning', label: 'Waiting for DNS' }
    },
    statusText() {
      if (this.domain.status !== 'active') {
        return this.domain.message || 'The domain opens your status page once its DNS records are found.'
      }
      return this.pageIsLive
        ? 'Visitors can open your status page here.'
        : 'Ready. It shows nothing until the project is public and a monitor is published.'
    },
  },

  async mounted() {
    await this.load()
  },

  methods: {
    show(domain) {
      this.domain = domain
      this.hostname = domain?.hostname || ''
      this.$emit('change', domain)
    },

    async load() {
      this.isLoading = true
      this.error = null
      try {
        this.show((await $fetch(this.api)).data)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the domain')
      } finally {
        this.isLoading = false
      }
    },

    async run(action, request, fallback) {
      this.busy = action
      try {
        this.show((await request()).data)
        return true
      } catch (err) {
        toast.error(apiErrorMessage(err, fallback))
        return false
      } finally {
        this.busy = null
      }
    },

    async save() {
      if (!this.changed) return
      const body = { hostname: this.hostname.trim() }
      const saved = await this.run('save', () => $fetch(this.api, { method: 'PUT', body }), 'Could not save the domain')
      if (saved)
        toast.success(this.domain.status === 'active' ? 'Domain connected' : 'Domain saved. Add its DNS records')
    },

    async remove() {
      const removed = await this.run(
        'remove',
        () => $fetch(this.api, { method: 'DELETE' }),
        'Could not remove the domain'
      )
      if (removed) toast.success('Domain removed')
    },

    async verify() {
      const checked = await this.run(
        'verify',
        () => $fetch(`${this.api}/verify`, { method: 'POST' }),
        'DNS check failed. Please try again.'
      )
      if (!checked) return
      if (this.domain.status === 'active') toast.success('Domain connected')
      else toast.warning('The DNS records were not found yet')
    },

    async copy(value) {
      try {
        await navigator.clipboard.writeText(value)
        toast.success('Copied')
      } catch {
        toast.error('Could not copy. Select the text instead.')
      }
    },
  },
}
</script>
