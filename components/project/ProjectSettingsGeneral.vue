<template>
  <div class="space-y-6">
    <SettingsSection title="General Settings" description="Configure your project's basic information." padded>
      <FieldGroup>
        <Field>
          <FieldLabel for="project-name">Project Name</FieldLabel>
          <Input id="project-name" v-model="form.name" placeholder="My Project" />
        </Field>

        <Field>
          <FieldLabel for="project-slug">URL Slug</FieldLabel>
          <Input id="project-slug" v-model="form.slug" placeholder="my-project" />
          <FieldDescription>Used in your public site URL.</FieldDescription>
        </Field>

        <Field>
          <FieldLabel for="project-description">Description</FieldLabel>
          <Textarea
            id="project-description"
            v-model="form.description"
            placeholder="A brief description of your project"
            rows="3"
          />
        </Field>
      </FieldGroup>
    </SettingsSection>

    <SettingsSection
      title="Visibility"
      :description="
        hasPublicTools
          ? `Who can see ${publicToolNames} on the public site. Each product also has its own public or private setting.`
          : 'This project has no public pages yet.'
      "
    >
      <SettingsRow
        v-if="!hasPublicTools"
        icon="lucide:eye-off"
        label="No public site"
        description="Feedback, Roadmap, Changelog and Status have public pages. Switch one on in Tools to decide who can see them."
        muted
        data-testid="project-visibility-no-public-tools"
      >
        <Button as-child variant="outline" size="sm">
          <NuxtLink to="/project/settings?tab=tools">Open Tools</NuxtLink>
        </Button>
      </SettingsRow>
      <SettingsRow
        v-else
        icon="lucide:eye"
        label="Public site"
        description="When enabled, anyone can visit the project's public pages (public products only) without logging in."
      >
        <Switch v-model="form.isPublic" aria-label="Public site" />
      </SettingsRow>

      <div
        v-if="hasPublicTools && form.isPublic && publicUrl"
        class="flex items-center justify-between gap-2 bg-muted/40 px-4 py-3"
      >
        <p class="min-w-0 text-sm">
          <span class="font-medium">Public URL:</span>
          <span class="ml-1 break-all text-muted-foreground">{{ publicUrl }}</span>
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="project-visibility-copy-url"
          @click="copyPublicUrl"
        >
          <Icon name="lucide:copy" class="h-4 w-4" />
          Copy URL
        </Button>
      </div>
    </SettingsSection>

    <div class="flex justify-end">
      <Button :disabled="isSaving || !hasChanges" @click="save">
        <Icon v-if="isSaving" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
        Save Changes
      </Button>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { buildPublicBoardUrl } from '~/lib/public-board-url'
import { MODULES, canHavePublicSite, resolveProjectModules } from '~/lib/modules'

export default {
  name: 'ProjectSettingsGeneral',
  props: {
    project: {
      type: Object,
      required: true,
    },
    organization: {
      type: Object,
      default: null,
    },
    products: {
      type: Array,
      default: () => [],
    },
  },
  emits: ['updated'],
  data() {
    return {
      form: {
        name: this.project.name || '',
        slug: this.project.slug || '',
        description: this.project.description || '',
        isPublic: this.project.isPublic ?? true,
      },
      isSaving: false,
    }
  },
  computed: {
    modules() {
      return resolveProjectModules(this.project.settings)
    },
    hasPublicTools() {
      return canHavePublicSite(this.modules)
    },
    publicToolNames() {
      const names = MODULES.filter((m) => m.publicSite && this.modules[m.key]).map((m) => m.label.toLowerCase())
      if (this.modules.statusEnabled) names.push('the status page')
      return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || ''
    },
    hasChanges() {
      return (
        this.form.name !== (this.project.name || '') ||
        this.form.slug !== (this.project.slug || '') ||
        this.form.description !== (this.project.description || '') ||
        this.form.isPublic !== this.project.isPublic
      )
    },
    publicUrl() {
      if (!import.meta.client || !this.organization?.slug) return ''
      const hasActiveDomain = this.project.customDomain && this.project.settings?.domainStatus === 'active'
      return buildPublicBoardUrl({
        orgSlug: this.organization.slug,
        projectSlug: this.form.slug || this.project.slug || '...',
        customDomain: hasActiveDomain ? this.project.customDomain : undefined,
        appDomain: useRuntimeConfig().public.appDomain || 'localhost',
        protocol: window.location.protocol,
        port: window.location.port,
      })
    },
  },
  watch: {
    project: {
      handler(newProject) {
        this.form.name = newProject.name || ''
        this.form.slug = newProject.slug || ''
        this.form.description = newProject.description || ''
        this.form.isPublic = newProject.isPublic ?? true
      },
      deep: true,
    },
  },
  methods: {
    async copyPublicUrl() {
      if (!import.meta.client || !this.publicUrl) return

      try {
        await navigator.clipboard.writeText(this.publicUrl)
        toast.success('Public URL copied')
      } catch (err) {
        console.error('Failed to copy public URL:', err)
        toast.error('Could not copy URL. Please copy it manually.')
      }
    },
    async save() {
      if (!this.hasChanges) return
      this.isSaving = true

      try {
        const response = await $fetch(`/api/projects/${this.project.slug}`, {
          method: 'PUT',
          body: {
            name: this.form.name,
            slug: this.form.slug !== this.project.slug ? this.form.slug : undefined,
            description: this.form.description || null,
            isPublic: this.form.isPublic,
          },
        })

        this.$emit('updated', response.data)
        toast.success('Project settings saved')
      } catch (err) {
        console.error('Error saving project:', err)
        toast.error(err?.data?.error?.message || 'Failed to save project settings')
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
