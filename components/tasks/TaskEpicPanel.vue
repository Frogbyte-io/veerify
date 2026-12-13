<template>
  <TaskPanelFrame
    :docked="docked"
    :open="open"
    :title="epic ? `${epic.key} ${epic.title}` : epicKey || 'Epic'"
    @close="$emit('close')"
  >
    <div class="flex h-full min-h-0 flex-col" data-testid="epic-panel">
      <header class="flex items-center gap-1.5 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="icon"
          class="shrink-0"
          :aria-label="docked ? 'Clear the selection' : 'Close'"
          data-testid="epic-panel-close"
          @click="$emit('close')"
        >
          <span class="flex sm:hidden"><Icon name="lucide:arrow-left" class="h-4 w-4" /></span>
          <span class="hidden sm:flex"><Icon name="lucide:x" class="h-4 w-4" /></span>
        </Button>
        <span class="shrink-0 font-mono text-xs text-muted-foreground" data-testid="epic-panel-key">{{
          epic?.key || epicKey
        }}</span>
        <span v-if="!compact" class="min-w-0 truncate text-xs text-muted-foreground"
          >{{ projectName ? `· ${projectName} ` : '' }}· Epic</span
        >
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <Button
            v-if="epic && !compact"
            size="sm"
            variant="outline"
            class="h-7 px-2 text-xs"
            :disabled="epicBusy.status"
            data-testid="epic-panel-close-epic"
            @click="saveEpic({ status: epic.status === 'closed' ? 'open' : 'closed' })"
          >
            <Icon :name="epic.status === 'closed' ? 'lucide:rotate-ccw' : 'lucide:check'" class="mr-1 h-3.5 w-3.5" />
            {{ epic.status === 'closed' ? 'Reopen' : 'Close epic' }}
          </Button>
          <Button
            v-if="epic"
            variant="ghost"
            size="icon"
            class="h-7 w-7"
            aria-label="Open large"
            title="Open large"
            data-testid="epic-panel-open-large"
            @click="$emit('open-full', epic)"
          >
            <Icon name="lucide:maximize-2" class="h-4 w-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon" class="h-7 w-7" aria-label="More" data-testid="epic-panel-menu">
                <Icon name="lucide:ellipsis-vertical" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-48">
              <DropdownMenuItem v-if="pageLink" as-child>
                <NuxtLink :to="pageLink" data-testid="epic-panel-full-page">
                  <Icon name="lucide:external-link" class="mr-2 h-4 w-4" />Open full page
                </NuxtLink>
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="epic-panel-copy" @select="copyLink">
                <Icon name="lucide:link" class="mr-2 h-4 w-4" />Copy link
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="epicLoading && !epic" class="space-y-3 p-4" data-testid="epic-panel-loading">
          <Skeleton class="h-7 w-3/4" />
          <Skeleton class="h-4 w-1/2" />
          <Skeleton class="h-24 w-full" />
        </div>
        <div v-else-if="epicNotFound" class="space-y-2 p-4 text-sm" data-testid="epic-panel-not-found">
          <p class="font-medium">Epic not found</p>
          <p class="text-muted-foreground">It may have been deleted, or it is in a project you cannot open.</p>
        </div>
        <div v-else-if="epicError" class="space-y-3 p-4 text-sm" data-testid="epic-panel-error">
          <p class="text-destructive">{{ epicError }}</p>
          <Button variant="outline" size="sm" @click="loadEpic()">Retry</Button>
        </div>
        <div v-else-if="epic && compact" class="space-y-3 p-3" data-testid="epic-panel-compact">
          <h2 class="flex items-start gap-2 text-sm font-semibold leading-snug" data-testid="epic-panel-title">
            <TaskEpicIcon :size="16" class="mt-0.5" />
            <span>{{ epic.title }}</span>
          </h2>
          <p class="text-xs text-muted-foreground">{{ doneText }}</p>
          <Button size="sm" variant="outline" class="w-full" @click="$emit('open-full', epic)">Open</Button>
        </div>
        <div v-else-if="epic" class="space-y-3 p-4">
          <h2 class="flex items-start gap-2 text-lg font-semibold leading-snug" data-testid="epic-panel-title">
            <TaskEpicIcon :size="20" class="mt-1" />
            <span>{{ epic.title }}</span>
          </h2>
          <TaskEpicBody
            :epic="epic"
            :tasks="epicTasks"
            :members="epicMembers"
            :areas="epicAreas"
            :epics="projectEpics"
            :api="epicApi"
            :busy="epicBusy"
            :can-manage="canManage"
            :composer-to="`#${composerId}`"
            :reload-token="reloadToken"
            @save="saveEpic"
            @open-task="$emit('open-task', $event)"
            @open-epic="(target) => $emit('open-epic', { ...target, projectId })"
            @add-task="$emit('add-task', epic)"
            @from-library="$emit('from-library', epic)"
            @open-map="$emit('open-map', epic)"
          />
        </div>
      </div>
      <footer
        v-if="epic && !epicError && !compact"
        :id="composerId"
        class="shrink-0 border-t bg-background px-4 py-3"
        data-testid="epic-panel-composer"
      />
    </div>
  </TaskPanelFrame>
