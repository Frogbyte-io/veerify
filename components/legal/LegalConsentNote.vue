<template>
  <div v-if="visible" class="text-center text-xs text-balance text-muted-foreground" data-testid="legal-consent">
    By clicking continue, you agree to our
    <NuxtLink to="/terms" class="underline underline-offset-4 hover:text-primary">Terms of Service</NuxtLink>
    and
    <NuxtLink to="/privacy" class="underline underline-offset-4 hover:text-primary">Privacy Policy</NuxtLink>.
  </div>
</template>

<script>
import { hasLegalPages } from '~/lib/legal'

export default {
  name: 'LegalConsentNote',
  computed: {
    visible() {
      return hasLegalPages(useRuntimeConfig().public.dashboardDomain)
    },
  },
}
</script>
