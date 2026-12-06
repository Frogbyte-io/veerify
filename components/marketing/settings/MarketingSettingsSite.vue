<template>
  <SettingsSection
    id="site"
    class="scroll-mt-20"
    data-testid="marketing-settings-site"
    title="Site"
    description="The website Marketing audits and monitors. You must prove you own it before anything runs."
  >
    <template v-if="site" #actions>
      <Badge v-if="site.verified" variant="success" class="shrink-0" data-testid="marketing-site-verified">
        <Icon name="lucide:check" />
        Verified{{ methodLabel ? ` (${methodLabel})` : '' }}
      </Badge>
      <Badge v-else variant="warning" class="shrink-0" data-testid="marketing-site-unverified">
        <Icon name="lucide:clock" />
        Not verified
      </Badge>
    </template>

    <p v-if="!canManage" class="bg-muted/40 px-4 py-2.5 text-[13px] text-muted-foreground">
      Only project admins can change the site or verify it.
    </p>

    <div class="min-w-0 space-y-5 p-4">
      <form class="space-y-2" @submit.prevent="saveOrigin" @keydown.esc="origin = site?.origin || ''">
        <Label for="marketing-site-origin">Site address</Label>
        <div class="flex flex-col gap-2 sm:flex-row">
          <Input
            id="marketing-site-origin"
            v-model="origin"
            placeholder="example.com"
            autocomplete="off"
            :disabled="!canManage || saving"
            data-testid="marketing-site-origin"
          />
          <Button
            type="submit"
            class="shrink-0"
            :disabled="!canManage || saving || !originChanged"
            :title="addDisabledReason"
          >
            <Icon v-if="saving" name="lucide:loader-circle" class="w-4 h-4 mr-2 animate-spin" />
            {{ site ? 'Change' : 'Add site' }}
          </Button>
        </div>
        <p v-if="addDisabledReason" class="text-xs text-muted-foreground" data-testid="marketing-site-disabled-reason">
          {{ addDisabledReason }}
        </p>
        <p v-if="site && originChanged" class="text-xs text-muted-foreground">
          Changing the address resets verification and creates a new token.
        </p>
        <p v-if="saveError" class="text-sm text-destructive" role="alert">{{ saveError }}</p>
      </form>

      <div
        v-if="site && verification && !site.verified"
        class="-mx-4 space-y-4 border-t px-4 pt-4"
        data-testid="marketing-site-verification"
      >
        <div>
          <p class="text-sm font-medium">Verify ownership</p>
          <p class="text-xs text-muted-foreground mt-0.5">Pick one method, set it up, then press Verify.</p>
        </div>

        <div class="flex flex-wrap gap-2">
          <Button
            v-for="option in methods"
            :key="option.id"
            size="sm"
            :variant="method === option.id ? 'default' : 'outline'"
            @click="method = option.id"
          >
            <Icon :name="option.icon" class="w-4 h-4 mr-2" />
            {{ option.label }}
          </Button>
        </div>

        <div v-if="method === 'dns'" class="space-y-3">
          <p class="text-sm text-muted-foreground">Add this TXT record at your DNS provider.</p>
          <div class="grid gap-3 sm:grid-cols-[6rem_1fr]">
            <div>
              <Label class="text-xs text-muted-foreground">Type</Label>
              <p class="font-mono text-sm mt-1">{{ verification.dnsRecord.type }}</p>
            </div>
            <div>
              <Label class="text-xs text-muted-foreground">Host</Label>
              <MarketingCopyField :value="verification.dnsRecord.host" />
            </div>
          </div>
          <div>
            <Label class="text-xs text-muted-foreground">Value</Label>
            <MarketingCopyField :value="verification.dnsRecord.value" />
          </div>
          <p class="text-xs text-muted-foreground">DNS changes can take a while to show up.</p>
        </div>

        <div v-else-if="method === 'meta'" class="space-y-3">
          <p class="text-sm text-muted-foreground">
            Add this tag inside the <code class="font-mono">&lt;head&gt;</code> of your home page.
          </p>
          <MarketingCopyField :value="verification.metaTag" />
        </div>

        <div v-else class="space-y-3">
          <p class="text-sm text-muted-foreground">Serve a plain text file at this path containing only the token.</p>
          <div>
            <Label class="text-xs text-muted-foreground">Path</Label>
            <MarketingCopyField :value="`${site.origin}${verification.filePath}`" />
          </div>
          <div>
            <Label class="text-xs text-muted-foreground">File content</Label>
            <MarketingCopyField :value="verification.fileContent" />
          </div>
        </div>

        <p
          v-if="site.lastVerificationError"
          class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-testid="marketing-site-verify-error"
        >
          {{ site.lastVerificationError }}
        </p>

        <Button :disabled="!canManage || verifying" data-testid="marketing-site-verify" @click="verify">
          <Icon v-if="verifying" name="lucide:loader-circle" class="w-4 h-4 mr-2 animate-spin" />
          <Icon v-else name="lucide:shield-check" class="w-4 h-4 mr-2" />
          Verify
        </Button>
        <p v-if="verifyError" class="text-sm text-destructive" role="alert">{{ verifyError }}</p>
      </div>
    </div>
  </SettingsSection>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { toast } from 'vue-sonner'

