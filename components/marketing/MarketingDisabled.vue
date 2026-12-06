<template>
  <Empty class="border md:p-10" data-testid="marketing-disabled">
    <EmptyHeader class="max-w-md">
      <EmptyMedia variant="icon">
        <Icon name="lucide:megaphone" class="h-5 w-5 text-muted-foreground" />
      </EmptyMedia>
      <EmptyTitle class="text-[15px] font-semibold">Marketing is switched off</EmptyTitle>
      <EmptyDescription>
        {{ message || 'Marketing needs to be switched on for this project.' }}
      </EmptyDescription>
      <EmptyDescription v-if="isAdmin">Switch it on under Project settings, Tools.</EmptyDescription>
      <EmptyDescription v-else class="flex items-center justify-center gap-1.5">
        <Icon name="lucide:lock" class="h-3.5 w-3.5" />
        Project admins can switch Marketing on.
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent v-if="isAdmin">
      <Button as-child variant="outline">
        <NuxtLink to="/project/settings?tab=tools">
          <Icon name="lucide:layout-grid" class="mr-2 h-4 w-4" />
          Project settings: Tools
        </NuxtLink>
      </Button>
    </EmptyContent>
  </Empty>
</template>

<script>
export default {
  name: 'MarketingDisabled',

  props: {
    project: { type: Object, default: null },
    message: { type: String, default: '' },
  },

  computed: {
    isAdmin() {
      return this.project?.role === 'admin'
    },
  },
}
</script>
