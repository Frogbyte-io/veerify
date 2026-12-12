<template>
  <div class="space-y-6" data-testid="task-meeting-settings">
    <SettingsSection
      title="Weekly meeting"
      description="When the team goes through this project's tasks together. Start it from the Tasks page."
      padded
    >
      <div v-if="loading" class="space-y-3">
        <Skeleton class="h-8 w-64" />
        <Skeleton class="h-8 w-48" />
      </div>
      <div v-else-if="error" class="space-y-2 text-sm">
        <p class="text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load">Retry</Button>
      </div>
      <form v-else class="space-y-5" @submit.prevent="save">
        <p
          v-if="!isAdmin"
          class="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground"
          data-testid="task-meeting-settings-readonly"
        >
          Only project admins can change the meeting.
        </p>
        <div class="space-y-1">
          <Label for="task-meeting-name">Name</Label>
          <Input
            id="task-meeting-name"
            v-model="form.name"
            class="max-w-sm"
            maxlength="80"
            :readonly="!isAdmin || saving"
            data-testid="task-meeting-settings-name"
          />
        </div>
        <div class="flex flex-wrap gap-4">
          <div class="space-y-1">
            <Label for="task-meeting-weekday">Day</Label>
            <select
              id="task-meeting-weekday"
              v-model.number="form.weekday"
              class="h-8 rounded-md border bg-background px-2 text-sm"
              :disabled="!isAdmin || saving"
              data-testid="task-meeting-settings-weekday"
            >
              <option v-for="(day, index) in weekdays" :key="day" :value="index">{{ day }}</option>
            </select>
          </div>
          <div class="space-y-1">
            <Label for="task-meeting-time">Time</Label>
            <Input
              id="task-meeting-time"
              v-model="form.time"
              type="time"
              class="w-32"
              :readonly="!isAdmin || saving"
              data-testid="task-meeting-settings-time"
            />
          </div>
          <div class="min-w-0 space-y-1">
            <Label for="task-meeting-zone">Time zone</Label>
            <Input
              id="task-meeting-zone"
              v-model="form.timeZone"
              class="w-56"
              list="task-meeting-zones"
              :readonly="!isAdmin || saving"
              data-testid="task-meeting-settings-zone"
            />
            <datalist id="task-meeting-zones">
              <option v-for="zone in zones" :key="zone" :value="zone" />
            </datalist>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">
          The agenda covers what changed since the last meeting; “overdue” is counted in this time zone.
        </p>
        <div v-if="isAdmin" class="flex justify-end">
          <Button type="submit" :disabled="!canSave" data-testid="task-meeting-settings-save">
            <Icon v-if="saving" name="lucide:loader-circle" class="mr-2 h-4 w-4 animate-spin" />
            {{ configured ? 'Save' : 'Set up meeting' }}
          </Button>
        </div>
      </form>
    </SettingsSection>
    <SettingsSection title="History" description="Past meetings with their decisions and recaps." padded>
      <NuxtLink
        :to="{ path: '/tasks/meetings', query: { project: projectId } }"
        class="text-sm text-primary hover:underline"
        data-testid="task-meeting-settings-history"
      >
        Open meeting history
      </NuxtLink>
    </SettingsSection>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { MEETING_WEEKDAYS } from '~/lib/task-meeting'
import { browserTimeZone } from '~/lib/task-time-zone'

/** Tasks settings → Meeting (Stage 12H): the weekly meeting's name, day, time and time zone. */
export default {
  name: 'TaskMeetingSettings',
  props: {
    projectId: { type: String, required: true },
    isAdmin: { type: Boolean, default: false },
  },
  data() {
    return {
      loading: true,
      error: null,
      saving: false,
      saved: null,
      configured: false,
      form: { name: '', weekday: 1, time: '09:00', timeZone: 'UTC' },
      weekdays: MEETING_WEEKDAYS,
    }
  },
  computed: {
    zones() {
      try {
        return Intl.supportedValuesOf('timeZone')
      } catch {
        return []
      }
    },
    changed() {
      const s = this.saved
      if (!s || !this.configured) return true
      return ['name', 'weekday', 'time', 'timeZone'].some((key) => this.form[key] !== s[key])
    },
    canSave() {
      return (
        this.isAdmin && !this.saving && this.changed && this.form.name.trim() && /^\d{2}:\d{2}$/.test(this.form.time)
      )
    },
  },
  watch: {
    projectId() {
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.loading = true
      this.error = null
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/meeting`)
        const settings = response.data.settings
        this.configured = settings.configured
        this.saved = { ...settings }
        this.form = {
          name: settings.name,
          weekday: settings.weekday,
          time: settings.time,
          // A meeting not set up yet starts in the admin's own zone.
          timeZone: settings.configured ? settings.timeZone : browserTimeZone() || settings.timeZone,
        }
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the meeting')
      } finally {
        this.loading = false
      }
    },
    async save() {
      if (!this.canSave) return
      this.saving = true
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/meeting`, {
          method: 'PUT',
          body: { ...this.form, name: this.form.name.trim() },
        })
        this.saved = { ...response.data }
        this.configured = true
        this.form = {
          name: response.data.name,
          weekday: response.data.weekday,
          time: response.data.time,
          timeZone: response.data.timeZone,
        }
        toast.success('Meeting saved')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the meeting'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