const METHOD_LABELS = { dns: 'DNS record', meta: 'meta tag', file: 'file', domain: 'custom domain' }

export default {
  name: 'MarketingSettingsSite',

  props: {
    project: { type: Object, required: true },
    site: { type: Object, default: null },
    verification: { type: Object, default: null },
    canManage: { type: Boolean, default: false },
  },

  emits: ['changed'],

  data() {
    return {
      origin: this.site?.origin || '',
      method: 'dns',
      saving: false,
      verifying: false,
      saveError: null,
      verifyError: null,
      methods: [
        { id: 'dns', label: 'DNS record', icon: 'lucide:globe' },
        { id: 'meta', label: 'Meta tag', icon: 'lucide:code' },
        { id: 'file', label: 'File', icon: 'lucide:file-text' },
      ],
    }
  },

  computed: {
    addDisabledReason() {
      if (!this.canManage) return 'Only project admins can change the site.'
      if (!this.origin.trim()) return this.site ? '' : 'Enter your site address to add it.'
      return ''
    },

    methodLabel() {
      return METHOD_LABELS[this.site?.verificationMethod] || ''
    },

    originChanged() {
      const typed = this.origin.trim()
      if (!typed) return false
      if (!this.site) return true
      // The server normalizes (scheme, case); compare loosely to enable the button
      return typed.replace(/^https?:\/\//i, '').toLowerCase() !== this.site.origin.replace(/^https:\/\//, '')
    },
  },

  watch: {
    'site.origin'(value) {
      this.origin = value || ''
    },
  },

  methods: {
    async saveOrigin() {
      if (!this.canManage || !this.originChanged) return
      this.saving = true
      this.saveError = null
      try {
        await $fetch(`/api/marketing/projects/${this.project.id}/site`, {
          method: 'PUT',
          body: { origin: this.origin },
        })
        this.$emit('changed')
        toast.success('Site saved')
      } catch (err) {
        this.saveError = apiErrorMessage(err, 'Failed to save the site')
      } finally {
        this.saving = false
      }
    },

    async verify() {
      this.verifying = true
      this.verifyError = null
      try {
        const response = await $fetch(`/api/marketing/projects/${this.project.id}/site/verify`, {
          method: 'POST',
          body: { method: this.method },
        })
        if (response?.data?.site?.verified) toast.success('Site verified')
        this.$emit('changed')
      } catch (err) {
        this.verifyError = apiErrorMessage(err, 'Verification failed')
      } finally {
        this.verifying = false
      }
    },
  },
}
</script>
