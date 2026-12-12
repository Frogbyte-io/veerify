<template>
  <PageContainer width="narrow" data-testid="meetings-page">
    <PageHeader
      title="Meetings"
      description="Past weekly meetings with their decisions and recaps"
      :back-to="projectTasksLocation"
      back-label="Back to tasks"
    />

    <div v-if="isLoading" class="space-y-3">
      <Skeleton v-for="n in 3" :key="n" class="h-16 w-full" />
    </div>

    <TaskProjectGate v-else-if="gate || error" :state="gate" :error="error" :is-admin="isAdmin" @retry="bootstrap()" />

    <div v-else class="space-y-3">
      <p v-if="!meetings.length" class="text-sm text-muted-foreground" data-testid="meetings-empty">
        No meetings yet. Start one from the Meeting card on the Tasks page.
      </p>
      <div
        v-for="meeting in meetings"
        :id="`meeting-${meeting.id}`"
        :key="meeting.id"
        class="rounded-xl border bg-card"
        :data-testid="`meeting-row-${meeting.id}`"
      >
        <button
          type="button"
          class="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left"
          :aria-expanded="expanded === meeting.id"
          @click="expanded = expanded === meeting.id ? null : meeting.id"
        >
          <Icon
            name="lucide:chevron-right"
            class="h-4 w-4 shrink-0 transition-transform"
            :class="expanded === meeting.id ? 'rotate-90' : ''"
          />
          <span class="min-w-0 flex-1">
            <span class="block truncate font-medium">{{ meeting.name }}</span>
            <span class="text-xs text-muted-foreground">
              {{ date(meeting.startedAt) }} · {{ meeting.recap.minutes }} min ·
              {{ meeting.recap.decisions === 1 ? '1 decision' : `${meeting.recap.decisions} decisions` }} ·
              {{ meeting.recap.wins === 1 ? '1 win' : `${meeting.recap.wins} wins` }}
              <template v-if="meeting.startedBy"> · started by {{ meeting.startedBy.name }}</template>
            </span>
          </span>
          <Badge v-if="!meeting.endedAt" variant="info">Under way</Badge>
        </button>
        <div v-if="expanded === meeting.id" class="border-t px-4 py-3" data-testid="meeting-recap">
          <p v-if="!meeting.recap.groups.length" class="text-sm text-muted-foreground">No decisions.</p>
          <div v-else class="grid gap-3 sm:grid-cols-2">
            <div v-for="group in meeting.recap.groups" :key="group.who || 'team'" class="space-y-1">
              <b class="text-sm">{{ group.name }}</b>
              <ul class="list-disc space-y-0.5 pl-4 text-sm text-foreground/80">
                <li v-for="(line, index) in group.lines" :key="index">{{ line }}</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
      <Button v-if="nextBefore" variant="outline" size="sm" :disabled="loadingMore" @click="loadMore">
        Older meetings
      </Button>
    </div>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import tasksPageMixin from '~/lib/tasks-page-mixin'

/** A project's past meetings (Stage 12H) with each recap; `?meeting=<id>` opens one. */
export default {
  name: 'TaskMeetingsPage',
  mixins: [tasksPageMixin],
  data() {
    return { bootstrapOnProjectQuery: true, meetings: [], nextBefore: null, expanded: null, loadingMore: false }
  },
  created() {
    useHead({ title: 'Meetings' })
  },
  methods: {
    date(value) {
      return new Date(value).toLocaleString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    },
    async loadTasksData() {
      const projectId = this.project.id
      const response = await $fetch(this.tasksApi('/meetings'))
      if (this.project?.id !== projectId) return
      this.meetings = response.data.meetings
      this.nextBefore = response.data.nextBefore
      const wanted = typeof this.$route.query.meeting === 'string' ? this.$route.query.meeting : ''
      this.expanded = this.meetings.some((m) => m.id === wanted) ? wanted : (this.meetings[0]?.id ?? null)
      if (wanted && this.expanded === wanted) {
        this.$nextTick(() => document.getElementById(`meeting-${wanted}`)?.scrollIntoView({ block: 'start' }))
      }
    },
    resetForProjectQuery() {
      this.meetings = []
      this.nextBefore = null
      this.expanded = null
    },
    async loadMore() {
      if (!this.nextBefore) return
      this.loadingMore = true
      try {
        const response = await $fetch(this.tasksApi('/meetings'), { query: { before: this.nextBefore } })
        this.meetings = [...this.meetings, ...response.data.meetings]
        this.nextBefore = response.data.nextBefore
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not load older meetings'))
      } finally {
        this.loadingMore = false
      }
    },
  },
}
</script>
