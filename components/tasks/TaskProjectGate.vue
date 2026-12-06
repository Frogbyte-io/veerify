<template>
  <Card v-if="state === 'none'" data-testid="tasks-no-project">
    <CardContent class="py-10 text-center text-sm text-muted-foreground">
      Tasks work in a project. Create one under Workspace settings first.
    </CardContent>
  </Card>

  <Card v-else-if="state === 'all'" data-testid="tasks-all-projects">
    <CardContent class="py-10 text-center text-sm text-muted-foreground">
      Tasks belong to one project for now. Pick a project in the switcher to see its tasks.
    </CardContent>
  </Card>

  <Card v-else-if="state === 'disabled'" data-testid="tasks-disabled">
    <CardContent class="space-y-4 py-10 text-center">
      <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted">
        <Icon name="lucide:square-check-big" class="h-6 w-6 text-muted-foreground" />
      </div>
      <div class="space-y-1">
        <p class="font-medium">Tasks is switched off</p>
        <p class="mx-auto max-w-md text-sm text-muted-foreground">
          {{ isAdmin ? 'Switch it on under Project settings, Tools.' : 'Project admins can switch Tasks on.' }}
        </p>
      </div>
      <Button v-if="isAdmin" as-child variant="outline">
        <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
      </Button>
    </CardContent>
  </Card>

  <Card v-else-if="error" data-testid="tasks-error">
    <CardContent class="py-8 text-center">
      <p class="mb-3 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="$emit('retry')">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </CardContent>
  </Card>
</template>

<script>
/**
 * The states a Tasks page shows instead of its content: no project, All projects, tool off, or an
 * error with Retry. Renders nothing otherwise; pages check `state || error` first.
 */
export default {
  name: 'TaskProjectGate',
  props: {
    state: { type: String, default: null },
    error: { type: String, default: null },
    isAdmin: { type: Boolean, default: false },
  },
  emits: ['retry'],
}
</script>
