<template>
  <div class="space-y-6">
    <SettingsPushNotifications :push-preference-on="preferences.pushNotifications" />
    <SettingsSection
      title="Notification Preferences"
      description="Configure how you receive notifications about your projects."
    >
      <div v-if="isLoading" class="divide-y">
        <div v-for="i in 5" :key="i" class="flex items-center justify-between gap-3 px-4 py-3">
          <div class="space-y-1.5">
            <Skeleton class="h-4 w-36" />
            <Skeleton class="h-3 w-64" />
          </div>
          <Skeleton class="h-5 w-9 rounded-full" />
        </div>
      </div>
      <div v-else-if="error" class="px-4 py-6 text-center">
        <p class="mb-2 text-sm text-destructive">Failed to load preferences</p>
        <Button variant="outline" size="sm" @click="fetchPreferences">Retry</Button>
      </div>
      <div v-else class="divide-y">
        <SettingsRow
          label="Email Notifications"
          description="Allow notification emails. Choose which notifications are emailed in each row's menu below"
        >
          <Switch
            :model-value="preferences.emailNotifications"
            aria-label="Email notifications"
            data-testid="pref-email-notifications"
            @update:model-value="updatePreference('emailNotifications', $event)"
          />
        </SettingsRow>
        <SettingsNotificationEmail v-if="showEmailAddress" />
        <SettingsRow label="In-App Notifications" description="Show notifications in the dashboard notification bell">
          <Switch
            :model-value="preferences.inAppNotifications"
            @update:model-value="updatePreference('inAppNotifications', $event)"
          />
        </SettingsRow>
        <SettingsRow
          label="Push Notifications"
          description="Allow push to the devices you enabled above. Choose which notifications are pushed in each row's menu below"
        >
          <Switch
            :model-value="preferences.pushNotifications"
            aria-label="Push notifications"
            data-testid="pref-push-notifications"
            @update:model-value="updatePreference('pushNotifications', $event)"
          />
        </SettingsRow>
        <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Notification Types</p>
        <template v-if="showsGroup('feedbackEnabled')">
          <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Feedback</p>
          <SettingsRow label="New Feedback" description="When someone submits feedback to your projects" stack>
            <SettingsNotificationChannels
              preference="newFeedback"
              label="new feedback"
              :preferences="preferences"
              :disabled="!preferences.newFeedback"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.newFeedback"
              @update:model-value="updatePreference('newFeedback', $event)"
            />
          </SettingsRow>
          <SettingsRow label="Status Changes" description="When a feedback item's status is updated" stack>
            <SettingsNotificationChannels
              preference="statusChanges"
              label="status changes"
              :preferences="preferences"
              :disabled="!preferences.statusChanges"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.statusChanges"
              @update:model-value="updatePreference('statusChanges', $event)"
            />
          </SettingsRow>
          <SettingsRow label="New Comments" description="When someone comments on feedback in your projects" stack>
            <SettingsNotificationChannels
              preference="newComments"
              label="new comments"
              :preferences="preferences"
              :disabled="!preferences.newComments"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.newComments"
              @update:model-value="updatePreference('newComments', $event)"
            />
          </SettingsRow>
        </template>
        <template v-if="showsGroup('supportEnabled')">
          <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Inbox</p>
          <SettingsRow label="Conversation Assigned" description="When an inbox conversation is assigned to you" stack>
            <SettingsNotificationChannels
              preference="conversationAssigned"
              label="conversation assignments"
              :preferences="preferences"
              :disabled="!preferences.conversationAssigned"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.conversationAssigned"
              @update:model-value="updatePreference('conversationAssigned', $event)"
            />
          </SettingsRow>
          <SettingsRow label="Mentions" description="When a teammate mentions you in an inbox conversation" stack>
            <SettingsNotificationChannels
              preference="conversationMentions"
              label="inbox mentions"
              :preferences="preferences"
              :disabled="!preferences.conversationMentions"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.conversationMentions"
              @update:model-value="updatePreference('conversationMentions', $event)"
            />
          </SettingsRow>
        </template>
        <template v-if="showsGroup('tasksEnabled')">
          <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Tasks</p>
          <SettingsRow label="Task Assigned" description="When someone assigns you a task" stack>
            <SettingsNotificationChannels
              preference="taskAssigned"
              label="task assignments"
              :preferences="preferences"
              :disabled="!preferences.taskAssigned"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.taskAssigned"
              aria-label="Task assignment notifications"
              data-testid="pref-task-assigned"
              @update:model-value="updatePreference('taskAssigned', $event)"
            />
          </SettingsRow>
          <SettingsRow label="Task Mentions" description="When someone mentions you in a task or its comments" stack>
            <SettingsNotificationChannels
              preference="taskMentions"
              label="task mentions"
              :preferences="preferences"
              :disabled="!preferences.taskMentions"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.taskMentions"
              data-testid="pref-task-mentions"
              @update:model-value="updatePreference('taskMentions', $event)"
            />
          </SettingsRow>
          <SettingsRow label="Tasks you follow" description="Status changes, comments and assignee changes" stack>
            <SettingsNotificationChannels
              preference="taskFollowing"
              label="followed task updates"
              :preferences="preferences"
              :disabled="!preferences.taskFollowing"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.taskFollowing"
              data-testid="pref-task-following"
              @update:model-value="updatePreference('taskFollowing', $event)"
            />
          </SettingsRow>
          <SettingsRow
            label="Due-date reminders"
            description="On the due date of tasks assigned to you, unassigned tasks you follow and your personal tasks"
            stack
          >
            <template #below>
              <span class="mt-0.5 block text-xs text-muted-foreground" data-testid="pref-task-reminder-zone">
                Time zone: {{ reminderTimeZone }}
              </span>
            </template>
            <select
              :value="preferences.taskReminderHour"
              :disabled="!preferences.taskDueReminders"
              aria-label="Reminder time"
              class="h-9 rounded-md border border-input bg-background px-2 text-sm"
              data-testid="pref-task-reminder-hour"
              @change="updatePreference('taskReminderHour', Number($event.target.value))"
            >
              <option v-for="hour in reminderHours" :key="hour.value" :value="hour.value">{{ hour.label }}</option>
            </select>
            <SettingsNotificationChannels
              preference="taskDueReminders"
              label="due-date reminders"
              :preferences="preferences"
              :disabled="!preferences.taskDueReminders"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.taskDueReminders"
              data-testid="pref-task-due-reminders"
              @update:model-value="updatePreference('taskDueReminders', $event)"
            />
          </SettingsRow>
          <SettingsRow
            label="GitHub sync"
            description="GitHub issues imported as tasks for you, and conflicts between your tasks and their issues"
            stack
          >
            <SettingsNotificationChannels
              preference="githubSync"
              label="GitHub sync"
              :preferences="preferences"
              :disabled="!preferences.githubSync"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.githubSync"
              aria-label="GitHub sync notifications"
              data-testid="pref-github-sync"
              @update:model-value="updatePreference('githubSync', $event)"
            />
          </SettingsRow>
          <SettingsRow
            label="Plan suggestions"
            description="An agent or a teammate proposed plan changes in a project you administer"
            stack
          >
            <SettingsNotificationChannels
              preference="taskPlanSuggestions"
              label="plan suggestions"
              :preferences="preferences"
              :disabled="!preferences.taskPlanSuggestions"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.taskPlanSuggestions"
              aria-label="Plan suggestion notifications"
              data-testid="pref-task-plan-suggestions"
              @update:model-value="updatePreference('taskPlanSuggestions', $event)"
            />
          </SettingsRow>
        </template>
        <template v-if="showsGroup('ordersEnabled')">
          <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Orders</p>
          <SettingsRow
            label="Parcels"
            description="Something you asked for or ordered is ready to pick up, delivered or delayed by a problem"
            stack
          >
            <SettingsNotificationChannels
              preference="orderUpdates"
              label="parcels"
              :preferences="preferences"
              :disabled="!preferences.orderUpdates"
              @update="updatePreference"
            />
            <Switch
              :model-value="preferences.orderUpdates"
              aria-label="Parcel notifications"
              data-testid="pref-order-updates"
              @update:model-value="updatePreference('orderUpdates', $event)"
            />
          </SettingsRow>
        </template>
        <template v-if="showsGroup('marketingEnabled')">
          <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Marketing</p>
          <SettingsRow
            label="Marketing digest"
            description="Daily email with new mentions of your products, and what to do next on Mondays"
          >
            <Switch
              :model-value="preferences.marketingDigest"
              data-testid="pref-marketing-digest"
              @update:model-value="updatePreference('marketingDigest', $event)"
            />
          </SettingsRow>
        </template>
        <div
          v-if="hiddenGroups.length && !showAllGroups"
          class="flex items-center justify-between gap-3 px-4 py-3 text-sm text-muted-foreground"
          data-testid="notification-hidden-groups"
        >
          <span>Not used in your projects: {{ hiddenGroups.join(', ') }}</span>
          <Button variant="ghost" size="sm" @click="showAllGroups = true">Show all</Button>
        </div>
      </div>
    </SettingsSection>
  </div>
