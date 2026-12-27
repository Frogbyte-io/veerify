<template>
  <div>
    <PublicProjectSite
      v-if="publicOrgSlug && projectSlug && subPage !== 'not-found'"
      :org-slug="publicOrgSlug"
      :project-slug="projectSlug"
      :active-tab="subPage && subPage !== 'post' ? subPage : 'feedback'"
      :product-slug="productSlug"
      :entry-slug="entrySlug"
      :feedback-ref="feedbackRef"
    />
    <PublicOrgProjects v-else-if="publicOrgSlug && isRoot" :org-slug="publicOrgSlug" />
    <!-- App root on the dashboard host: a splash while the session decides /dashboard or /login -->
    <NuxtLayout v-else-if="isRoot" name="clean">
      <div class="min-h-screen flex items-center justify-center bg-background">
        <div class="text-center">
          <Icon name="lucide:zap" class="mx-auto mb-3 h-10 w-10 text-primary" />
          <h1 class="mb-1 text-xl font-semibold text-foreground">Veerify</h1>
          <p class="mb-6 text-sm text-muted-foreground">Feedback collection and management</p>
          <Skeleton class="h-4 w-32 mx-auto" />
        </div>
      </div>
    </NuxtLayout>
    <NuxtLayout v-else name="clean">
      <div class="min-h-screen flex items-center justify-center bg-background">
        <div class="text-center">
          <Icon name="lucide:file-question" class="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
          <h1 class="mb-1 text-2xl font-semibold text-foreground">404</h1>
          <p class="mb-5 text-sm text-muted-foreground">Page not found</p>
          <NuxtLink to="/" class="text-sm text-primary hover:underline">Go home</NuxtLink>
        </div>
      </div>
    </NuxtLayout>
  </div>
</template>

<script>
import { authClient } from '~/lib/auth-client'

// This page also serves `/` (there is no pages/index.vue), so on a custom domain the public
// site's root and its tabs are one mounted page and switching between them never remounts it.
// Project-wide sub-pages of the public site. Product slugs can never be one of
// these (reserved when a product is created).
//   org subdomain:  /<project>[/<product> | /p/<post> | /roadmap | /changelog[/<entry>] | /status | /testimonials]
//   custom domain:  /[<product> | /p/<post> | /roadmap | /changelog[/<entry>] | /status | /testimonials]
//   status domain:  / (the status page; `/status` works too)
// `/p/<post>` is one feedback item (lib/public-site-path.ts); it opens over the feedback tab.
import { FEEDBACK_POST_SEGMENT, PUBLIC_SUB_PAGES as SUB_PAGES } from '~/lib/public-site-path'

export default {
  name: 'CatchAllPage',
  computed: {
    publicOrgSlug() {
      return useState('publicOrgSlug').value
    },
    publicProjectSlug() {
      return useState('publicProjectSlug').value
    },
    onStatusDomain() {
      return useState('publicStatusDomain').value === true
    },
    slugParts() {
      const params = useRoute().params.slug
      return Array.isArray(params) ? params : params ? [params] : []
    },
    isRoot() {
      return this.slugParts.length === 0
    },
    projectSlug() {
      return this.publicProjectSlug || this.slugParts[0] || null
    },
    // Segments after the project (a custom domain has no project segment)
    restParts() {
      return this.publicProjectSlug ? this.slugParts : this.slugParts.slice(1)
    },
    subPage() {
      const first = this.restParts[0] || null
      if (this.onStatusDomain) {
        return !first || (first === 'status' && this.restParts.length === 1) ? 'status' : 'not-found'
      }
      if (SUB_PAGES.includes(first)) return first
      if (first === FEEDBACK_POST_SEGMENT && this.restParts.length === 2) return 'post'
      // Any other first segment is a product board; more segments are a 404
      if (first && this.restParts.length > 1) return 'not-found'
      return null
    },
    productSlug() {
      const first = this.restParts[0] || null
      return first && !SUB_PAGES.includes(first) && this.subPage !== 'post' ? first : null
    },
    // `p/<post>` segment of a feedback item's page, when present
    feedbackRef() {
      return this.subPage === 'post' ? this.restParts[1] : null
    },
    // `changelog/<entrySlug>` permalink segment, when present
    entrySlug() {
      return this.subPage === 'changelog' ? this.restParts[1] || null : null
    },
  },
  async mounted() {
    if (import.meta.client && this.isRoot && !this.publicOrgSlug) {
      try {
        const { data: session } = await authClient.useSession(useFetch)
        // Something else may have navigated meanwhile (a tapped notification in the native app).
        if (this.$router.currentRoute.value.path !== '/') return
        await navigateTo(session.value?.user ? '/dashboard' : '/login')
      } catch (error) {
        console.error('Auth check error:', error)
        await navigateTo('/login')
      }
    }
  },
}
</script>
