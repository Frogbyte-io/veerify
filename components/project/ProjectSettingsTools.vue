<template>
  <SettingsSection
    title="Tools"
    description="Switch tools on or off for this project. Switched-off tools are hidden from the sidebar and the public site. Your data is kept."
  >
    <SettingsRow
      v-for="feature in features"
      :key="feature.key"
      :icon="feature.icon"
      :label="feature.label"
      :description="rowDescription(feature)"
      :muted="!localFeatures[feature.key]"
    >
      <div class="flex items-center gap-2">
        <!-- A link, not a form control: it stays usable for members while the fieldset is disabled -->
        <Button
          v-if="feature.settingsUrl && localFeatures[feature.key] && savingFeature !== feature.key"
          as-child
          variant="ghost"
          size="sm"
          class="text-muted-foreground"
        >
          <NuxtLink :to="feature.settingsUrl" :data-testid="`project-tools-settings-${feature.key}`">
            <Icon name="lucide:settings" class="h-4 w-4 sm:mr-1.5" />
            <span class="sr-only sm:not-sr-only">Settings</span>
            <span class="sr-only"> for {{ feature.label }}</span>
          </NuxtLink>
        </Button>
        <Switch
          :model-value="localFeatures[feature.key]"
          :disabled="savingFeature === feature.key"
          :aria-label="feature.label"
          @update:model-value="toggleFeature(feature.key, $event)"
        />
      </div>
    </SettingsRow>

    <!-- The first tool with public pages: decide who can see them -->
    <Dialog :open="Boolean(pendingEnableFeature)" @update:open="(open) => !open && cancelEnable()">
      <DialogContent class="sm:max-w-lg" data-testid="project-tools-visibility-dialog">
        <DialogHeader>
          <DialogTitle>Switch on {{ pendingEnableModule?.label }}</DialogTitle>
          <DialogDescription>
            {{ pendingEnableModule?.label }} has public pages. Decide who can see them; you can change this later in
            General → Visibility.
          </DialogDescription>
        </DialogHeader>
        <ProjectVisibilityChoice v-model="pendingIsPublic" :tools="[pendingEnableFeature]" />
        <DialogFooter class="flex-row justify-end gap-2 sm:gap-2">
          <Button variant="outline" @click="cancelEnable">Cancel</Button>
          <Button data-testid="project-tools-visibility-confirm" @click="confirmEnable">
            Switch on {{ pendingEnableModule?.label }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Disable Feature Confirmation Dialog -->
    <Dialog :open="showDisableDialog" @update:open="cancelDisable">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Disable {{ disableFeatureLabel }}?</DialogTitle>
          <DialogDescription>
            Your data will not be deleted, but {{ disableFeatureLabel }} will be hidden from the sidebar and the public
            site. There will be no way to view the {{ disableFeatureDataLabel }} until this tool is switched back on.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter class="flex-row justify-end gap-2 sm:gap-2">
          <Button variant="outline" @click="cancelDisable">Cancel</Button>
          <Button variant="destructive" @click="confirmDisable">Disable</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { MODULES, hasPublicSiteTool, resolveProjectModules } from '~/lib/modules'

export default {
  name: 'ProjectSettingsTools',

  props: {
    project: {
      type: Object,
      required: true,
    },
  },

  emits: ['updated'],

  data() {
    return {
      features: MODULES,
      savingFeature: null,
      showDisableDialog: false,
      pendingDisableFeature: null,
      pendingEnableFeature: null,
      pendingIsPublic: true,
      localFeatures: resolveProjectModules(this.project?.settings),
    }
  },

  computed: {
    pendingDisableModule() {
      return MODULES.find((module) => module.key === this.pendingDisableFeature) || null
    },
    pendingEnableModule() {
      return MODULES.find((module) => module.key === this.pendingEnableFeature) || null
    },
    disableFeatureLabel() {
      return this.pendingDisableModule?.label || ''
    },
    disableFeatureDataLabel() {
      return this.pendingDisableModule?.dataLabel || ''
    },
  },

  watch: {
    project(newProject) {
      this.localFeatures = resolveProjectModules(newProject?.settings)
    },
  },

  methods: {
    // A tool that is on but builds on one that is off (Roadmap shows feedback items) says so.
    rowDescription(feature) {
      const off = (feature.requires || []).filter((key) => !this.localFeatures[key])
      if (!this.localFeatures[feature.key] || off.length === 0) return feature.description
      const names = off.map((key) => MODULES.find((m) => m.key === key)?.label || key).join(' and ')
      return `${feature.description}. It needs ${names}: switch it on to add and update items.`
    },

    toggleFeature(feature, value) {
      if (!value) {
        this.pendingDisableFeature = feature
        this.showDisableDialog = true
        return
      }
      const module = MODULES.find((m) => m.key === feature)
      if (module?.publicSite && !hasPublicSiteTool(this.localFeatures)) {
        this.pendingIsPublic = this.project.isPublic ?? true
        this.pendingEnableFeature = feature
        return
      }
      this.saveFeature(feature, value)
    },

    confirmEnable() {
      const feature = this.pendingEnableFeature
      this.pendingEnableFeature = null
      this.saveFeature(feature, true, { isPublic: this.pendingIsPublic })
    },

    cancelEnable() {
      this.pendingEnableFeature = null
    },

    confirmDisable() {
      const feature = this.pendingDisableFeature
      this.showDisableDialog = false
      this.pendingDisableFeature = null
      this.saveFeature(feature, false)
    },

    cancelDisable() {
      this.showDisableDialog = false
      this.pendingDisableFeature = null
    },

    async saveFeature(feature, value, extra = {}) {
      this.localFeatures[feature] = value
      this.savingFeature = feature

      try {
        const response = await $fetch(`/api/projects/${this.project.slug}`, {
          method: 'PUT',
          body: {
            settings: {
              ...this.project.settings,
              ...this.localFeatures,
            },
            ...extra,
          },
        })

        this.$emit('updated', response?.data || response)
        if (import.meta.client) window.dispatchEvent(new CustomEvent('veerify:project-modules-changed'))
      } catch (err) {
        // Revert optimistic update
        this.localFeatures[feature] = !value
        toast.error(err?.data?.error?.message || 'Failed to save tool settings')
      } finally {
        this.savingFeature = null
      }
    },
  },
}
</script>