</template>

<script>
import { rememberReminderTimeZone } from '~/lib/task-time-zone'
import { anyEmailChosen, channelPreferenceDefaults } from '~/lib/notification-channels'
import { loadActiveProject } from '~/lib/active-project'

// Notification groups by the tool that sends them (GitHub sync belongs to Tasks)
const GROUPS = [
  { key: 'feedbackEnabled', label: 'Feedback' },
  { key: 'supportEnabled', label: 'Inbox' },
  { key: 'tasksEnabled', label: 'Tasks' },
  { key: 'marketingEnabled', label: 'Marketing' },
]

export default {
  name: 'SettingsNotifications',
  data() {
    return {
      isLoading: true,
      error: false,
      // Tools on in any project of the active workspace; null (unknown) shows every group
      toolsInUse: null,
      showAllGroups: false,
      isSaving: false,
      preferences: {
        emailNotifications: true,
        inAppNotifications: true,
        pushNotifications: true,
        newFeedback: true,
        statusChanges: true,
        newComments: true,
        conversationAssigned: true,
        conversationMentions: true,
        taskAssigned: true,
        taskMentions: true,
        taskFollowing: true,
        taskDueReminders: true,
        githubSync: true,
        taskPlanSuggestions: true,
        orderUpdates: true,
        taskReminderHour: 9,
        taskReminderTimeZone: null,
        marketingDigest: true,
        ...channelPreferenceDefaults(),
      },
      reminderHours: Array.from({ length: 24 }, (_, hour) => ({
        value: hour,
        label: `${String(hour).padStart(2, '0')}:00`,
      })),
    }
  },
  computed: {
    hiddenGroups() {
      if (!this.toolsInUse) return []
      return GROUPS.filter((group) => !this.toolsInUse[group.key]).map((group) => group.label)
    },
    /** The address field shows while email is on and at least one row sends email. */
    showEmailAddress() {
      return this.preferences.emailNotifications !== false && anyEmailChosen(this.preferences)
    },
    /** The zone reminders use: the one saved (this browser's is saved on load), else UTC. */
    reminderTimeZone() {
      return this.preferences.taskReminderTimeZone || 'UTC'
    },
  },
  methods: {
    showsGroup(key) {
      return this.showAllGroups || !this.toolsInUse || this.toolsInUse[key] === true
    },
    // Groups of tools no project in the workspace uses start collapsed; nothing is hidden when this fails.
    async loadToolsInUse() {
      try {
        const context = await loadActiveProject()
        // No workspace yet: nothing to go by, so show every group
        if (!context) return
        const projects = context?.projects?.length ? context.projects : [{ modules: context?.modules }]
        this.toolsInUse = Object.fromEntries(
          GROUPS.map((group) => [group.key, projects.some((p) => p?.modules?.[group.key] === true)])
        )
      } catch {
        this.toolsInUse = null
      }
    },
    async fetchPreferences() {
      this.isLoading = true
      this.error = false
      try {
        const res = await $fetch('/api/notifications/preferences')
        if (res.success) {
          this.preferences = { ...this.preferences, ...res.data }
        }
      } catch {
        this.error = true
      } finally {
        this.isLoading = false
      }
    },
    async updatePreference(key, value) {
      const previous = this.preferences[key]
      this.preferences[key] = value
      try {
        await $fetch('/api/notifications/preferences', {
          method: 'PUT',
          body: { [key]: value },
        })
      } catch {
        // Revert on failure
        this.preferences[key] = previous
      }
    },
  },
  async mounted() {
    this.loadToolsInUse()
    // Saved first, so the preferences read next already carry it.
    await rememberReminderTimeZone()
    this.fetchPreferences()
  },
}
</script>
