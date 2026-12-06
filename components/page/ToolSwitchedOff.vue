<template>
  <div class="space-y-3 rounded-lg border bg-card px-4 py-8 text-center" data-testid="tool-switched-off">
    <Icon :name="icon" class="mx-auto h-6 w-6 text-muted-foreground" />
    <p class="font-medium">{{ tool }} is switched off for this project</p>
    <template v-if="isAdmin">
      <p class="text-[13px] text-muted-foreground">Switch it on under Project settings, Tools.</p>
      <Button as-child variant="outline">
        <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
      </Button>
    </template>
    <p v-else class="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
      <Icon name="lucide:lock" class="h-3.5 w-3.5" />
      Project admins can switch {{ tool }} on.
    </p>
  </div>
</template>

<script>
/** Shown by a tool's pages (including its settings page) when the tool is off for the active project. */
export default {
  name: 'ToolSwitchedOff',
  props: {
    tool: { type: String, required: true },
    icon: { type: String, default: 'lucide:layout-grid' },
    isAdmin: { type: Boolean, default: false },
  },
}
</script>
