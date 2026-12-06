<template>
  <Card data-testid="newsletter-disabled">
    <CardContent class="space-y-3 py-10 text-center">
      <Icon name="lucide:mail" class="mx-auto h-8 w-8 text-muted-foreground" />
      <p class="font-medium">Newsletter is switched off for this project</p>
      <template v-if="isAdmin">
        <p class="text-sm text-muted-foreground">Switch it on under Project settings, Tools.</p>
        <Button as-child variant="outline">
          <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
        </Button>
      </template>
      <p v-else class="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
        <Icon name="lucide:lock" class="h-3.5 w-3.5" />
        Project admins can switch Newsletter on.
      </p>
    </CardContent>
  </Card>
</template>

<script>
export default {
  name: 'NewsletterOff',
  props: {
    isAdmin: { type: Boolean, default: false },
  },
}
</script>
