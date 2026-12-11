<template>
  <!-- Keyed by the key: another task is another instance (a move, a create or a redirect lands on a new path). -->
  <TaskFullView :key="url.taskKey" :task-key="url.taskKey" :project-ref="url.projectRef" :from="url.from" />
</template>

<script>
function readUrl(route) {
  const key = route.params.key
  if (typeof key !== 'string' || !key) return null
  const { project, from } = route.query
  return {
    taskKey: key,
    projectRef: typeof project === 'string' ? project : '',
    from: typeof from === 'string' ? from : '',
  }
}

/**
 * A task's own page (`/tasks/<key>?project=&from=`): `TaskFullView` with what the URL says. While the app leaves for
 * another page this one stays up for a moment: it keeps what its own URL said instead of following the next route.
 */
export default {
  name: 'TaskPage',
  data() {
    return {
      url: readUrl(this.$route) || { taskKey: '', projectRef: '', from: '' },
      routeName: this.$route.name,
    }
  },
  watch: {
    $route(route) {
      // Only this page's own route: another one with a key (an epic) is where the app is going.
      if (route.name !== this.routeName) return
      const next = readUrl(route)
      if (next) this.url = next
    },
  },
}
</script>