</template>

<script>
import { toast } from 'vue-sonner'
import { epicPageLink } from '~/lib/task-epic'
import taskEpicMixin from '~/lib/task-epic-mixin'

let panelCount = 0

/**
 * An epic opened from the Tasks page (Stage 12J), like a task: docked next to the list from 1024px, else a sheet. Bar:
 * key · project · Epic, Close epic / Reopen, ⤢ (asks the host for the large view) and ⋯; then `TaskEpicBody` with
 * the comment composer pinned to the bottom. `epicKey` and `projectId` come from the URL (`?task=` and
 * `?taskProject=`); `reloadToken` changes when the page hears about a change.
 */
export default {
  name: 'TaskEpicPanel',
  mixins: [taskEpicMixin],
  props: {
    open: { type: Boolean, default: false },
    docked: { type: Boolean, default: false },
    epicKey: { type: String, default: '' },
    projectId: { type: String, default: '' },
    /** `{ id, name, canManage }` of the page: the project's name and whether the viewer administers it. */
    projects: { type: Array, default: () => [] },
    compact: { type: Boolean, default: false },
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['close', 'open-full', 'open-task', 'open-epic', 'add-task', 'from-library', 'open-map', 'changed'],
  data() {
    return { composerId: `epic-panel-composer-${++panelCount}`, canManage: false }
  },
  computed: {
    projectName() {
      return this.projects.find((project) => project.id === this.projectId)?.name || ''
    },
    pageLink() {
      return this.epic ? epicPageLink({ key: this.epic.key, projectId: this.projectId }) : null
    },
    doneText() {
      const total = this.epicTasks.length
      const done = this.epicTasks.filter((task) => task.status === 'done').length
      return `${done} of ${total} done`
    },
  },
  watch: {
    epicKey() {
      this.reset()
    },
    projectId() {
      this.reset()
    },
    open(value) {
      if (value && !this.epic) this.loadEpic()
    },
    reloadToken() {
      if (this.epic) this.loadEpic({ quiet: true })
    },
  },
  mounted() {
    if (this.open || this.docked) this.loadEpic()
    this.loadRole()
  },
  methods: {
    epicProjectId() {
      return this.projectId
    },
    epicRef() {
      return this.epicKey
    },
    reset() {
      this.epic = null
      this.epicTasks = []
      this.epicRequest++
      // The page's sheet stays mounted while the docked pane shows the epic: it reads only once it opens.
      if (this.epicKey && this.projectId && (this.open || this.docked)) this.loadEpic()
      this.loadRole()
    },
    /** Project admins (`canManage` on the page's projects) may delete any comment. */
    loadRole() {
      this.canManage = Boolean(this.projects.find((item) => item.id === this.projectId)?.canManage)
    },
    async copyLink() {
      if (!this.pageLink) return
      const url = new URL(this.$router.resolve(this.pageLink).href, window.location.origin).toString()
      try {
        await navigator.clipboard.writeText(url)
        toast.success('Link copied')
      } catch {
        toast.error('Could not copy the link')
      }
    },
  },
}
</script>
