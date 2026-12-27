<template>
  <div class="mx-auto w-full max-w-5xl px-4 py-12" data-testid="public-first-tool">
    <PublicStateMessage
      v-if="!target"
      icon="lucide:eye-off"
      title="Nothing here yet"
      message="This project has not published anything yet."
    />
    <div v-else class="space-y-3">
      <Skeleton class="h-6 w-48" />
      <Skeleton class="h-24 w-full" />
    </div>
  </div>
</template>

<script>
import { firstPublicTab } from '~/lib/public-shell'

/**
 * The public site's root while Feedback is off: replaces the address with the first tool that is on
 * (Roadmap, Changelog, Status, Testimonials), or says the project has nothing public.
 */
export default {
  name: 'PublicFirstTool',
  props: {
    projectData: { type: Object, required: true },
    paths: { type: Object, required: true },
  },
  computed: {
    target() {
      const tab = firstPublicTab(this.projectData.modules, this.projectData)
      return tab && tab !== 'feedback' ? this.paths[tab] : null
    },
  },
  mounted() {
    // The status page may live on its own domain
    if (this.target) navigateTo(this.target, { replace: true, external: /^https?:/.test(this.target) })
  },
}
</script>
