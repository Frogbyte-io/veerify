<template>
  <div class="min-h-screen bg-background">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <Toaster />
  </div>
</template>

<script>
import { Toaster } from '~/components/ui/sonner'
import 'vue-sonner/style.css'

export default {
  name: 'App',
  components: {
    Toaster,
  },
  created() {
    // Every tab reads "<page> · Veerify", and plain "Veerify" on pages without a title.
    // The public project site sets its own full title and turns this off.
    useHead({ titleTemplate: (title) => (title && title !== 'Veerify' ? `${title} · Veerify` : 'Veerify') })
  },
}
</script>
