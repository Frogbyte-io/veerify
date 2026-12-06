<template>
  <div class="min-h-screen flex items-center justify-center px-4 py-12">
    <div class="w-full" :class="wide ? 'max-w-lg' : 'max-w-sm'">
      <div class="flex flex-col gap-5">
        <!-- Brand -->
        <div class="flex flex-col items-center gap-2">
          <div class="flex items-center gap-2.5">
            <div class="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <Icon name="lucide:check-check" class="h-4 w-4 text-primary-foreground" />
            </div>
            <span class="text-xl font-display font-semibold tracking-tight">Veerify</span>
          </div>
        </div>

        <Card>
          <CardHeader class="text-center">
            <CardTitle class="text-lg font-semibold">{{ title }}</CardTitle>
            <CardDescription v-if="description">{{ description }}</CardDescription>
          </CardHeader>
          <CardContent>
            <slot />
          </CardContent>
        </Card>

        <slot name="footer" />
      </div>
    </div>
  </div>
</template>

<script>
/**
 * Shared frame for the centred, clean-layout cards: brand header, title and
 * description, a body slot and an optional footer slot below the card.
 * `wide` widens the card for pages with more content.
 */
export default {
  name: 'AuthCard',
  props: {
    title: { type: String, required: true },
    description: { type: String, default: '' },
    wide: { type: Boolean, default: false },
  },
}
</script>
