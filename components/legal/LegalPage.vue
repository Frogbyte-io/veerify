<template>
  <NuxtLayout name="clean">
    <div class="mx-auto w-full max-w-2xl px-4 py-10 sm:py-16">
      <NuxtLink to="/" class="inline-flex items-center gap-2.5">
        <span class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
          <Icon name="lucide:check-check" class="h-4 w-4 text-primary-foreground" />
        </span>
        <span class="font-display text-xl font-semibold tracking-tight">Veerify</span>
      </NuxtLink>

      <main
        class="mt-8 text-sm leading-6 [&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-primary [&_h2]:mt-8 [&_h2]:text-base [&_h2]:font-semibold [&_li]:mt-1.5 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5"
        data-testid="legal-page"
      >
        <h1 class="text-2xl font-semibold tracking-tight">{{ title }}</h1>
        <p class="text-muted-foreground">Last updated {{ updated }}</p>
        <slot />
      </main>

      <footer class="mt-10 flex flex-wrap gap-x-4 gap-y-2 border-t pt-4 text-xs text-muted-foreground">
        <NuxtLink to="/privacy" class="hover:underline">Privacy Policy</NuxtLink>
        <NuxtLink to="/terms" class="hover:underline">Terms of Service</NuxtLink>
        <NuxtLink to="/delete-account" class="hover:underline">Delete account</NuxtLink>
      </footer>
    </div>
  </NuxtLayout>
</template>

<script>
import { hasLegalPages, LEGAL_UPDATED } from '~/lib/legal'

/** Frame of Veerify's own legal pages; 404 on other installs and on customers' public sites (lib/legal.ts). */
export default {
  name: 'LegalPage',
  props: {
    title: { type: String, required: true },
  },
  data() {
    return { updated: LEGAL_UPDATED }
  },
  created() {
    const onPublicSite = Boolean(useState('publicOrgSlug').value || useState('publicProjectSlug').value)
    if (onPublicSite || !hasLegalPages(useRuntimeConfig().public.dashboardDomain)) {
      throw createError({ statusCode: 404, statusMessage: 'Not Found', fatal: true })
    }
    useHead({ title: `${this.title} · Veerify` })
  },
}
</script>
