<template>
  <div
    ref="root"
    class="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] bg-background"
    role="dialog"
    aria-modal="true"
    :aria-label="meeting ? meeting.name : 'Weekly meeting'"
    tabindex="-1"
    data-testid="task-meeting"
  >
    <!-- Top bar: name, timer and progress, the decisions log (narrow screens), End and Leave. -->
    <div class="flex min-w-0 items-center gap-2 border-b bg-card px-3 py-2.5 sm:gap-3 sm:px-4">
      <Icon name="lucide:users" class="h-4 w-4 shrink-0" />
      <b class="min-w-0 truncate text-sm" data-testid="task-meeting-title">{{ meeting ? meeting.name : 'Meeting' }}</b>
      <span
        v-if="meeting"
        class="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
        data-testid="task-meeting-progress"
      >
        <span class="max-sm:hidden">{{ elapsed }} · </span>{{ meeting.progress.decided }}/{{ meeting.progress.total }}
        cards
      </span>
      <div class="ml-auto flex shrink-0 items-center gap-1.5">
        <span v-if="meeting && !ended" class="text-xs text-muted-foreground max-lg:hidden">
          <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">1</kbd>–<kbd
            class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80"
            >4</kbd
          >
          decide ·
          <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">→</kbd> next ·
          <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">N</kbd> new task
          · <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">Z</kbd> undo
        </span>
        <Button
          v-if="meeting"
          variant="outline"
          size="sm"
          class="xl:hidden"
          :aria-pressed="showLog"
          data-testid="task-meeting-log-toggle"
          @click="showLog = !showLog"
        >
          <Icon name="lucide:list-checks" class="h-4 w-4 sm:mr-1.5" />
          <span class="max-sm:hidden">Decisions</span>
          <Badge variant="muted" class="ml-1.5 h-4 px-1.5 tabular-nums">{{ liveDecisions.length }}</Badge>
        </Button>
        <Button
          v-if="meeting && !ended && stepIndex !== lastStep"
          variant="outline"
          size="sm"
          data-testid="task-meeting-end"
          @click="goToStep(lastStep)"
        >
          End
        </Button>
        <Button variant="ghost" size="sm" :disabled="busy" data-testid="task-meeting-close" @click="close">
          {{ ended ? 'Close' : 'Leave' }}
        </Button>
      </div>
    </div>

    <div v-if="loading" class="grid content-start gap-3 p-6" data-testid="task-meeting-loading">
      <Skeleton class="h-6 w-56" />
      <Skeleton class="h-24 w-full max-w-2xl rounded-lg" />
      <Skeleton class="h-8 w-80" />
    </div>
    <div v-else-if="error" class="p-6 text-center" data-testid="task-meeting-error">
      <p class="mb-3 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" data-testid="task-meeting-retry" @click="start">Retry</Button>
    </div>
    <div
      v-else
      class="relative grid min-h-0 grid-cols-[minmax(0,1fr)] md:grid-cols-[248px_minmax(0,1fr)] xl:grid-cols-[248px_minmax(0,1fr)_280px]"
    >
      <!-- Agenda (from 768px; phones step with Back / Next). -->
      <nav class="hidden content-start gap-0.5 overflow-y-auto border-r bg-card p-2 md:grid" aria-label="Agenda">
        <button
          v-for="(entry, index) in steps"
          :key="entry.id"
          type="button"
          class="grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors"
          :class="
            index === stepIndex ? 'bg-primary/10 font-semibold text-primary' : 'text-foreground/80 hover:bg-muted'
          "
          :aria-current="index === stepIndex ? 'step' : undefined"
          :data-testid="`task-meeting-step-${entry.id}`"
          @click="goToStep(index)"
        >
          <span
            class="grid h-5 w-5 place-items-center rounded-full border font-mono text-[10.5px]"
            :class="index < stepIndex ? 'border-success bg-success text-white' : ''"
          >
            <Icon v-if="index < stepIndex" name="lucide:check" class="h-3 w-3" />
            <template v-else>{{ index + 1 }}</template>
          </span>
          <!-- Step names wrap rather than truncate (the rail is wide enough for most on one line). -->
          <span class="min-w-0 break-words leading-snug">{{ entry.name }}</span>
          <span class="font-mono text-xs text-muted-foreground tabular-nums">{{ entry.count }}</span>
        </button>
      </nav>

      <!-- The step. -->
      <section class="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)_auto]" data-testid="task-meeting-stage">
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-5 py-3">
          <h2 class="min-w-0 break-words text-base font-semibold" data-testid="task-meeting-step-title">
            {{ step.name }}
          </h2>
          <span class="text-xs text-muted-foreground">Step {{ stepIndex + 1 }} of {{ steps.length }}</span>
        </div>

        <div class="grid content-start gap-4 overflow-y-auto px-5 py-5">
          <!-- 1. Wins. -->
          <template v-if="step.id === 'wins'">
            <p class="text-sm text-muted-foreground">
              <template v-if="winTasks.length">
                {{ winTasks.length === 1 ? '1 task' : `${winTasks.length} tasks` }} finished since {{ sinceLabel }}.
                Read them out, then move on.
              </template>
              <template v-else>Nothing was finished since {{ sinceLabel }}.</template>
            </p>
            <div
              v-if="winTasks.length"
              class="max-w-3xl divide-y rounded-lg border bg-card"
              data-testid="task-meeting-wins"
            >
              <div v-for="task in winTasks" :key="task.id" class="flex items-center gap-3 px-3 py-2 text-sm">
                <Icon name="lucide:circle-check" class="h-4 w-4 shrink-0 text-success" />
                <span class="w-20 shrink-0 font-mono text-xs text-muted-foreground">{{ task.key }}</span>
                <span class="min-w-0 flex-1 truncate">{{ task.title }}</span>
                <span v-if="task.epic" class="truncate text-xs text-muted-foreground max-sm:hidden">
                  {{ task.epic.title }}
                </span>
              </div>
            </div>
          </template>

          <!-- 2–4. Cards. -->
          <template v-else-if="isCardStep">
            <p v-if="!stepCards.length" class="text-sm text-muted-foreground" data-testid="task-meeting-empty">
              {{ emptyText }}
            </p>
            <div v-else-if="!card" class="grid gap-2" data-testid="task-meeting-step-done">
              <p class="text-lg font-semibold">All {{ stepCards.length }} done</p>
              <p class="text-sm text-muted-foreground">
                Press
                <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">→</kbd>
                for the next step, or go back to a card below.
              </p>
            </div>
            <template v-else>
              <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span data-testid="task-meeting-card-count">Card {{ cardIndex + 1 }} of {{ stepCards.length }}</span>
                <span class="flex gap-1">
                  <button
                    v-for="(entry, index) in stepCards"
                    :key="entry.id"
                    type="button"
                    class="h-1.5 w-4 rounded-full"
                    :class="index === cardIndex ? 'bg-primary' : decidedHere.has(entry.id) ? 'bg-success' : 'bg-muted'"
                    :aria-label="`Card ${index + 1}: ${entry.key}`"
                    @click="setCard(index)"
                  />
                </span>
              </div>
              <div class="grid max-w-2xl gap-2.5" :data-testid="`task-meeting-card-${card.key}`">
                <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span class="font-mono">{{ card.key }}</span>
                  <!-- Stage 12J: the epic opens in a sheet over the meeting. -->
                  <button
                    v-if="card.epic"
                    type="button"
                    class="inline-flex max-w-[16rem] items-center gap-1 truncate rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :title="`Open ${card.epic.key}`"
                    :data-testid="`task-meeting-epic-${card.key}`"
                    @click="epicKey = card.epic.key"
                  >
                    <TaskEpicIcon :size="12" />
                    <span class="truncate">{{ card.epic.title }}</span>
                  </button>
                  <Badge variant="outline">{{ statusLabel(card.status) }}</Badge>
                  <Badge v-if="card.priority !== 'none'" variant="outline">{{ priorityLabel(card.priority) }}</Badge>
                </div>
                <p class="text-xl font-semibold leading-tight sm:text-2xl">{{ card.title }}</p>
                <div class="grid gap-1 text-sm text-foreground/80">
                  <span v-for="line in contextLines" :key="line">{{ line }}</span>
                </div>
                <NuxtLink
                  :to="`/tasks/${card.key}`"
                  target="_blank"
                  class="justify-self-start text-xs text-primary hover:underline"
                  data-testid="task-meeting-open-task"
                >
                  Open task
                </NuxtLink>
              </div>

              <div
                v-if="cardDecision"
                class="flex max-w-2xl flex-wrap items-center gap-2 rounded-md border border-success/40 bg-success/5 px-3 py-2 text-sm"
                data-testid="task-meeting-card-decided"
              >
                <Icon name="lucide:check" class="h-4 w-4 text-success" />
                <span class="min-w-0 flex-1">{{ cardDecision.text }}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  :disabled="busy || ended"
                  data-testid="task-meeting-card-undo"
                  @click="undo(cardDecision, cardDecision.kind === 'sort' ? card.id : null)"
                >
                  Undo
                </Button>
              </div>

              <div v-if="!ended" class="grid max-w-2xl gap-3">
                <p class="text-sm font-semibold">{{ step.question }}</p>

                <!-- New this week: priority, start, who, then Save. -->
                <template v-if="step.id === 'new'">
                  <div v-for="row in newRows" :key="row.id" class="grid gap-1.5">
                    <span class="text-xs font-medium text-muted-foreground">{{ row.label }}</span>
                    <div class="flex flex-wrap gap-1.5">
                      <button
                        v-for="option in row.options"
                        :key="option.id"
                        type="button"
                        class="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm transition-colors"
                        :class="
                          newChoice[row.id] === option.id
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'hover:bg-muted'
                        "
                        :aria-pressed="newChoice[row.id] === option.id"
                        :data-testid="`task-meeting-new-${row.id}-${option.id}`"
                        @click="pickNew(row.id, option.id)"
                      >
                        {{ option.label }}
                        <kbd
                          v-if="option.key"
                          class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80"
                          >{{ option.key }}</kbd
                        >
                      </button>
                    </div>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <Button :disabled="busy || !newPatchReady" data-testid="task-meeting-new-save" @click="saveNewCard">
                      Save card
                      <kbd
                        class="ml-1.5 rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80"
                        >↵</kbd
                      >
                    </Button>
                    <Button
                      variant="outline"
                      :disabled="busy"
                      data-testid="task-meeting-new-keep"
                      @click="note('keep')"
                    >
                      Leave as it is
                    </Button>
                  </div>
                  <p v-if="newPatchEmpty" class="text-xs text-muted-foreground">These choices change nothing.</p>
                  <Button
                    v-if="sortEnabled && sortableIds.length > 1"
                    variant="outline"
                    size="sm"
                    class="justify-self-start"
                    data-testid="task-meeting-sort"
                    @click="sortOpen = true"
                  >
                    <Icon name="lucide:arrow-down-wide-narrow" class="mr-1.5 h-3.5 w-3.5" />
                    Sort all {{ sortableIds.length }} on a board instead
                  </Button>
                </template>

                <!-- Stuck / Ready, nobody on it: up to four options. -->
                <template v-else>
                  <div class="flex flex-wrap gap-2">
                    <Button
                      v-for="(option, index) in cardOptions"
                      :key="option.id"
                      :variant="index === 0 ? 'default' : 'outline'"
                      :disabled="busy"
                      :data-testid="`task-meeting-option-${option.id}`"
                      @click="choose(option)"
                    >
                      {{ option.label }}
                      <kbd
                        class="ml-1.5 rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80"
                        >{{ index + 1 }}</kbd
                      >
                    </Button>
                  </div>
                  <form
                    v-if="picking === 'date'"
                    class="flex flex-wrap items-center gap-2"
                    data-testid="task-meeting-pick-date"
                    @submit.prevent="saveDate"
                  >
                    <Input v-model="pickDate" type="date" class="w-auto" aria-label="New due date" />
                    <Button type="submit" :disabled="busy || !pickDate">Set date</Button>
                    <Button type="button" variant="ghost" @click="picking = null">Cancel</Button>
                  </form>
                  <form
                    v-else-if="picking === 'person'"
                    class="flex flex-wrap items-center gap-2"
                    data-testid="task-meeting-pick-person"
                    @submit.prevent="savePerson"
                  >
                    <select
                      v-model="pickPerson"
                      class="h-8 min-w-48 rounded-md border bg-background px-2 text-sm"
                      aria-label="Who takes it"
                      data-testid="task-meeting-person"
                    >
                      <option value="" disabled>Choose a person</option>
                      <option v-for="person in people" :key="person.userId" :value="person.userId">
                        {{ person.name }}
                      </option>
                    </select>
                    <Button type="submit" :disabled="busy || !pickPerson" data-testid="task-meeting-person-save">
                      Assign
                    </Button>
                    <Button type="button" variant="ghost" @click="picking = null">Cancel</Button>
                  </form>
                </template>
              </div>
            </template>
          </template>

          <!-- 5. Missing tasks. -->
          <template v-else-if="step.id === 'missing'">
            <p class="max-w-2xl text-sm text-muted-foreground">
              Anything nobody wrote down yet? Add it now, while everyone is here, or pick the usual ones from the task
              library. Tasks added during the meeting are listed here and in the recap.
            </p>
            <div class="flex flex-wrap items-center gap-2 justify-self-start">
              <Button :disabled="ended" data-testid="task-meeting-new-task" @click="createOpen = true">
                <Icon name="lucide:plus" class="mr-1.5 h-4 w-4" />
                New task
                <kbd class="ml-1.5 rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80"
                  >N</kbd
                >
              </Button>
              <Button
                variant="outline"
                :disabled="ended"
                data-testid="task-meeting-from-library"
                @click="libraryOpen = true"
              >
                <Icon name="lucide:library" class="mr-1.5 h-4 w-4" />
                From library
              </Button>
            </div>
            <div v-if="createdDecisions.length" class="max-w-3xl divide-y rounded-lg border bg-card">
              <div
                v-for="decision in createdDecisions"
                :key="decision.id"
                class="flex items-center gap-3 px-3 py-2 text-sm"
                data-testid="task-meeting-created"
              >
                <span class="min-w-0 flex-1 truncate">{{ decision.text }}</span>
                <Button v-if="!ended" variant="ghost" size="sm" :disabled="busy" @click="undo(decision)">Undo</Button>
              </div>
            </div>
          </template>

          <!-- 6. Recap. -->
          <template v-else-if="step.id === 'recap'">
            <p class="text-sm text-muted-foreground" data-testid="task-meeting-recap-summary">
              {{ recap.decisions === 1 ? '1 decision' : `${recap.decisions} decisions` }} in {{ recap.minutes }} min,
              {{ recap.wins === 1 ? '1 win' : `${recap.wins} wins` }}. Saved as you went.
              <template v-if="!ended">
                Finishing posts the recap to the project’s Discord and keeps it in the meeting history.
              </template>
            </p>
            <div
              v-if="recap.groups.length"
              class="grid max-w-4xl divide-y rounded-lg border bg-card sm:grid-cols-[repeat(auto-fit,minmax(220px,1fr))] sm:divide-x sm:divide-y-0"
              data-testid="task-meeting-recap"
            >
              <div v-for="group in recap.groups" :key="group.who || 'team'" class="grid content-start gap-1.5 p-3">
                <b class="text-sm">{{ group.name }}</b>
                <ul class="grid list-disc gap-0.5 pl-4 text-sm text-foreground/80">
                  <li v-for="(line, index) in group.lines" :key="index">{{ line }}</li>
                </ul>
              </div>
            </div>
            <p v-else class="text-sm text-muted-foreground">No decisions yet. Go back and make some, or finish.</p>
            <div v-if="!ended" class="flex flex-wrap gap-2">
              <Button :disabled="busy" data-testid="task-meeting-finish" @click="finish">
                <Icon v-if="busy" name="lucide:loader-circle" class="mr-2 h-4 w-4 animate-spin" />
                Finish and send recap
              </Button>
            </div>
            <div v-else class="flex flex-wrap items-center gap-2" data-testid="task-meeting-ended">
              <Badge variant="success">Meeting saved</Badge>
              <NuxtLink
                :to="{ path: '/tasks/meetings', query: { project: projectId, meeting: meeting.id } }"
                class="text-sm text-primary hover:underline"
              >
                Meeting history
              </NuxtLink>
            </div>
          </template>
        </div>

        <div class="flex items-center justify-between gap-2 border-t px-5 py-2.5 text-xs text-muted-foreground">
          <span class="max-sm:hidden"
            >Add a task while you talk:
            <kbd class="rounded border border-current/30 px-1 font-mono text-[10px] leading-4 opacity-80">N</kbd></span
          >
          <span class="ml-auto flex gap-1.5">
            <Button
              variant="outline"
              size="sm"
              :disabled="stepIndex === 0 && cardIndex === 0"
              data-testid="task-meeting-back"
              @click="back"
            >
              Back
            </Button>
            <Button
              variant="outline"
              size="sm"
              :disabled="stepIndex === lastStep"
              data-testid="task-meeting-next"
              @click="next"
            >
              {{ card && !cardDecision ? 'Skip' : 'Next' }}
            </Button>
          </span>
        </div>
      </section>

      <!-- Decisions: a column from 1280px, a panel over the step below. -->
      <aside
        v-show="showLog || wide"
        class="grid content-start gap-2 overflow-y-auto border-l bg-card p-4 max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-10 max-xl:w-[min(320px,100%)] max-xl:shadow-lg"
        data-testid="task-meeting-log"
      >
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold">Decisions</h3>
          <Button
            variant="ghost"
            size="icon"
            class="h-7 w-7 xl:hidden"
            aria-label="Hide decisions"
            @click="showLog = false"
          >
            <Icon name="lucide:x" class="h-4 w-4" />
          </Button>
        </div>
        <p v-if="!meeting.decisions.length" class="text-xs text-muted-foreground">
          Each decision is saved right away and listed here.
        </p>
        <div
          v-for="decision in decisionsNewestFirst"
          :key="decision.id"
          class="grid gap-1 border-b pb-2 text-xs"
          :class="decision.undoneAt ? 'text-muted-foreground line-through' : 'text-foreground/80'"
          :data-testid="`task-meeting-decision`"
        >
          <span>{{ decision.text }}</span>
          <span class="flex items-center justify-between gap-2 no-underline">
            <span class="text-muted-foreground">{{ stepName(decision.step) }}</span>
            <button
              v-if="!decision.undoneAt && !ended"
              type="button"
              class="text-primary hover:underline disabled:opacity-50"
              :disabled="busy"
              data-testid="task-meeting-decision-undo"
              @click="undo(decision)"
            >
              Undo
            </button>
          </span>
        </div>
      </aside>
    </div>

    <TaskLibraryDialog
      v-model:open="libraryOpen"
      :projects="[{ id: projectId, name: projectName }]"
      :default-project-id="projectId"
      :organization-id="organizationId"
      @added="onLibraryAdded"
    />
    <TaskQuickCreateDialog
      v-model:open="createOpen"
      :project-id="projectId"
      :project-name="projectName"
      lists-project-id=""
      default-status="todo"
      @created="onCreated"
    />
    <LazyTaskSortRounds
      v-if="sortOpen"
      :project-id="projectId"
      :project-name="projectName"
      :task-ids="sortableIds"
      close-label="Back to meeting"
      :apply-changes="false"
      @close="sortOpen = false"
      @finish="onSortFinish"
    />
    <TaskEpicPanel
      :open="Boolean(epicKey)"
      :epic-key="epicKey"
      :project-id="epicKey ? projectId : ''"
      :projects="[{ id: projectId, name: projectName, canManage }]"
      @close="epicKey = ''"
      @open-epic="(epic) => (epicKey = epic.key)"
      @open-full="(epic) => openEpicPage(epic.key)"
      @open-task="openTaskPage"
    />
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  decidedCards,
  liveDecisions,
  MEETING_CARD_STEPS,
  MEETING_STEP_INFO,
  MEETING_STEPS,
  newCardPatch,
} from '~/lib/task-meeting'
import { PRIORITY_COLUMNS, START_COLUMNS, SORT_UP_FOR_GRABS } from '~/lib/task-sort-rounds'
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '~/lib/tasks'

