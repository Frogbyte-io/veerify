<template>
  <SettingsSection
    v-if="!siteAdded || isLoading || error || !data"
    title="Reports"
    description="Send the figures of this project by email, or share them with a link."
    data-testid="marketing-settings-reports"
  >
    <p v-if="!siteAdded" class="p-4 text-sm text-muted-foreground">Add your site first. Reports are about the site.</p>
    <div v-else-if="error" class="p-4 text-center">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load()">Retry</Button>
    </div>
    <div v-else class="space-y-3 p-4">
      <Skeleton v-for="n in 3" :key="n" class="h-12 w-full" />
    </div>
  </SettingsSection>

  <div v-else class="grid gap-6" data-testid="marketing-settings-reports">
    <SettingsSection
      title="Report by email"
      description="AI visibility, site audit, new mentions and what to do next, with the change since the time before."
    >
      <p v-if="!data.canManage" class="bg-muted/40 px-4 py-2.5 text-[13px] text-muted-foreground" role="note">
        Only project admins can change reports and share links.
      </p>
      <SettingsRow label="Send a report" label-for="report-enabled" :description="scheduleText">
        <Switch
          id="report-enabled"
          :model-value="data.schedule.enabled"
          :disabled="locked"
          data-testid="report-enabled"
          @update:model-value="(enabled) => saveSchedule({ enabled })"
        />
      </SettingsRow>
      <SettingsRow label="How often" stack>
        <Select
          :model-value="data.schedule.frequency"
          :disabled="locked"
          @update:model-value="(frequency) => saveSchedule({ frequency })"
        >
          <SelectTrigger class="w-full sm:w-64" aria-label="How often" data-testid="report-frequency">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="weekly">Weekly, on Monday</SelectItem>
            <SelectItem value="monthly">Monthly, on the first</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>

      <template v-if="data.canManage">
        <SettingsRow
          v-for="recipient in data.recipients"
          :key="recipient.id"
          :label="recipient.name || recipient.email || 'Former member'"
          :description="recipient.name ? recipient.email : ''"
          :muted="recipient.status !== 'active'"
          data-testid="report-recipient"
        >
          <Badge v-if="recipient.status !== 'active'" variant="muted">{{ STATUS_LABELS[recipient.status] }}</Badge>
          <Button
            v-if="recipient.status !== 'unsubscribed' || !recipient.userId"
            variant="ghost"
            size="icon"
            :aria-label="`Remove ${recipient.name || recipient.email || 'former member'}`"
            :disabled="saving"
            @click="removeRecipient(recipient)"
          >
            <Icon name="lucide:trash-2" class="h-4 w-4" />
          </Button>
        </SettingsRow>
        <form class="space-y-2 px-4 py-3" @submit.prevent="addEmail">
          <Label for="report-email">Add someone</Label>
          <div class="flex flex-wrap gap-2">
            <Input
              id="report-email"
              v-model="email"
              type="email"
              maxlength="254"
              placeholder="name@example.com"
              class="min-w-48 flex-1"
              :aria-invalid="Boolean(recipientError)"
              :disabled="saving"
              data-testid="report-email"
            />
            <Button type="submit" variant="outline" :disabled="saving || !email.trim()" data-testid="report-email-add">
              Add
            </Button>
            <DropdownMenu v-if="addablePeople.length">
              <DropdownMenuTrigger as-child>
                <Button type="button" variant="outline" :disabled="saving" data-testid="report-people">
                  <Icon name="lucide:users" class="mr-2 h-4 w-4" />
                  From the project
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="max-h-72 overflow-y-auto">
                <DropdownMenuItem
                  v-for="person in addablePeople"
                  :key="person.userId"
                  @select="addRecipient({ userId: person.userId })"
                >
                  {{ person.name }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <p v-if="recipientError" class="text-sm text-destructive" role="alert">{{ recipientError }}</p>
          <p class="text-[13px] text-muted-foreground">
            People outside the project get the report without a link to Veerify. Every email has an unsubscribe link.
          </p>
        </form>
      </template>
    </SettingsSection>

    <SettingsSection
      v-if="data.canManage"
      title="Share links"
      description="A page with the last 30 days, always up to date, for anyone who has the link. It cannot change anything, and search engines do not list it."
      data-testid="report-links"
    >
      <div v-for="link in data.links" :key="link.id" class="px-4 py-3" data-testid="report-link">
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">{{ link.name }}</p>
            <p class="text-[13px] text-muted-foreground">
              {{ link.expired ? 'Expired' : 'Works until' }} {{ formatDate(link.expiresAt) }}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            :aria-label="`${link.expired ? 'Remove' : 'Revoke'} ${link.name}`"
            :disabled="saving"
            data-testid="report-link-revoke"
            @click="link.expired ? revoke(link) : (revoking = link)"
          >
            {{ link.expired ? 'Remove' : 'Revoke' }}
          </Button>
        </div>
        <MarketingCopyField v-if="link.url" :value="link.url" />
      </div>
      <form class="space-y-2 px-4 py-3" @submit.prevent="createLink">
        <Label for="report-link-name">New link</Label>
        <div class="flex flex-wrap gap-2">
          <Input
            id="report-link-name"
            v-model="linkName"
            maxlength="80"
            placeholder="Who it is for"
            class="min-w-40 flex-1"
            :disabled="saving"
            data-testid="report-link-name"
          />
          <Select v-model="linkDays" :disabled="saving">
            <SelectTrigger class="w-36" aria-label="Works for" data-testid="report-link-days">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="option in LINK_DAYS" :key="option.days" :value="option.days">
                {{ option.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline" :disabled="saving || !linkName.trim()" data-testid="report-link-add">
            Create link
          </Button>
        </div>
        <p v-if="linkError" class="text-sm text-destructive" role="alert">{{ linkError }}</p>
      </form>
    </SettingsSection>

    <Dialog :open="revoking !== null" @update:open="(open) => !open && (revoking = null)">
      <DialogContent v-if="revoking">
        <DialogHeader>
          <DialogTitle>Revoke "{{ revoking.name }}"?</DialogTitle>
          <DialogDescription>The link stops working right away for everyone who has it.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="revoking = null">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="saving"
            data-testid="report-link-revoke-confirm"
            @click="revoke(revoking)"
          >
            Revoke
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorDetails, apiErrorMessage } from '~/lib/api-error'

const STATUS_LABELS = { unsubscribed: 'Unsubscribed', no_access: 'No longer in the project' }
const LINK_DAYS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
]

/** The report email and the share links of a project (#64). */
export default {
  name: 'MarketingSettingsReports',

  props: {
    project: { type: Object, required: true },
    siteAdded: { type: Boolean, default: false },
  },

  data() {
    return {
      STATUS_LABELS,
      LINK_DAYS,
      data: null,
      isLoading: false,
      error: null,
      saving: false,
      email: '',
      recipientError: null,
      linkName: '',
      linkDays: 30,
      linkError: null,
      revoking: null,
    }
  },

  computed: {
    base() {
      return `/api/marketing/projects/${this.project.id}/reports`
    },
    locked() {
      return this.saving || !this.data.canManage
    },
    scheduleText() {
      const { enabled, nextSendAt } = this.data.schedule
      if (!enabled) return 'Nothing is sent until this is on.'
      if (this.data.recipients && !this.data.recipients.some((item) => item.status === 'active')) {
        return 'Nobody gets it yet. Add someone below.'
      }
      return `The next one goes out on ${this.formatDate(nextSendAt)}.`
    },
    addablePeople() {
      const listed = new Set(this.data.recipients.map((item) => item.userId))
      return this.data.people.filter((person) => !listed.has(person.userId))
    },
  },

  watch: {
    siteAdded: {
      immediate: true,
      handler(value) {
        if (value) this.load()
      },
    },
    'project.id'() {
      this.data = null
      if (this.siteAdded) this.load()
    },
  },

  methods: {
    formatDate(value) {
      return new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    },

    describe(err, fallback) {
      return apiErrorDetails(err)?.[0]?.message || apiErrorMessage(err, fallback)
    },

    async load(silent = false) {
      const projectId = this.project.id
      if (!silent) this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.base)
        if (projectId === this.project.id) this.data = response.data
      } catch (err) {
        if (projectId !== this.project.id) return
        const message = apiErrorMessage(err, 'Failed to load the reports')
        if (silent) toast.error(message)
        else this.error = message
      } finally {
        if (projectId === this.project.id) this.isLoading = false
      }
    },

    /** Runs one change and shows the stored state after it; resolves whether it worked. */
    async change(action, onError) {
      this.saving = true
      try {
        await action()
        await this.load(true)
        return true
      } catch (err) {
        onError(err)
        return false
      } finally {
        this.saving = false
      }
    },

    saveSchedule(changes) {
      const { enabled, frequency } = this.data.schedule
      return this.change(
        () => $fetch(`${this.base}/schedule`, { method: 'PUT', body: { enabled, frequency, ...changes } }),
        (err) => toast.error(apiErrorMessage(err, 'Failed to save the report'))
      )
    },

    addRecipient(body) {
      this.recipientError = null
      return this.change(
        () => $fetch(`${this.base}/recipients`, { method: 'POST', body }),
        (err) => (this.recipientError = this.describe(err, 'Failed to add this person'))
      )
    },

    async addEmail() {
      if (await this.addRecipient({ email: this.email })) this.email = ''
    },

    removeRecipient(recipient) {
      return this.change(
        () => $fetch(`${this.base}/recipients/${recipient.id}`, { method: 'DELETE' }),
        (err) => toast.error(apiErrorMessage(err, 'Failed to remove this person'))
      )
    },

    async createLink() {
      this.linkError = null
      const created = await this.change(
        () => $fetch(`${this.base}/links`, { method: 'POST', body: { name: this.linkName, days: this.linkDays } }),
        (err) => (this.linkError = this.describe(err, 'Failed to create the link'))
      )
      if (created) this.linkName = ''
    },

    async revoke(link) {
      const done = await this.change(
        () => $fetch(`${this.base}/links/${link.id}`, { method: 'DELETE' }),
        (err) => toast.error(apiErrorMessage(err, 'Failed to revoke the link'))
      )
      if (done) this.revoking = null
    },
  },
}
</script>
