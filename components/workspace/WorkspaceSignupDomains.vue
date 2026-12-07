<template>
  <SettingsSection
    data-testid="workspace-signup-domains"
    title="Join by email domain"
    description="People who sign up with a verified address on these domains can join this workspace as members."
  >
    <div v-if="isLoading" class="divide-y">
      <div v-for="i in 2" :key="i" class="flex items-center gap-3 px-4 py-3">
        <Skeleton class="h-4 w-40" />
        <Skeleton class="ml-auto h-7 w-7" />
      </div>
    </div>

    <div v-else-if="loadError" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p class="text-sm text-destructive">{{ loadError }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <template v-else>
      <SettingsRow
        v-for="d in domains"
        :key="d.id"
        data-testid="workspace-signup-domain-row"
        :label="d.domain"
        :description="rowDescription(d)"
      >
        <Button
          variant="ghost"
          size="icon"
          class="text-destructive hover:bg-destructive/10 hover:text-destructive"
          :aria-label="`Remove ${d.domain}`"
          :disabled="removingIds.includes(d.id)"
          @click="removeDomain(d)"
        >
          <Icon v-if="removingIds.includes(d.id)" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:trash-2" class="h-4 w-4" />
        </Button>
      </SettingsRow>

      <div class="px-4 py-3">
        <form class="flex items-center gap-2" @submit.prevent="addDomain">
          <Input
            v-model="newDomain"
            data-testid="workspace-signup-domain-input"
            aria-label="Email domain"
            :placeholder="placeholder"
            autocomplete="off"
            :disabled="isAdding"
          />
          <Button type="submit" size="sm" :disabled="isAdding || !newDomain.trim()">
            <Icon v-if="isAdding" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Add
          </Button>
        </form>
        <p v-if="addError" data-testid="workspace-signup-domain-error" class="mt-2 text-[13px] text-destructive">
          {{ addError }}
        </p>
      </div>

      <SettingsRow label="Notify admins when someone joins">
        <Switch
          data-testid="workspace-signup-domain-notify"
          aria-label="Notify admins when someone joins"
          :model-value="notifyAdmins"
          :disabled="isSavingNotify"
          @update:model-value="setNotifyAdmins"
        />
      </SettingsRow>
    </template>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'

export default {
  name: 'WorkspaceSignupDomains',

  props: {
    organizationSlug: { type: String, required: true },
    currentUserEmail: { type: String, default: '' },
  },

  data() {
    return {
      domains: [],
      notifyAdmins: true,
      isLoading: true,
      loadError: '',
      newDomain: '',
      isAdding: false,
      addError: '',
      // Ids being removed, so concurrent removals keep their own pending state
      removingIds: [],
      isSavingNotify: false,
    }
  },

  computed: {
    base() {
      return `/api/orgs/${encodeURIComponent(this.organizationSlug)}/signup-domains`
    },

    placeholder() {
      const at = this.currentUserEmail.lastIndexOf('@')
      return at >= 0 && at < this.currentUserEmail.length - 1 ? this.currentUserEmail.slice(at + 1) : 'example.com'
    },
  },

  async mounted() {
    await this.load()
  },

  methods: {
    async load() {
      this.isLoading = true
      this.loadError = ''
      try {
        const response = await $fetch(this.base)
        this.domains = response?.data?.domains || []
        this.notifyAdmins = response?.data?.notifyAdmins !== false
      } catch (error) {
        this.loadError = this.errorMessage(error, 'Failed to load signup domains')
      } finally {
        this.isLoading = false
      }
    },

    rowDescription(d) {
      const by = d.createdBy?.name ? ` by ${d.createdBy.name}` : ''
      return `Added ${new Date(d.createdAt).toLocaleDateString()}${by}`
    },

    async addDomain() {
      const domain = this.newDomain.trim()
      if (!domain || this.isAdding) return
      this.isAdding = true
      this.addError = ''
      try {
        const response = await $fetch(this.base, { method: 'POST', body: { domain } })
        const created = response?.data
        if (created?.id && !this.domains.some((x) => x.id === created.id)) {
          this.domains = [...this.domains, created]
        }
        this.newDomain = ''
        toast.success('Domain added')
      } catch (error) {
        this.addError = this.errorMessage(error, 'Failed to add domain')
      } finally {
        this.isAdding = false
      }
    },

    async removeDomain(d) {
      if (this.removingIds.includes(d.id)) return
      this.removingIds = [...this.removingIds, d.id]
      try {
        await $fetch(`${this.base}/${encodeURIComponent(d.id)}`, { method: 'DELETE' })
        this.domains = this.domains.filter((x) => x.id !== d.id)
        toast.success('Domain removed')
      } catch (error) {
        toast.error(this.errorMessage(error, 'Failed to remove domain'))
      } finally {
        this.removingIds = this.removingIds.filter((id) => id !== d.id)
      }
    },

    async setNotifyAdmins(value) {
      const previous = this.notifyAdmins
      this.notifyAdmins = value
      this.isSavingNotify = true
      try {
        await $fetch(`${this.base}/settings`, { method: 'PUT', body: { notifyAdmins: value } })
        toast.success('Settings saved')
      } catch (error) {
        this.notifyAdmins = previous
        toast.error(this.errorMessage(error, 'Failed to save settings'))
      } finally {
        this.isSavingNotify = false
      }
    },

    errorMessage(error, fallback) {
      return error?.data?.data?.error?.message || error?.data?.statusMessage || error?.statusMessage || fallback
    },
  },
}
</script>
