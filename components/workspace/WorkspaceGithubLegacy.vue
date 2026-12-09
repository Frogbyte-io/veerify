<template>
  <div v-if="rows.length" class="space-y-2 border-t pt-4" data-testid="workspace-github-legacy">
    <p class="text-sm font-medium">Projects on the old GitHub integration</p>
    <p class="text-xs text-muted-foreground">
      They move to the GitHub app by themselves once one of the accounts above reaches their repository (or with "Move"
      in each project's Feedback settings → GitHub). Until then they keep working as before.
    </p>
    <ul class="divide-y rounded-md border text-sm">
      <li
        v-for="row in rows"
        :key="row.projectId"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        :data-testid="`workspace-github-legacy-${row.projectId}`"
      >
        <span class="min-w-0">
          <span class="font-medium">{{ row.projectName }}</span>
          <span class="text-muted-foreground"> · {{ row.repository }}</span>
        </span>
        <Badge :variant="row.status === 'migrated' ? 'success' : row.status === 'not_tried' ? 'muted' : 'warning'">
          {{ statusText(row) }}
        </Badge>
      </li>
    </ul>
  </div>
</template>

<script>
const REASONS = {
  no_installation: 'no GitHub account connected',
  repo_not_reachable: 'the app cannot reach the repository',
  github_unavailable: 'GitHub was not reachable',
}

/** Workspace settings → GitHub: where each project's move from the old integration stands (Stage 07C2). */
export default {
  name: 'WorkspaceGithubLegacy',
  props: {
    organizationId: { type: String, required: true },
  },
  data() {
    return { rows: [] }
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      try {
        const response = await $fetch('/api/workspace/github/legacy', {
          query: { organizationId: this.organizationId },
        })
        this.rows = response.data.projects
      } catch {
        // The report is extra information: without it the page works as before.
        this.rows = []
      }
    },
    statusText(row) {
      if (row.status === 'migrated') {
        return row.missing ? `Moved (${row.missing} issues gone on GitHub)` : 'Moved'
      }
      if (row.status === 'not_tried') return 'Not moved yet'
      return `Not moved: ${REASONS[row.reason] || row.reason}`
    },
  },
}
</script>
