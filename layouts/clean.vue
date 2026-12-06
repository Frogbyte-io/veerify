<template>
  <TooltipProvider>
    <!-- Flat: plain background, no glow or texture -->
    <div class="relative min-h-screen bg-background">
      <slot />
    </div>
  </TooltipProvider>
</template>

<script>
export default {
  name: 'CleanLayout',
}
</script>