const DAY_MS = 86_400_000

function localDate(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function shortDate(value) {
  if (!value) return ''
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value)
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

/**
 * Meeting mode (Stage 12H): the project's weekly meeting as one full-screen view. Starting it starts (or joins) the
 * open meeting on the server; every decision is written at once and comes back with the meeting, so two screens stay
 * close and a reload resumes where it was. Esc / Leave closes the view and keeps the meeting open.
 */
export default {
  name: 'TaskMeeting',
  props: {
    projectId: { type: String, required: true },
    projectName: { type: String, default: '' },
    /** The workspace shows Sort in rounds: else no "Sort all on a board" here either. */
    sortEnabled: { type: Boolean, default: true },
    /** Stage 12J: the viewer administers the project (deletes any comment on an epic opened from here). */
    canManage: { type: Boolean, default: false },
    /** The workspace the page shows (its task library). */
    organizationId: { type: String, default: '' },
  },
  emits: ['close', 'changed'],
  data() {
    return {
      // Stage 12J: the epic open in a sheet over the meeting.
      epicKey: '',
      loading: true,
      error: null,
      busy: false,
      meeting: null,
      tasks: [],
      people: [],
      suggestedOwners: {},
      stepIndex: 0,
      cardIndexes: { stuck: 0, unowned: 0, new: 0 },
      picking: null,
      pickDate: '',
      pickPerson: '',
      newChoice: { priority: null, start: null, who: null },
      sortOpen: false,
      // The project's sort candidates (the board only takes those), read when the New step opens.
      sortCandidates: null,
      createOpen: false,
      libraryOpen: false,
      showLog: false,
      wide: false,
      now: Date.now(),
      timer: null,
      changed: false,
      mediaQuery: null,
    }
  },
  computed: {
    ended() {
      return Boolean(this.meeting?.endedAt)
    },
    taskById() {
      return new Map(this.tasks.map((task) => [task.id, task]))
    },
    lastStep() {
      return MEETING_STEPS.length - 1
    },
    steps() {
      const agenda = this.meeting?.agenda
      const count = {
        wins: this.winTasks.length,
        stuck: agenda ? this.cardsOf('stuck').length : 0,
        unowned: agenda ? this.cardsOf('unowned').length : 0,
        new: agenda ? this.cardsOf('new').length : 0,
      }
      return MEETING_STEPS.map((id) => ({
        id,
        ...MEETING_STEP_INFO[id],
        count: count[id] === undefined ? '' : count[id],
      }))
    },
    step() {
      return this.steps[this.stepIndex]
    },
    isCardStep() {
      return MEETING_CARD_STEPS.includes(this.step.id)
    },
    winTasks() {
      return (this.meeting?.agenda.wins || []).map((id) => this.taskById.get(id)).filter(Boolean)
    },
    stepCards() {
      return this.isCardStep ? this.cardsOf(this.step.id) : []
    },
    cardIndex() {
      return this.isCardStep ? this.cardIndexes[this.step.id] : 0
    },
    card() {
      return this.stepCards[this.cardIndex] || null
    },
    decided() {
      return decidedCards(this.meeting?.decisions || [])
    },
    decidedHere() {
      return this.isCardStep ? this.decided[this.step.id] : new Set()
    },
    liveDecisions() {
      return liveDecisions(this.meeting?.decisions || [])
    },
    decisionsNewestFirst() {
      return [...(this.meeting?.decisions || [])].reverse()
    },
    /** The latest live decision about the current card in this step. */
    cardDecision() {
      if (!this.card) return null
      return (
        [...this.liveDecisions]
          .reverse()
          .find(
            (d) => d.step === this.step.id && d.items.some((item) => item.taskId === this.card.id && !item.undone)
          ) || null
      )
    },
    createdDecisions() {
      return this.liveDecisions.filter((d) => d.kind === 'create')
    },
    recap() {
      return this.meeting?.recap || { groups: [], wins: 0, decisions: 0, minutes: 0 }
    },
    sinceLabel() {
      return this.meeting ? shortDate(this.meeting.since) : ''
    },
    elapsed() {
      if (!this.meeting) return '00:00'
      const end = this.meeting.endedAt ? Date.parse(this.meeting.endedAt) : this.now
      const seconds = Math.max(0, Math.floor((end - Date.parse(this.meeting.startedAt)) / 1000))
      const minutes = Math.floor(seconds / 60)
      return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
    },
    emptyText() {
      return {
        stuck: 'Nothing is stuck: nothing overdue, waiting or blocked, and nothing sitting in progress for a week.',
        unowned: 'Every task in To do has someone on it.',
        new: 'No new tasks since the last meeting.',
      }[this.step.id]
    },
    peopleById() {
      return new Map(this.people.map((person) => [person.userId, person]))
    },
    contextLines() {
      const task = this.card
      if (!task) return []
      const lines = []
      if (this.step.id === 'stuck') {
        const entry = this.meeting.agenda.stuck.find((e) => e.taskId === task.id)
        for (const reason of entry?.reasons || []) lines.push(this.reasonText(reason))
      }
      if (this.step.id === 'unowned') {
        const owner = this.peopleById.get(this.suggestedOwners[task.id])
        if (owner) lines.push(`${owner.name} worked on ${task.epic ? 'this epic' : `${task.type}s like this`} lately.`)
      }
      if (this.step.id === 'new') {
        lines.push(`Created ${shortDate(task.createdAt)}${task.dueDate ? `, due ${shortDate(task.dueDate)}` : ''}.`)
      }
      if (this.step.id !== 'unowned') {
        lines.push(
          task.assignees.length ? `On it: ${task.assignees.map((a) => a.name).join(', ')}.` : 'Nobody is on it.'
        )
      }
      return lines
    },
    /** Stuck and Ready-nobody options, in key order. */
    cardOptions() {
      if (!this.card) return []
      if (this.step.id === 'stuck') {
        return [
          { id: 'on_track', label: 'Still on track' },
          { id: 'date', label: 'New date' },
          { id: 'person', label: 'Someone else takes it' },
          { id: 'backlog', label: 'To backlog' },
        ]
      }
      const suggested = this.peopleById.get(this.suggestedOwners[this.card.id])
      return [
        ...(suggested ? [{ id: 'take', label: `${suggested.name} takes it`, userId: suggested.userId }] : []),
        { id: 'person', label: suggested ? 'Someone else' : 'Choose who' },
        { id: 'not_now', label: 'Not now' },
        { id: 'backlog', label: 'To backlog' },
      ]
    },
    newRows() {
      const who = [
        ...this.people.map((person) => ({ id: person.userId, label: person.name })),
        { id: SORT_UP_FOR_GRABS, label: 'Up for grabs' },
      ]
      return [
        { id: 'priority', label: 'Priority', options: PRIORITY_COLUMNS },
        { id: 'start', label: 'Start', options: START_COLUMNS.map((column) => ({ ...column, key: null })) },
        ...(this.newChoice.start === 'later' || this.newChoice.start === 'wontdo'
          ? []
          : [{ id: 'who', label: 'Who', options: who }]),
      ]
    },
    newPatch() {
      if (!this.card || this.step.id !== 'new') return {}
      const choice = {}
      for (const field of ['priority', 'start', 'who']) if (this.newChoice[field]) choice[field] = this.newChoice[field]
      return newCardPatch(this.card, choice, this.people)
    },
    newPatchReady() {
      return Object.keys(this.newPatch).length > 0
    },
    newPatchEmpty() {
      return Boolean(this.newChoice.priority || this.newChoice.start || this.newChoice.who) && !this.newPatchReady
    },
    /** New-this-week cards nobody decided yet: what the sort board takes. */
    sortableIds() {
      if (!this.sortCandidates) return []
      return this.cardsOf('new')
        .filter((task) => !this.decided.new.has(task.id) && this.sortCandidates.has(task.id))
        .map((task) => task.id)
    },
  },
  watch: {
    'step.id'(id) {
      if (id === 'new' && !this.sortCandidates) this.loadSortCandidates()
    },
    card(next, previous) {
      if (next?.id !== previous?.id) this.resetCardInput()
    },
  },
  async mounted() {
    window.addEventListener('keydown', this.onKeydown, true)
    this.timer = window.setInterval(() => (this.now = Date.now()), 1000)
    this.mediaQuery = window.matchMedia('(min-width: 1280px)')
    this.wide = this.mediaQuery.matches
    this.mediaQuery.addEventListener('change', this.onWide)
    this.$refs.root?.focus()
    await this.start()
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeydown, true)
    window.clearInterval(this.timer)
    this.mediaQuery?.removeEventListener('change', this.onWide)
  },
  methods: {
    /** From the epic sheet: pages open in a new tab, so the meeting keeps running here. */
    openEpicPage(key) {
      const href = this.$router.resolve({ path: `/tasks/epics/${key}`, query: { project: this.projectId } }).href
      window.open(href, '_blank', 'noopener')
    },
    openTaskPage(task) {
      const href = this.$router.resolve({ path: `/tasks/${task.key}`, query: { project: this.projectId } }).href
      window.open(href, '_blank', 'noopener')
    },
    onWide(event) {
      this.wide = event.matches
    },
    base() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/meetings`
    },
    cardsOf(step) {
      const agenda = this.meeting?.agenda
      if (!agenda) return []
      const ids = step === 'stuck' ? agenda.stuck.map((entry) => entry.taskId) : agenda[step]
      return ids.map((id) => this.taskById.get(id)).filter(Boolean)
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    priorityLabel(priority) {
      return TASK_PRIORITY_LABELS[priority] || priority
    },
    stepName(step) {
      return MEETING_STEP_INFO[step]?.name || step
    },
    reasonText(reason) {
      const since = reason.since ? shortDate(reason.since) : ''
      switch (reason.kind) {
        case 'overdue':
          return `Overdue: it was due ${since}.`
        case 'slow':
          return `In progress with no status change since ${since}.`
        case 'waiting':
          return `Waiting${reason.text ? ` on ${reason.text}` : ''}${since ? ` since ${since}` : ''}.`
        case 'blocked':
          return `Blocked${reason.text ? ` by ${reason.text}` : ''}.`
        default:
          return ''
      }
    },
    /** `withOwners`: the answer carries `suggestedOwners` (start, GET); decision answers leave them out. */
    setView(data, { withOwners = false } = {}) {
      this.meeting = data.meeting
      this.tasks = data.tasks || []
      this.people = data.people || []
      if (withOwners) this.suggestedOwners = data.suggestedOwners || {}
    },
    async loadSortCandidates() {
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/sort`)
        this.sortCandidates = new Set((response.data?.tasks || []).map((task) => task.id))
      } catch {
        // Extra: without it the button just stays hidden.
        this.sortCandidates = new Set()
      }
    },
    async start() {
      this.loading = true
      this.error = null
      try {
        const response = await $fetch(this.base(), { method: 'POST' })
        this.setView(response.data, { withOwners: true })
        if (response.data.resumed) this.resumePosition()
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not start the meeting')
      } finally {
        this.loading = false
      }
    },
    /** Joining a meeting under way: open the first step with an undecided card. */
    resumePosition() {
      if (!this.meeting.decisions.length) return
      for (const step of MEETING_CARD_STEPS) {
        const cards = this.cardsOf(step)
        const first = cards.findIndex((task) => !this.decided[step].has(task.id))
        this.cardIndexes[step] = first === -1 ? cards.length : first
      }
      const open = MEETING_CARD_STEPS.find((step) => this.cardIndexes[step] < this.cardsOf(step).length)
      this.stepIndex = MEETING_STEPS.indexOf(open || 'missing')
    },
    resetCardInput() {
      this.picking = null
      this.pickPerson = ''
      this.pickDate = localDate(new Date(Date.now() + 7 * DAY_MS))
      const task = this.card
      this.newChoice = { priority: null, start: null, who: null }
      if (task && this.step.id === 'new' && task.priority !== 'none') this.newChoice.priority = task.priority
    },
    goToStep(index) {
      this.stepIndex = Math.min(Math.max(index, 0), this.lastStep)
      this.picking = null
    },
    setCard(index) {
      if (this.isCardStep) this.cardIndexes[this.step.id] = Math.min(Math.max(index, 0), this.stepCards.length)
    },
    next() {
      if (this.isCardStep && this.cardIndex < this.stepCards.length) this.setCard(this.cardIndex + 1)
      else this.goToStep(this.stepIndex + 1)
    },
    back() {
      if (this.isCardStep && this.cardIndex > 0) this.setCard(this.cardIndex - 1)
      else if (this.stepIndex > 0) {
        this.goToStep(this.stepIndex - 1)
        if (this.isCardStep) this.cardIndexes[this.step.id] = Math.max(0, this.stepCards.length - 1)
      }
    },
    close() {
      if (this.busy) return
      this.$emit('close', { changed: this.changed })
    },

    async decide(body, { advance = true } = {}) {
      if (this.busy || !this.meeting) return null
      this.busy = true
      try {
        const response = await $fetch(`${this.base()}/${encodeURIComponent(this.meeting.id)}/decisions`, {
          method: 'POST',
          body,
        })
        const data = response.data
        this.setView(data)
        this.changed = true
        this.$emit('changed')
        if (data.failed?.length) {
          toast.error(`${data.failed.length} could not be changed: ${data.failed.map((f) => f.key).join(', ')}`)
        }
        if (advance && this.isCardStep) this.setCard(this.cardIndex + 1)
        return data.decision
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the decision'))
        // A 409 means the task changed meanwhile: show it as it is now.
        await this.reload()
        return null
      } finally {
        this.busy = false
      }
    },
    async reload() {
      if (!this.meeting) return
      try {
        const response = await $fetch(`${this.base()}/${encodeURIComponent(this.meeting.id)}`)
        this.setView(response.data, { withOwners: true })
      } catch {
        // The next action shows the error.
      }
    },
    /** Undoes a decision; with `taskId` only that task's part (one card of a board sort). */
    async undo(decision, taskId = null) {
      if (this.busy || !decision) return
      this.busy = true
      try {
        const response = await $fetch(
          `${this.base()}/${encodeURIComponent(this.meeting.id)}/decisions/${encodeURIComponent(decision.id)}/undo`,
          { method: 'POST', body: taskId ? { taskId } : {} }
        )
        this.setView(response.data)
        this.changed = true
        this.$emit('changed')
        if (response.data.failed?.length) toast.error(response.data.failed.map((f) => f.message).join(' '))
        else toast.success('Undone')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not undo'))
        await this.reload()
      } finally {
        this.busy = false
      }
    },
    undoLast() {
      const last = this.liveDecisions[this.liveDecisions.length - 1]
      if (last) this.undo(last)
    },
    note(note) {
      if (!this.card) return
      return this.decide({
        step: this.step.id,
        action: 'note',
        taskId: this.card.id,
        note,
        expectUpdatedAt: this.card.updatedAt,
      })
    },
    change(patch) {
      if (!this.card) return
      return this.decide({
        step: this.step.id,
        action: 'change',
        taskId: this.card.id,
        patch,
        expectUpdatedAt: this.card.updatedAt,
      })
    },
    choose(option) {
      if (!option || this.busy) return
      switch (option.id) {
        case 'on_track':
        case 'not_now':
          return this.note(option.id)
        case 'backlog':
          return this.change({ status: 'backlog' })
        case 'take':
          return this.change({ assigneeIds: [option.userId] })
        case 'date':
        case 'person':
          this.picking = option.id
          return null
      }
    },
    saveDate() {
      if (this.pickDate) this.change({ dueDate: this.pickDate })
    },
    savePerson() {
      if (this.pickPerson) this.change({ assigneeIds: [this.pickPerson] })
    },
    pickNew(field, value) {
      this.newChoice = { ...this.newChoice, [field]: this.newChoice[field] === value ? null : value }
      if (field === 'start' && (value === 'later' || value === 'wontdo')) this.newChoice.who = null
    },
    saveNewCard() {
      if (this.newPatchReady) this.change(this.newPatch)
    },
    async onSortFinish({ items, reviewed }) {
      this.sortOpen = false
      // Placed but unchanged: marked as sorted, so they do not come back in the next sort.
      if (reviewed?.length) {
        $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/sort/reviewed`, {
          method: 'POST',
          body: { taskIds: reviewed },
        }).catch((err) => toast.error(apiErrorMessage(err, 'Could not mark the unchanged tasks as sorted')))
      }
      if (items?.length) {
        const sent = items.map((item) => {
          const shown = this.taskById.get(item.taskId)
          return { taskId: item.taskId, patch: item.patch, ...(shown ? { expectUpdatedAt: shown.updatedAt } : {}) }
        })
        const decision = await this.decide({ step: 'new', action: 'sort', items: sent }, { advance: false })
        if (decision) toast.success(`Sorted ${decision.items.length} new tasks`)
      }
      // The ones the board kept as they are count as decided, like "Leave as it is" on their card.
      for (const taskId of reviewed || []) {
        if (this.decided.new.has(taskId)) continue
        if (!(await this.decide({ step: 'new', action: 'note', taskId, note: 'keep' }, { advance: false }))) break
      }
      // On to the first New card still undecided (the board takes only untouched new tasks).
      const cards = this.cardsOf('new')
      const first = cards.findIndex((task) => !this.decided.new.has(task.id))
      this.cardIndexes.new = first === -1 ? cards.length : first
    },
    async onCreated(task) {
      if (!task?.id) return
      await this.decide({ step: 'missing', action: 'create', taskId: task.id }, { advance: false })
    },
    /**
     * Tasks added from the library count as created in the meeting, one decision each (each can be undone). Every
     * task is tried (one at a time, after any decision still saving); the ones that could not be logged are named.
     */
    async onLibraryAdded({ created } = {}) {
      const missed = []
      for (const task of created || []) {
        while (this.busy) await new Promise((resolve) => setTimeout(resolve, 50))
        const decision = await this.decide({ step: 'missing', action: 'create', taskId: task.id }, { advance: false })
        if (!decision) missed.push(task.key)
      }
      if (missed.length) toast.error(`Added, but not logged in this meeting: ${missed.join(', ')}`)
    },
    async finish() {
      if (this.busy || !this.meeting) return
      this.busy = true
      try {
        const response = await $fetch(`${this.base()}/${encodeURIComponent(this.meeting.id)}/end`, { method: 'POST' })
        this.setView(response.data)
        toast.success(`Meeting saved · ${this.recap.decisions} decisions · recap sent`)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not finish the meeting'))
      } finally {
        this.busy = false
      }
    },

    onKeydown(event) {
      if (this.sortOpen || this.createOpen || this.libraryOpen) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      const typing =
        target &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName || '')) &&
        target.type !== 'checkbox'
      if (event.key === 'Escape') {
        if (this.picking) this.picking = null
        else if (this.showLog && !this.wide) this.showLog = false
        else this.close()
        event.preventDefault()
        return
      }
      if (typing || this.loading || !this.meeting) return
      const key = event.key
      let handled = true
      if (key === 'ArrowRight') this.next()
      else if (key === 'ArrowLeft') this.back()
      else if ((key === 'n' || key === 'N') && !this.ended) this.createOpen = true
      else if ((key === 'z' || key === 'Z') && !this.ended) this.undoLast()
      else if (this.card && !this.ended && this.step.id === 'new' && /^[1-5]$/.test(key)) {
        this.pickNew('priority', PRIORITY_COLUMNS[Number(key) - 1].id)
      } else if (
        this.card &&
        !this.ended &&
        this.step.id === 'new' &&
        key === 'Enter' &&
        !target?.closest?.('button, a, [role="button"]')
      ) {
        this.saveNewCard()
      } else if (this.card && !this.ended && this.step.id !== 'new' && /^[1-4]$/.test(key)) {
        this.choose(this.cardOptions[Number(key) - 1])
      } else handled = false
      if (handled) event.preventDefault()
    },
  },
}
</script>
