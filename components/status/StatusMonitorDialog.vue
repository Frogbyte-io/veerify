<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{{ monitor ? 'Edit monitor' : 'Add monitor' }}</DialogTitle>
        <DialogDescription>
          {{ monitor ? typeOption?.description : 'Choose what to watch. You can change the details later.' }}
        </DialogDescription>
      </DialogHeader>

      <form id="status-monitor-form" class="space-y-5 py-1" @submit.prevent="save">
        <!-- Type (create only) -->
        <fieldset v-if="!monitor" class="space-y-2">
          <legend class="text-sm font-medium mb-1">Type</legend>
          <div class="grid gap-2 sm:grid-cols-2">
            <button
              v-for="option in typeOptions"
              :key="option.value"
              type="button"
              :data-testid="`status-type-${option.value}`"
              :aria-pressed="form.type === option.value"
              :class="[
                'flex items-start gap-3 rounded-lg border p-3 text-left text-sm transition-colors',
                form.type === option.value ? 'border-primary bg-primary/5' : 'hover:border-foreground/30',
              ]"
              @click="selectType(option.value)"
            >
              <Icon :name="option.icon" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span class="min-w-0">
                <span class="block font-medium">{{ option.label }}</span>
                <span class="block text-xs text-muted-foreground">{{ option.description }}</span>
              </span>
            </button>
          </div>
        </fieldset>

        <div class="space-y-2">
          <Label for="status-monitor-name">Name</Label>
          <Input
            id="status-monitor-name"
            v-model="form.name"
            maxlength="80"
            :placeholder="namePlaceholder"
            data-testid="status-monitor-name"
          />
        </div>

        <!-- HTTP -->
        <template v-if="form.type === 'http'">
          <div class="space-y-2">
            <Label for="status-http-url">URL</Label>
            <Input
              id="status-http-url"
              v-model="config.url"
              type="url"
              placeholder="https://example.com/health"
              data-testid="status-monitor-url"
            />
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-2">
              <Label for="status-http-keyword">Page must contain (optional)</Label>
              <Input
                id="status-http-keyword"
                v-model="config.keyword"
                maxlength="200"
                :disabled="config.method === 'HEAD'"
                :placeholder="config.method === 'HEAD' ? 'Needs the GET method' : 'e.g. Sign in'"
              />
            </div>
            <div class="space-y-2">
              <Label for="status-http-keyword-mode">Keyword rule</Label>
              <select id="status-http-keyword-mode" v-model="config.keywordMode" :class="selectClass">
                <option value="contains">Down if the word is missing</option>
                <option value="not_contains">Down if the word appears</option>
              </select>
            </div>
          </div>
          <div class="grid gap-4 sm:grid-cols-3">
            <div class="space-y-2">
              <Label for="status-http-codes">Expected status codes</Label>
              <Input id="status-http-codes" v-model="expectedCodesText" placeholder="Any 2xx or 3xx" />
            </div>
            <div class="space-y-2">
              <Label for="status-http-method">Method</Label>
              <select id="status-http-method" v-model="config.method" :class="selectClass">
                <option value="GET">GET</option>
                <option value="HEAD">HEAD</option>
              </select>
            </div>
            <div class="space-y-2">
              <Label for="status-http-timeout">Timeout (seconds)</Label>
              <Input
                id="status-http-timeout"
                v-model="timeoutSeconds"
                type="number"
                min="1"
                max="30"
                @blur="clampTimeout"
              />
            </div>
          </div>
          <p class="text-xs text-muted-foreground">
            Redirects are not followed. Enter the final address. The keyword is looked for in the first 1 MiB of the
            page.
          </p>
        </template>

        <!-- Provider status page -->
        <template v-else-if="form.type === 'provider_status'">
          <div class="space-y-2">
            <Label for="status-provider-url">Status page</Label>
            <Input
              id="status-provider-url"
              v-model="config.url"
              type="url"
              placeholder="https://status.postmarkapp.com"
              data-testid="status-monitor-url"
            />
            <p class="text-xs text-muted-foreground">
              Works with Atlassian Statuspage pages, which most providers use (Postmark, Mailgun, Cloudflare, GitHub,
              Discord).
            </p>
          </div>
          <div class="space-y-2">
            <Label for="status-provider-fail">Alert on</Label>
            <select id="status-provider-fail" v-model="config.failOn" :class="selectClass">
              <option value="minor">Any incident, including degraded performance</option>
              <option value="major">Major and critical outages only</option>
            </select>
          </div>
        </template>

        <!-- SMTP / IMAP / SSL host + port -->
        <template v-else-if="form.type === 'smtp' || form.type === 'imap' || form.type === 'ssl'">
          <div class="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <div class="space-y-2">
              <Label for="status-host">Host</Label>
              <Input
                id="status-host"
                v-model="config.host"
                :placeholder="form.type === 'ssl' ? 'example.com' : 'mail.example.com'"
                data-testid="status-monitor-host"
              />
            </div>
            <div class="space-y-2">
              <Label for="status-port">Port</Label>
              <Input id="status-port" v-model.number="config.port" type="number" min="1" max="65535" />
            </div>
          </div>
          <div v-if="form.type === 'smtp'" class="space-y-2">
            <Label for="status-smtp-security">Security</Label>
            <select id="status-smtp-security" v-model="config.security" :class="selectClass" @change="suggestPort">
              <option value="starttls">STARTTLS (usually port 587 or 25)</option>
              <option value="tls">TLS from the start (usually port 465)</option>
              <option value="none">None, greeting only</option>
            </select>
          </div>
          <div v-if="form.type === 'imap'" class="space-y-2">
            <Label for="status-imap-security">Security</Label>
            <select id="status-imap-security" v-model="config.security" :class="selectClass" @change="suggestPort">
              <option value="tls">TLS (usually port 993)</option>
              <option value="none">None (usually port 143)</option>
            </select>
          </div>
          <div v-if="form.type === 'ssl'" class="space-y-2">
            <Label for="status-ssl-warn">Alert this many days before expiry</Label>
            <Input id="status-ssl-warn" v-model.number="config.warnDays" type="number" min="1" max="90" />
          </div>
          <p v-if="form.type !== 'ssl'" class="text-xs text-muted-foreground">
            Veerify connects and reads the server's greeting. It does not log in.
          </p>
        </template>

        <!-- Domain -->
        <template v-else-if="form.type === 'domain'">
          <div class="grid gap-4 sm:grid-cols-[1fr_9rem]">
            <div class="space-y-2">
              <Label for="status-domain">Domain</Label>
              <Input
                id="status-domain"
                v-model="config.domain"
                placeholder="example.com"
                data-testid="status-monitor-domain"
              />
            </div>
            <div class="space-y-2">
              <Label for="status-domain-warn">Days of warning</Label>
              <Input id="status-domain-warn" v-model.number="config.warnDays" type="number" min="1" max="365" />
            </div>
          </div>
        </template>

        <!-- Heartbeat -->
        <template v-else-if="form.type === 'heartbeat'">
          <p class="text-sm text-muted-foreground">
            After saving you get a URL. Call it from your job each time it finishes, for example
            <code class="rounded bg-muted px-1 py-0.5 text-xs">curl -fsS &lt;url&gt;</code>.
          </p>
          <div class="space-y-2">
            <Label for="status-heartbeat-grace">Grace period (minutes)</Label>
            <Input
              id="status-heartbeat-grace"
              v-model="graceMinutes"
              type="number"
              min="0"
              max="1440"
              @blur="clampGrace"
            />
            <p class="text-xs text-muted-foreground">
              The monitor goes down once the expected interval plus this grace period passes with no ping.
            </p>
          </div>
        </template>

        <!-- Mail delivery -->
        <template v-else-if="form.type === 'mail_delivery'">
          <p class="text-sm text-muted-foreground">
            Watches replies sent from this project's Inbox. Bounces to a single bad address will not trigger it on their
            own.
          </p>
          <div class="grid gap-4 sm:grid-cols-3">
            <div class="space-y-2">
              <Label for="status-mail-window">Window (minutes)</Label>
              <Input id="status-mail-window" v-model.number="config.windowMinutes" type="number" min="15" max="1440" />
            </div>
            <div class="space-y-2">
              <Label for="status-mail-min">At least this many failed</Label>
              <Input id="status-mail-min" v-model.number="config.minFailures" type="number" min="1" max="100" />
            </div>
            <div class="space-y-2">
              <Label for="status-mail-rate">And at least (%)</Label>
              <Input id="status-mail-rate" v-model.number="config.failureRatePercent" type="number" min="1" max="100" />
            </div>
          </div>
        </template>

        <div class="grid gap-4 sm:grid-cols-2">
          <div class="space-y-2">
            <Label for="status-interval">{{ form.type === 'heartbeat' ? 'Expect a ping' : 'Check' }}</Label>
            <select id="status-interval" v-model.number="form.intervalSeconds" :class="selectClass">
              <option v-for="option in intervalOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </div>
          <div v-if="!typeOption?.fixedThreshold" class="space-y-2">
            <Label for="status-threshold">Down after</Label>
            <select id="status-threshold" v-model.number="form.failureThreshold" :class="selectClass">
              <option v-for="n in 10" :key="n" :value="n">
                {{ n === 1 ? 'The first failed check' : `${n} failed checks in a row` }}
              </option>
            </select>
          </div>
        </div>

        <label class="flex items-start gap-2 text-sm">
          <input
            v-model="form.emailAlerts"
            type="checkbox"
            class="mt-0.5 h-4 w-4 rounded border-input accent-primary"
          />
          <span>
            Send alert emails
            <span class="block text-xs text-muted-foreground">
              To members who turned on status emails. Discord alerts follow the project's Discord webhooks.
            </span>
          </span>
        </label>

        <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
      </form>

      <DialogFooter>
        <Button variant="outline" @click="$emit('update:open', false)">Cancel</Button>
        <Button
          type="submit"
          form="status-monitor-form"
          :disabled="!canSave || saving"
          data-testid="status-monitor-save"
        >
          <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          {{ monitor ? 'Save' : 'Add monitor' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import {
  HEARTBEAT_INTERVAL_OPTIONS,
  INTERVAL_OPTIONS,
  MONITOR_TYPE_OPTIONS,
  defaultMonitorConfig,
  monitorTypeOption,
} from '~/lib/status-monitors'

/** Mirrors `expectedStatusCodes` `.max(20)` in server/services/status/config.ts. */
const MAX_EXPECTED_CODES = 20

const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'

const NAME_HINTS = {
  http: 'e.g. Marketing site',
  provider_status: 'e.g. Postmark',
  smtp: 'e.g. Mail relay',
  imap: 'e.g. Support mailbox',
  mail_delivery: 'e.g. Inbox replies',
  heartbeat: 'e.g. Nightly backup',
  ssl: 'e.g. app.example.com certificate',
  domain: 'e.g. example.com renewal',
}

export default {
  name: 'StatusMonitorDialog',
  props: {
    open: { type: Boolean, default: false },
    projectId: { type: String, required: true },
    /** The monitor to edit, or null to create one. */
    monitor: { type: Object, default: null },
  },
  emits: ['update:open', 'saved'],
  data() {
    return {
      form: { type: 'http', name: '', intervalSeconds: 60, failureThreshold: 3, emailAlerts: true },
      config: defaultMonitorConfig('http'),
      expectedCodesText: '',
      saving: false,
      error: null,
      typeOptions: MONITOR_TYPE_OPTIONS,
      selectClass: SELECT_CLASS,
    }
  },
  computed: {
    typeOption() {
      return monitorTypeOption(this.form.type)
    },
    intervalOptions() {
      return this.form.type === 'heartbeat' ? HEARTBEAT_INTERVAL_OPTIONS : INTERVAL_OPTIONS
    },
    namePlaceholder() {
      return NAME_HINTS[this.form.type] || ''
    },
    // Typing is not clamped (clearing the field must not refill it); the value is clamped on blur and
    // Save stays disabled while it is empty or out of range.
    timeoutSeconds: {
      get() {
        return this.config.timeoutMs == null ? '' : this.config.timeoutMs / 1000
      },
      set(value) {
        this.config.timeoutMs =
          value === '' || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 1000)
      },
    },
    graceMinutes: {
      get() {
        return this.config.graceSeconds == null ? '' : this.config.graceSeconds / 60
      },
      set(value) {
        this.config.graceSeconds =
          value === '' || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 60)
      },
    },
    canSave() {
      if (!this.form.name.trim()) return false
      const c = this.config
      const inRange = (value, min, max) =>
        value !== '' && value != null && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max
      switch (this.form.type) {
        case 'http':
          return Boolean(String(c.url || '').trim()) && inRange(c.timeoutMs, 1000, 30000)
        case 'provider_status':
          return Boolean(String(c.url || '').trim())
        case 'smtp':
        case 'imap':
          return Boolean(String(c.host || '').trim()) && inRange(c.port, 1, 65535) && inRange(c.timeoutMs, 1000, 30000)
        case 'ssl':
          return Boolean(String(c.host || '').trim()) && inRange(c.port, 1, 65535) && inRange(c.warnDays, 1, 90)
        case 'domain':
          return Boolean(String(c.domain || '').trim()) && inRange(c.warnDays, 1, 365)
        case 'heartbeat':
          return inRange(c.graceSeconds, 0, 86400)
        case 'mail_delivery':
          return (
            inRange(c.windowMinutes, 15, 1440) &&
            inRange(c.minFailures, 1, 100) &&
            inRange(c.failureRatePercent, 1, 100)
          )
        default:
          return true
      }
    },
  },
  watch: {
    open(value) {
      if (value) this.reset()
    },
  },
  methods: {
    reset() {
      this.error = null
      this.saving = false
      if (this.monitor) {
        this.form = {
          type: this.monitor.type,
          name: this.monitor.name,
          intervalSeconds: this.monitor.intervalSeconds,
          failureThreshold: this.monitor.failureThreshold,
          emailAlerts: this.monitor.emailAlerts,
        }
        this.config = { ...defaultMonitorConfig(this.monitor.type), ...(this.monitor.config || {}) }
      } else {
        this.form = { type: 'http', name: '', intervalSeconds: 60, failureThreshold: 3, emailAlerts: true }
        this.config = defaultMonitorConfig('http')
      }
      this.expectedCodesText = (this.config.expectedStatusCodes || []).join(', ')
    },
    selectType(type) {
      if (this.form.type === type) return
      const option = monitorTypeOption(type)
      this.form.type = type
      this.form.intervalSeconds = option?.defaultInterval ?? 300
      this.form.failureThreshold = option?.defaultThreshold ?? 3
      this.config = defaultMonitorConfig(type)
      this.expectedCodesText = ''
    },
    clampTimeout() {
      const seconds = Number(this.timeoutSeconds)
      this.timeoutSeconds = this.timeoutSeconds === '' ? 10 : Math.min(30, Math.max(1, Math.round(seconds) || 10))
    },
    clampGrace() {
      const minutes = Number(this.graceMinutes)
      this.graceMinutes = this.graceMinutes === '' ? 5 : Math.min(1440, Math.max(0, Math.round(minutes) || 0))
    },
    suggestPort() {
      const ports = { smtp: { starttls: 587, tls: 465, none: 25 }, imap: { tls: 993, none: 143 } }
      const port = ports[this.form.type]?.[this.config.security]
      if (port) this.config.port = port
    },
    /** Codes from the text field, or null when one entry is not a status code (never silently dropped). */
    parseExpectedCodes() {
      const parts = this.expectedCodesText.split(/[\s,]+/).filter(Boolean)
      const codes = []
      for (const part of parts) {
        const code = /^\d{3}$/.test(part) ? Number(part) : NaN
        if (!(code >= 100 && code <= 599)) return null
        codes.push(code)
      }
      return [...new Set(codes)]
    },
    buildConfig() {
      const config = { ...this.config }
      if (this.form.type === 'http') {
        config.expectedStatusCodes = this.parseExpectedCodes() || []
        if (config.method === 'HEAD') config.keyword = ''
      }
      return config
    },
    async save() {
      if (!this.canSave || this.saving) return
      if (this.form.type === 'http' && this.parseExpectedCodes() === null) {
        this.error = 'Expected status codes must be three-digit codes between 100 and 599, separated by commas'
        return
      }
      if (this.form.type === 'http' && this.parseExpectedCodes().length > MAX_EXPECTED_CODES) {
        this.error = `Enter at most ${MAX_EXPECTED_CODES} expected status codes`
        return
      }
      this.saving = true
      this.error = null
      const body = {
        name: this.form.name.trim(),
        config: this.buildConfig(),
        intervalSeconds: this.form.intervalSeconds,
        emailAlerts: this.form.emailAlerts,
      }
      if (!this.typeOption?.fixedThreshold) body.failureThreshold = this.form.failureThreshold
      const base = `/api/status/projects/${encodeURIComponent(this.projectId)}/monitors`
      try {
        const response = this.monitor
          ? await $fetch(`${base}/${this.monitor.id}`, { method: 'PATCH', body })
          : await $fetch(base, { method: 'POST', body: { ...body, type: this.form.type } })
        this.$emit('saved', response?.data)
        this.$emit('update:open', false)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not save the monitor')
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
