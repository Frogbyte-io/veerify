<template>
  <PageContainer data-testid="marketing-recommendations-page">
    <PageHeader title="Recommendations" description="What to do next to get found more, most useful first" />

    <MarketingProjectLoader @change="onProjectChange" @error="onPickerError" />

    <template v-if="!pickerError">
      <div v-if="!pickerReady || isLoading" class="space-y-6">
        <Skeleton class="h-56 w-full" />
        <Skeleton class="h-40 w-full" />
      </div>

      <MarketingNotice v-else-if="!project" title="No project yet">
        Marketing works on a project. Create one to get started.
        <template #actions>
          <Button as-child variant="outline">
            <NuxtLink to="/workspace">Go to workspace settings</NuxtLink>
          </Button>
        </template>
      </MarketingNotice>

      <MarketingDisabled v-else-if="disabledMessage !== null" :project="project" :message="disabledMessage" />

      <MarketingLoadError v-else-if="error" title="Failed to load your site" :message="error" @retry="load()" />

      <MarketingNotice v-else-if="!hasSite" title="Add your site first" data-testid="recommendations-no-site">
        Recommendations come from checks of your site and how AI assistants talk about it.
        <template #actions>
          <Button as-child variant="outline">
            <NuxtLink to="/marketing/settings">Add your site</NuxtLink>
          </Button>
        </template>
      </MarketingNotice>

      <MarketingRecommendations v-else :key="project.id" :project-id="project.id" />
    </template>
  </PageContainer>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

export default {
  name: 'MarketingRecommendationsPage',

  created() {
    useHead({ title: 'Marketing recommendations' })
  },

  data() {
    return {
      pickerReady: false,
      pickerError: false,
      project: null,
      hasSite: false,
      isLoading: false,
      error: null,
      disabledMessage: null,
    }
  },

  methods: {
    onPickerError() {
      this.project = null
      this.pickerError = true
      this.pickerReady = true
    },

    async onProjectChange(project) {
      this.pickerReady = true
      this.pickerError = false
      this.project = project
      if (project) await this.load()
    },

    async load() {
      const projectId = this.project.id
      this.isLoading = true
      this.error = null
      this.disabledMessage = null
      try {
        const response = await $fetch(`/api/marketing/projects/${projectId}/site`)
        if (this.project?.id === projectId) this.hasSite = Boolean(response?.data?.site)
      } catch (err) {
        if (this.project?.id !== projectId) return
        if (apiErrorStatus(err) === 403) this.disabledMessage = apiErrorMessage(err, '')
        else this.error = apiErrorMessage(err, 'Failed to load your site')
      } finally {
        if (this.project?.id === projectId) this.isLoading = false
      }
    },
  },
}
</script>
