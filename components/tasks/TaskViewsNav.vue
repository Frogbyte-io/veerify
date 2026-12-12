<template>
  <nav class="flex flex-col gap-4 text-sm" aria-label="Task views" :data-testid="testid">
    <p v-if="heading" class="px-2 text-base font-bold">{{ heading }}</p>
    <section>
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Views</h2>
      <ul class="space-y-0.5">
        <li v-for="view in entries" :key="view.key">
          <button
            type="button"
            :class="itemClass(view.key === activeKey && !projectShortcut)"
            :aria-current="view.key === activeKey && !projectShortcut ? 'page' : undefined"
            :data-testid="`task-view-${view.key}`"
            @click="$emit('select', view.key)"
          >
            <span class="min-w-0 flex-1 truncate">{{ view.name }}</span>
            <Icon
              v-if="view.shared"
              name="lucide:users"
              class="h-3 w-3 shrink-0 text-muted-foreground"
              aria-label="Shared"
            />
            <span
              v-if="counts.views && counts.views[view.key] !== undefined"
              class="shrink-0 tabular-nums text-xs text-muted-foreground"
              :data-testid="`task-view-count-${view.key}`"
              >{{ counts.views[view.key] }}</span
            >
          </button>
        </li>
      </ul>
      <button
        type="button"
        class="mt-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground hover:bg-muted hover:text-foreground"
        :data-testid="`${testid}-new-view`"
        @click="$emit('new-view')"
      >
        <Icon name="lucide:plus" class="h-4 w-4" />
        New view
      </button>
    </section>

    <section>
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Add</h2>
      <button type="button" :class="itemClass(false)" :data-testid="`${testid}-library`" @click="$emit('open-library')">
        <Icon name="lucide:library" class="h-4 w-4 shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate">Task library</span>
      </button>
    </section>

    <section v-if="projectEntries.length">
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Projects</h2>
      <ul class="space-y-0.5">
        <li v-for="entry in projectEntries" :key="entry.id">
          <button
            type="button"
            :class="itemClass(projectShortcut === entry.id)"
            :aria-current="projectShortcut === entry.id ? 'page' : undefined"
            :data-testid="`task-project-shortcut-${entry.id}`"
            @click="$emit('select-project', entry.id)"
          >
            <span class="h-2 w-2 shrink-0 rounded-[2px]" :class="entry.color" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
            <span
              v-if="counts.projects && counts.projects[entry.countKey] !== undefined"
              class="shrink-0 tabular-nums text-xs text-muted-foreground"
              >{{ counts.projects[entry.countKey] }}</span
            >
          </button>
        </li>
      </ul>
    </section>
  </nav>
</template>

<script>
import { PROJECT_FILTER_NONE } from '~/lib/task-view-config'
import { PERSONAL_SPACE } from '~/lib/tasks'

/** Project squares: the theme's chart colours, by the project's place in the list. */
const PROJECT_COLORS = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5']

/**
 * The Tasks page's views (built-in My tasks and All tasks, then saved views) and projects as one-click filter
 * shortcuts (Personal, No project, each project with Tasks on), with open-task counts. Used as the desktop side pane
 * and inside the phone views sheet.
 */
export default {
  name: 'TaskViewsNav',
  props: {
    builtinViews: { type: Array, default: () => [] },
    views: { type: Array, default: () => [] },
    /** `{ id, name, isWorkspace?, isPersonal? }` from the task list (No project only once it exists). */
    projects: { type: Array, default: () => [] },
    counts: { type: Object, default: () => ({}) },
    activeKey: { type: String, default: 'my' },
    /** The project filter when the page shows a project shortcut (All tasks + that project, nothing else changed). */
    projectShortcut: { type: String, default: '' },
    testid: { type: String, default: 'task-views-nav' },
    /** A title above the views (the desktop pane). */
    heading: { type: String, default: '' },
  },
  emits: ['select', 'select-project', 'new-view', 'open-library'],
  computed: {
    entries() {
      const builtins = this.builtinViews.length
        ? this.builtinViews
        : [
            { key: 'my', name: 'My tasks' },
            { key: 'all', name: 'All tasks' },
          ]
      return [
        ...builtins.map((view) => ({
          key: view.key,
          name: view.name,
          icon: view.key === 'my' ? 'lucide:circle-user' : 'lucide:list-todo',
          shared: false,
        })),
        ...this.views.map((view) => ({
          key: view.id,
          name: view.name,
          icon: 'lucide:filter',
          shared: view.visibility === 'workspace',
        })),
      ]
    },
    projectEntries() {
      const real = this.projects.filter((project) => !project.isWorkspace && !project.isPersonal)
      const workspace = this.projects.find((project) => project.isWorkspace)
      return [
        { id: PERSONAL_SPACE, countKey: PERSONAL_SPACE, name: 'Personal', color: 'bg-muted-foreground/60' },
        {
          id: PROJECT_FILTER_NONE,
          countKey: workspace ? workspace.id : '',
          name: 'No project',
          color: 'bg-muted-foreground/60',
        },
        ...real.map((project, index) => ({
          id: project.id,
          countKey: project.id,
          name: project.name,
          color: PROJECT_COLORS[index % PROJECT_COLORS.length],
        })),
      ]
    },
  },
  methods: {
    itemClass(active) {
      return [
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
        active ? 'bg-primary-soft font-semibold text-primary' : 'hover:bg-muted',
      ]
    },
  },
}
</script>
