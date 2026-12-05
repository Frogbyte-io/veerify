<template>
  <div class="space-y-6">
    <Card data-testid="discord-webhooks-card">
      <CardHeader>
        <div class="flex items-start justify-between gap-4">
          <div>
            <CardTitle class="flex items-center gap-2">
              <Icon name="lucide:message-square-share" class="h-5 w-5" />
              Discord
            </CardTitle>
            <CardDescription>
              Post feedback, Inbox and Status events into Discord channels. In Discord, open a channel's settings,
              choose Integrations → Webhooks, create a webhook and copy its URL.
            </CardDescription>
          </div>
          <Button
            v-if="canAdmin"
            size="sm"
            :disabled="isLoading || atLimit"
            data-testid="discord-webhook-add"
            @click="openCreateDialog"
          >
            <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
            Add webhook
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <!-- Not an admin: the list itself is admin-only -->
        <p v-if="!canAdmin" class="text-sm text-muted-foreground">Project admins can manage Discord webhooks.</p>

        <!-- Loading -->
        <div v-else-if="isLoading" class="space-y-3">
          <Skeleton v-for="n in 2" :key="n" class="h-20 w-full" />
        </div>

        <!-- Error -->
        <div v-else-if="error" class="text-center py-6">
          <p class="text-sm text-destructive mb-2">{{ error }}</p>
          <Button variant="outline" size="sm" @click="loadWebhooks">
            <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
            Retry
          </Button>
        </div>

        <!-- Empty -->
        <div v-else-if="webhooks.length === 0" class="text-center py-8">
          <Icon name="lucide:message-square-share" class="w-10 h-10 mx-auto text-muted-foreground mb-3" />
          <p class="text-sm text-muted-foreground mb-3">No Discord webhooks yet</p>
          <Button size="sm" @click="openCreateDialog">Add your first webhook</Button>
        </div>

        <!-- List -->
        <div v-else class="space-y-2">
          <div
            v-for="hook in webhooks"
            :key="hook.id"
            :data-testid="`discord-webhook-${hook.id}`"
            class="rounded-lg border p-3 space-y-2"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <p class="font-medium text-sm truncate">{{ hook.name }}</p>
                  <Badge v-if="hook.disabledReason === 'webhook_gone'" variant="destructive" class="text-xs">
                    Switched off: webhook not found
                  </Badge>
                  <Badge v-else-if="!hook.enabled" variant="secondary" class="text-xs">Off</Badge>
                  <Badge
                    v-if="hook.mentionOnDown && hook.events.includes('monitor_down')"
                    variant="outline"
                    class="text-xs font-normal"
                  >
                    @here on down alerts
                  </Badge>
                </div>
                <p
                  class="text-xs font-mono text-muted-foreground truncate"
                  :data-testid="`discord-webhook-hint-${hook.id}`"
                >
                  {{ hook.urlHint }}
                </p>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <Switch
                  :model-value="hook.enabled"
                  :disabled="busyId === hook.id"
                  :aria-label="`${hook.enabled ? 'Switch off' : 'Switch on'} ${hook.name}`"
                  @update:model-value="(value) => setEnabled(hook, value)"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  :disabled="testingId === hook.id"
                  :data-testid="`discord-webhook-test-${hook.id}`"
                  @click="sendTest(hook)"
                >
                  <Icon
                    :name="testingId === hook.id ? 'lucide:loader-2' : 'lucide:send'"
                    :class="['w-4 h-4 mr-1.5', testingId === hook.id ? 'animate-spin' : '']"
                  />
                  Send test
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  title="Edit"
                  :aria-label="`Edit ${hook.name}`"
                  :data-testid="`discord-webhook-edit-${hook.id}`"
                  @click="openEditDialog(hook)"
                >
                  <Icon name="lucide:pencil" class="w-4 h-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8 text-destructive hover:text-destructive"
                  title="Remove"
                  :aria-label="`Remove ${hook.name}`"
                  :data-testid="`discord-webhook-remove-${hook.id}`"
                  @click="openDeleteDialog(hook)"
                >
                  <Icon name="lucide:trash-2" class="w-4 h-4" />
                </Button>
              </div>
            </div>
            <div class="flex flex-wrap gap-1">
              <Badge v-for="type in hook.events" :key="type" variant="outline" class="text-xs font-normal">
                {{ eventLabel(type) }}
              </Badge>
            </div>
            <p
              v-if="showError(hook)"
              class="flex items-start gap-1.5 text-xs text-destructive"
              :data-testid="`discord-webhook-error-${hook.id}`"
            >
              <Icon name="lucide:alert-circle" class="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{{ hook.lastError }} ({{ formatDate(hook.lastErrorAt) }})</span>
            </p>
            <p v-else-if="hook.lastDeliveredAt" class="text-xs text-muted-foreground">
              Last delivered {{ formatDate(hook.lastDeliveredAt) }}
            </p>
          </div>
          <p v-if="atLimit" class="text-xs text-muted-foreground">
            A project can have at most {{ maxWebhooks }} webhooks.
          </p>
        </div>
      </CardContent>
    </Card>

    <!-- Create / edit dialog -->
    <Dialog :open="showFormDialog" @update:open="showFormDialog = $event">
      <DialogContent class="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{{ editing ? 'Edit Discord webhook' : 'Add Discord webhook' }}</DialogTitle>
          <DialogDescription> The URL is stored encrypted and is not shown again after saving. </DialogDescription>
        </DialogHeader>
        <form class="space-y-4 py-2" @submit.prevent="saveWebhook">
          <div class="space-y-2">
            <Label for="discord-webhook-name">Name</Label>
            <Input
              id="discord-webhook-name"
              v-model="form.name"
              data-testid="discord-webhook-name"
              maxlength="80"
              placeholder="e.g. #feedback"
            />
          </div>
          <div class="space-y-2">
            <Label for="discord-webhook-url">Webhook URL</Label>
            <Input
              id="discord-webhook-url"
              v-model="form.url"
              type="password"
              autocomplete="off"
              maxlength="512"
              :placeholder="editing ? `Leave empty to keep ${editing.urlHint}` : 'https://discord.com/api/webhooks/…'"
              data-testid="discord-webhook-url"
            />
          </div>
          <fieldset class="space-y-2">
            <legend class="text-sm font-medium mb-1">Events</legend>
            <label v-for="option in eventOptions" :key="option.value" class="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                class="h-4 w-4 mt-0.5 rounded border-input"
                :checked="form.events.includes(option.value)"
                :data-testid="`discord-webhook-event-${option.value}`"
                @change="toggleEvent(option.value, $event.target.checked)"
              />
              <span>
                {{ option.label }}
                <span class="block text-xs text-muted-foreground">{{ option.description }}</span>
              </span>
            </label>
          </fieldset>
          <label v-if="form.events.includes('monitor_down')" class="flex items-start gap-2 text-sm">
            <input
              v-model="form.mentionOnDown"
              type="checkbox"
              class="h-4 w-4 mt-0.5 rounded border-input"
              data-testid="discord-webhook-mention"
            />
            <span>
              Mention @here on monitor down alerts
              <span class="block text-xs text-muted-foreground">
                Pings everyone online in the channel. Other events never ping anyone.
              </span>
            </span>
          </label>
          <p v-if="formError" class="text-sm text-destructive" role="alert">{{ formError }}</p>
        </form>
        <DialogFooter>
          <Button variant="outline" @click="showFormDialog = false">Cancel</Button>
          <Button :disabled="!canSave || isSaving" data-testid="discord-webhook-save" @click="saveWebhook">
            <Icon v-if="isSaving" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            {{ editing ? 'Save' : 'Add webhook' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Delete dialog -->
    <Dialog :open="showDeleteDialog" @update:open="showDeleteDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Remove Discord webhook</DialogTitle>
          <DialogDescription>
            Stop posting to "{{ deleting?.name }}"? The webhook stays in Discord until you delete it there.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDeleteDialog = false">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="isDeleting"
            data-testid="discord-webhook-remove-confirm"
            @click="deleteWebhook"
          >
            <Icon v-if="isDeleting" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

// Keys match DISCORD_EVENT_TYPES in server/services/discord/events.ts.
const EVENT_OPTIONS = [
  { value: 'new_feedback', label: 'New feedback', description: 'Feedback posted on any board of this project' },
  {
    value: 'new_comment',
    label: 'New comment',
    description: 'Public comments on feedback (internal notes are skipped)',
  },
  { value: 'status_change', label: 'Status change', description: 'A feedback item moves to another status' },
  {
    value: 'new_conversation',
    label: 'New Inbox conversation',
    description: 'Mail or a website form opens a conversation',
  },
  { value: 'inbound_message', label: 'Inbox reply', description: 'A customer replies on an existing conversation' },
  { value: 'sla_breach', label: 'SLA breach', description: 'A Helpdesk conversation misses an SLA target' },
  {
    value: 'monitor_down',
    label: 'Monitor down',
    description: 'A status monitor goes down, with a reminder every 30 minutes until acknowledged',
  },
  { value: 'monitor_up', label: 'Monitor back up', description: 'A status monitor recovers' },
]

const DEFAULT_EVENTS = ['new_feedback', 'new_conversation', 'sla_breach']
const MAX_WEBHOOKS = 10

export default {
  name: 'ProjectSettingsIntegrations',
  props: {
    project: {
      type: Object,
      required: true,
    },
  },
  emits: ['updated'],
  data() {
    return {
      webhooks: [],
      isLoading: true,
      error: null,
      eventOptions: EVENT_OPTIONS,
      maxWebhooks: MAX_WEBHOOKS,
      showFormDialog: false,
      editing: null,
      form: { name: '', url: '', events: [], mentionOnDown: false },
      formError: null,
      isSaving: false,
      showDeleteDialog: false,
      deleting: null,
      isDeleting: false,
      testingId: null,
      busyId: null,
    }
  },
  computed: {
    canAdmin() {
      return this.project?.role === 'admin'
    },
    baseUrl() {
      return `/api/projects/${this.project.slug}/discord-webhooks`
    },
    atLimit() {
      return this.webhooks.length >= MAX_WEBHOOKS
    },
    canSave() {
      if (!this.form.name.trim() || this.form.events.length === 0) return false
      return this.editing ? true : Boolean(this.form.url.trim())
    },
  },
  async mounted() {
    if (this.canAdmin) await this.loadWebhooks()
    else this.isLoading = false
  },
  methods: {
    errorMessage(err, fallback) {
      return err?.data?.error?.message || err?.statusMessage || fallback
    },
    eventLabel(value) {
      return EVENT_OPTIONS.find((option) => option.value === value)?.label || value
    },
    formatDate(value) {
      return value ? new Date(value).toLocaleString() : ''
    },
    showError(hook) {
      if (!hook.lastError || !hook.lastErrorAt) return false
      if (!hook.lastDeliveredAt) return true
      return new Date(hook.lastErrorAt) > new Date(hook.lastDeliveredAt)
    },
    replaceWebhook(updated) {
      if (!updated) return
      this.webhooks = this.webhooks.map((hook) => (hook.id === updated.id ? updated : hook))
    },
    async loadWebhooks() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.baseUrl)
        this.webhooks = Array.isArray(response?.data) ? response.data : []
      } catch (err) {
        this.error = this.errorMessage(err, 'Failed to load Discord webhooks')
      } finally {
        this.isLoading = false
      }
    },
    openCreateDialog() {
      this.editing = null
      this.form = { name: '', url: '', events: [...DEFAULT_EVENTS], mentionOnDown: false }
      this.formError = null
      this.showFormDialog = true
    },
    openEditDialog(hook) {
      this.editing = hook
      this.form = { name: hook.name, url: '', events: [...hook.events], mentionOnDown: Boolean(hook.mentionOnDown) }
      this.formError = null
      this.showFormDialog = true
    },
    toggleEvent(value, checked) {
      const events = new Set(this.form.events)
      if (checked) events.add(value)
      else events.delete(value)
      this.form.events = EVENT_OPTIONS.map((option) => option.value).filter((key) => events.has(key))
    },
    async saveWebhook() {
      if (!this.canSave || this.isSaving) return
      this.isSaving = true
      this.formError = null
      const body = {
        name: this.form.name.trim(),
        events: this.form.events,
        mentionOnDown: this.form.events.includes('monitor_down') && this.form.mentionOnDown,
      }
      if (this.form.url.trim()) body.url = this.form.url.trim()
      try {
        if (this.editing) {
          const response = await $fetch(`${this.baseUrl}/${this.editing.id}`, { method: 'PATCH', body })
          this.replaceWebhook(response?.data)
          toast.success('Discord webhook saved')
        } else {
          const response = await $fetch(this.baseUrl, { method: 'POST', body })
          if (response?.data) this.webhooks = [...this.webhooks, response.data]
          toast.success('Discord webhook added. Send a test message to check it.')
        }
        this.showFormDialog = false
      } catch (err) {
        this.formError = this.errorMessage(err, 'Failed to save the Discord webhook')
      } finally {
        this.isSaving = false
      }
    },
    async setEnabled(hook, enabled) {
      this.busyId = hook.id
      try {
        const response = await $fetch(`${this.baseUrl}/${hook.id}`, { method: 'PATCH', body: { enabled } })
        this.replaceWebhook(response?.data)
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to update the Discord webhook'))
      } finally {
        this.busyId = null
      }
    },
    async sendTest(hook) {
      this.testingId = hook.id
      try {
        const response = await $fetch(`${this.baseUrl}/${hook.id}/test`, { method: 'POST' })
        const result = response?.data || {}
        this.replaceWebhook(result.webhook)
        if (result.delivered) toast.success('Test message sent to Discord')
        else toast.error(result.error || 'Discord did not accept the test message')
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to send the test message'))
      } finally {
        this.testingId = null
      }
    },
    openDeleteDialog(hook) {
      this.deleting = hook
      this.showDeleteDialog = true
    },
    async deleteWebhook() {
      if (!this.deleting) return
      this.isDeleting = true
      try {
        await $fetch(`${this.baseUrl}/${this.deleting.id}`, { method: 'DELETE' })
        this.webhooks = this.webhooks.filter((hook) => hook.id !== this.deleting.id)
        this.showDeleteDialog = false
        toast.success('Discord webhook removed')
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to remove the Discord webhook'))
      } finally {
        this.isDeleting = false
      }
    },
  },
}
</script>
