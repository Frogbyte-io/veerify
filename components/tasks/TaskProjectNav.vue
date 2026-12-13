<template>
  <!-- A project's Tasks (Stage 12E): its views, its open epics as filters, its meeting and library, the way back. -->
  <nav class="flex flex-col gap-4 text-sm" aria-label="Project task views" :data-testid="testid">
    <div class="px-2">
      <p class="truncate text-base font-bold" :data-testid="`${testid}-name`">{{ projectName || 'Project' }}</p>
      <p class="text-xs text-muted-foreground">Tasks in this project</p>
    </div>

    <section>
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Views</h2>
      <ul class="space-y-0.5">
        <li v-for="entry in presetEntries" :key="entry.id">
          <button
            type="button"
            :class="itemClass(entry.active)"
            :aria-current="entry.active ? 'page' : undefined"
            :data-testid="`task-project-view-${entry.id}`"
            @click="$emit('preset', entry.preset)"
          >
            <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
            <span v-if="entry.count !== undefined" class="shrink-0 tabular-nums text-xs text-muted-foreground">{{
              entry.count
            }}</span>
          </button>
        </li>
        <li v-for="view in projectViews" :key="view.id">
          <button
            type="button"
            :class="itemClass(false)"
            :data-testid="`task-view-${view.id}`"
            @click="$emit('select-view', view.id)"
          >
            <span class="min-w-0 flex-1 truncate" :title="view.name">{{ view.name }}</span>
            <Icon
              v-if="view.visibility === 'workspace'"
              name="lucide:users"
              class="h-3 w-3 shrink-0 text-muted-foreground"
              aria-label="Shared"
            />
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

    <section v-if="epicsLoading || epicsError || openEpics.length" :data-testid="`${testid}-epics`">
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Epics</h2>
      <div v-if="epicsLoading" class="space-y-1 px-2">
        <Skeleton v-for="n in 3" :key="n" class="h-6 w-full" />
      </div>
      <p v-else-if="epicsError" class="px-2 text-xs text-destructive">
        {{ epicsError }}
        <button type="button" class="ml-1 font-medium underline" @click="$emit('retry-epics')">Retry</button>
      </p>
      <ul v-else class="space-y-0.5">
        <!-- Child epics follow their parent, indented (Stage 12G, lib/task-epic-tree.ts). -->
        <li v-for="{ epic, depth, parentTitle } in nestedEpics" :key="epic.id" :class="depth ? 'pl-4' : ''">
          <button
            type="button"
            :class="itemClass(activeEpic === epic.id)"
            :aria-current="activeEpic === epic.id ? 'page' : undefined"
            :title="`${epic.key} ${epic.title}`"
            :data-testid="`task-project-epic-${epic.id}`"
            @click="$emit('preset', activeEpic === epic.id ? { kind: 'all' } : { kind: 'epic', epicId: epic.id })"
          >
            <Icon v-if="depth" name="lucide:corner-down-right" class="h-3 w-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate"
              >{{ epic.title
              }}<span v-if="parentTitle" class="text-xs text-muted-foreground"> · in {{ parentTitle }}</span></span
            >
            <span class="shrink-0 tabular-nums text-xs text-muted-foreground">{{ epic.open }}</span>
          </button>
        </li>
      </ul>
    </section>

    <!-- The meeting card (Stage 12H, TaskMeetingCard, its own "Meeting" heading). -->
    <slot name="meeting" />
    <!-- The task library (Stage 12F): the page opens Add from library on this project. -->
    <section v-if="$slots.library" :data-testid="`${testid}-library-section`">
      <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Add</h2>
      <slot name="library" />
    </section>

    <section>
      <NuxtLink
        to="/tasks"
        class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        :data-testid="`${testid}-mine`"
      >
        <span class="min-w-0 flex-1">Your tasks in every project</span>
        <Icon name="lucide:chevron-right" class="h-4 w-4 shrink-0" />
      </NuxtLink>
    </section>
  </nav>
</template>

<script>
import { nestEpics } from '~/lib/task-epic-tree'
/** How many open epics the column lists (most open tasks first). */
const EPICS_SHOWN = 8

/**
 * The views column of a project's Tasks (the menu's project entry, Stage 12E): All tasks and Assigned to me (presets
 * of the project entry, not saved views), the saved views filtered to this project, the project's open epics as
 * filters (child epics under their parent), the meeting card and the task library (slots the page fills), and a link
 * to My tasks.
 */
export default {
  name: 'TaskProjectNav',
  props: {
    projectId: { type: String, required: true },
    projectName: { type: String, default: '' },
    /** The preset shown (`lib/task-entry.ts` ProjectPreset), or null for unsaved changes. */
    preset: { type: Object, default: null },
    /** Saved views of the workspace; those filtered to this project are listed. */
    views: { type: Array, default: () => [] },
    /** `/api/tasks/counts`: `projects` and `projectsMine`. */
    counts: { type: Object, default: () => ({}) },
    /** Epics of the project (`{ id, key, title, status, counts, total }`). */
    epics: { type: Array, default: () => [] },
    epicsLoading: { type: Boolean, default: false },
    epicsError: { type: String, default: '' },
    testid: { type: String, default: 'task-project-nav' },
  },
  emits: ['preset', 'select-view', 'new-view', 'retry-epics'],
  computed: {
    activeEpic() {
      return this.preset?.kind === 'epic' ? this.preset.epicId : ''
    },
    presetEntries() {
      const kind = this.preset?.kind
      return [
        {
          id: 'all',
          name: 'All tasks',
          preset: { kind: 'all' },
          active: kind === 'all',
          count: this.counts.projects?.[this.projectId],
        },
        {
          id: 'mine',
          name: 'Assigned to me',
          preset: { kind: 'mine' },
          active: kind === 'mine',
          count: this.counts.projectsMine?.[this.projectId],
        },
      ]
    },
    projectViews() {
      return this.views.filter((view) => view.config?.filters?.project === this.projectId)
    },
    /** The listed epics with children right after their parent. */
    nestedEpics() {
      return nestEpics(this.openEpics)
    },
    /** Open epics with open tasks, most first. */
    openEpics() {
      return this.epics
        .filter((epic) => epic.status === 'open')
        .map((epic) => ({ ...epic, open: (epic.total || 0) - (epic.counts?.done || 0) }))
        .filter((epic) => epic.open > 0 || epic.id === this.activeEpic)
        .sort((a, b) => b.open - a.open)
        .slice(0, EPICS_SHOWN)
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
