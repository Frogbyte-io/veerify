<template>
  <SettingsSection
    data-testid="agent-handoff"
    title="Agent handoff"
    description="Where connected apps (for example a ChatGPT dot) send a task with “Hand to agent”: a webhook that starts an agent, such as a T3 Code webhook-triggered task. Deliveries are signed so the agent can check they came from Veerify."
  >
    <div v-if="isLoading" class="space-y-2 px-4 py-3" data-testid="agent-handoff-loading">
      <Skeleton class="h-4 w-48" />
      <Skeleton class="h-3.5 w-72" />
    </div>

    <div v-else-if="error" class="px-4 py-6 text-center" data-testid="agent-handoff-error">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else class="divide-y">
      <SettingsRow
        v-if="webhook"
        icon="lucide:webhook"
        :label="webhook.name"
        :description="statusText"
        data-testid="agent-handoff-current"
      >
        <Switch
          :model-value="webhook.enabled"
          aria-label="Enabled"
          data-testid="agent-handoff-enabled"
          :disabled="isSaving"
          @update:model-value="save({ enabled: $event === true })"
        />
      </SettingsRow>

      <form class="grid gap-3 px-4 py-3" data-testid="agent-handoff-form" @submit.prevent="save(formPatch)">
        <div class="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
          <div class="grid gap-1.5">
            <Label for="agent-handoff-name">Name</Label>
            <Input
              id="agent-handoff-name"
              v-model="name"
              maxlength="60"
              placeholder="e.g. T3 Code"
              data-testid="agent-handoff-name"
            />
          </div>
          <div class="grid gap-1.5">
            <Label for="agent-handoff-url">{{ webhook ? 'New URL (leave empty to keep)' : 'Webhook URL' }}</Label>
            <Input
              id="agent-handoff-url"
              v-model="url"
              type="url"
              maxlength="2000"
              placeholder="https://…"
              autocomplete="off"
              data-testid="agent-handoff-url"
            />
          </div>
        </div>
        <p v-if="formError" class="text-sm text-destructive" role="alert" data-testid="agent-handoff-form-error">
          {{ formError }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" size="sm" :disabled="isSaving || !canSubmit" data-testid="agent-handoff-save">
            <Icon v-if="isSaving" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            {{ webhook ? 'Save' : 'Add webhook' }}
          </Button>
          <template v-if="webhook">
            <Button
              type="button"
              variant="outline"
              size="sm"
              :disabled="isBusy"
              data-testid="agent-handoff-test"
              @click="test"
            >
              <Icon v-if="isTesting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              Send test
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              :disabled="isBusy"
              data-testid="agent-handoff-rotate"
              @click="save({ rotateSecret: true })"
            >
              New signing secret
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :disabled="isBusy"
              data-testid="agent-handoff-remove"
              @click="remove"
            >
              Remove
            </Button>
          </template>
        </div>
        <p
          v-if="testResult"
          class="text-xs"
          :class="testResult.ok ? 'text-muted-foreground' : 'text-destructive'"
          data-testid="agent-handoff-test-result"
        >
          {{ testResult.ok ? `Delivered (HTTP ${testResult.status})` : testResult.error }}
        </p>
      </form>
    </div>

    <Dialog :open="!!secret" @update:open="(open) => !open && (secret = '')">
      <!-- The only copy of the secret: no dismissal by a stray click or Escape, only Done or the close button. -->
      <DialogContent
        class="sm:max-w-[560px]"
        @interact-outside="(event) => event.preventDefault()"
        @escape-key-down="(event) => event.preventDefault()"
      >
        <DialogHeader>
          <DialogTitle>Signing secret</DialogTitle>
          <DialogDescription>
            Give this to the agent so it can check X-Veerify-Signature (HMAC-SHA256 of “timestamp.body”). It is shown
            once.
          </DialogDescription>
        </DialogHeader>
        <pre
          class="rounded-md bg-muted px-4 py-3 text-sm font-mono whitespace-pre-wrap break-all"
          data-testid="agent-handoff-secret"
          >{{ secret }}</pre
        >
        <DialogFooter>
          <Button variant="outline" data-testid="agent-handoff-secret-copy" @click="copySecret">
            <Icon name="lucide:copy" class="h-4 w-4" />
            Copy
          </Button>
          <Button @click="secret = ''">Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

export default {
  name: 'WorkspaceAgentHandoff',
  props: {
    organizationSlug: { type: String, required: true },
  },
  data() {
    return {
      webhook: null,
      isLoading: true,
      error: null,
      name: '',
      url: '',
      formError: '',
      isSaving: false,
      isTesting: false,
      testResult: null,
      secret: '',
    }
  },
  computed: {
    endpoint() {
      return `/api/orgs/${encodeURIComponent(this.organizationSlug)}/agent-webhook`
    },
    isBusy() {
      return this.isSaving || this.isTesting
    },
    canSubmit() {
      if (!this.webhook) return Boolean(this.url.trim())
      return Boolean(this.url.trim()) || this.name.trim() !== this.webhook.name
    },
    formPatch() {
      const patch = { name: this.name.trim() }
      if (this.url.trim()) patch.url = this.url.trim()
      return patch
    },
    statusText() {
      const w = this.webhook
      if (!w) return ''
      const target = `Sends to ${w.urlHint}`
      if (w.lastError) return `${target} · Last attempt failed: ${w.lastError}`
      if (w.lastDeliveredAt) return `${target} · Last delivered ${new Date(w.lastDeliveredAt).toLocaleString()}`
      return `${target} · Nothing sent yet`
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.endpoint)
        this.webhook = response.data
        this.name = this.webhook?.name ?? ''
      } catch (err) {
        this.error = apiErrorMessage(err, 'Failed to load the agent webhook')
      } finally {
        this.isLoading = false
      }
    },
    async save(patch) {
      this.isSaving = true
      this.formError = ''
      try {
        const response = await $fetch(this.endpoint, { method: 'PUT', body: patch })
        this.webhook = response.data.webhook
        // Only the fields this save sent are reset; other unsaved edits stay in the form.
        if ('name' in patch) this.name = this.webhook.name
        if (patch.url) this.url = ''
        if (response.data.secret) this.secret = response.data.secret
        else toast.success('Saved')
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not save the webhook')
      } finally {
        this.isSaving = false
      }
    },
    async test() {
      this.isTesting = true
      this.testResult = null
      try {
        const response = await $fetch(`${this.endpoint}/test`, { method: 'POST' })
        this.testResult = response.data
        // Refresh the delivery status only: the form (and any unsaved edits) stays as it is.
        try {
          const fresh = await $fetch(this.endpoint)
          this.webhook = fresh.data
        } catch (err) {
          this.formError = apiErrorMessage(err, 'The test ran, but the status could not be refreshed')
        }
      } catch (err) {
        this.testResult = { ok: false, error: apiErrorMessage(err, 'The test failed') }
      } finally {
        this.isTesting = false
      }
    },
    async copySecret() {
      try {
        await navigator.clipboard.writeText(this.secret)
        toast.success('Secret copied')
      } catch {
        toast.error('Could not copy; select the secret and copy it by hand')
      }
    },
    async remove() {
      this.isSaving = true
      try {
        await $fetch(this.endpoint, { method: 'DELETE' })
        this.webhook = null
        this.name = ''
        this.url = ''
        this.formError = ''
        this.testResult = null
        toast.success('Webhook removed')
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not remove the webhook')
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
