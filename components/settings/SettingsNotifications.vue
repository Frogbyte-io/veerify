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
        <SettingsRow label="Email Notifications" description="Receive email updates about subscribed feedback items">
          <Switch
            :model-value="preferences.emailNotifications"
            @update:model-value="updatePreference('emailNotifications', $event)"
          />
        </SettingsRow>
        <SettingsRow label="In-App Notifications" description="Show notifications in the dashboard notification bell">
          <Switch
            :model-value="preferences.inAppNotifications"
            @update:model-value="updatePreference('inAppNotifications', $event)"
          />
        </SettingsRow>
        <SettingsRow
          label="Push Notifications"
          description="Also send in-app notifications to the devices you enabled above"
        >
          <Switch
            :model-value="preferences.pushNotifications"
            aria-label="Push notifications"
            data-testid="pref-push-notifications"
            @update:model-value="updatePreference('pushNotifications', $event)"
          />
        </SettingsRow>
        <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Notification Types</p>
        <SettingsRow label="New Feedback" description="When someone submits feedback to your projects">
          <Switch
            :model-value="preferences.newFeedback"
            @update:model-value="updatePreference('newFeedback', $event)"
          />
        </SettingsRow>
        <SettingsRow label="Status Changes" description="When a feedback item's status is updated">
          <Switch
            :model-value="preferences.statusChanges"
            @update:model-value="updatePreference('statusChanges', $event)"
          />
        </SettingsRow>
        <SettingsRow label="New Comments" description="When someone comments on feedback in your projects">
          <Switch
            :model-value="preferences.newComments"
            @update:model-value="updatePreference('newComments', $event)"
          />
        </SettingsRow>
        <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Inbox</p>
        <SettingsRow label="Conversation Assigned" description="When an inbox conversation is assigned to you">
          <Switch
            :model-value="preferences.conversationAssigned"
            @update:model-value="updatePreference('conversationAssigned', $event)"
          />
        </SettingsRow>
        <SettingsRow label="Mentions" description="When a teammate mentions you in an inbox conversation">
          <Switch
            :model-value="preferences.conversationMentions"
            @update:model-value="updatePreference('conversationMentions', $event)"
          />
        </SettingsRow>
        <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Tasks</p>
        <SettingsRow label="Task Assigned" description="When someone assigns you a task">
          <Switch
            :model-value="preferences.taskAssigned"
            aria-label="Task assignment notifications"
            data-testid="pref-task-assigned"
            @update:model-value="updatePreference('taskAssigned', $event)"
          />
        </SettingsRow>
        <SettingsRow label="Task Mentions" description="When someone mentions you in a task or its comments">
          <Switch
            :model-value="preferences.taskMentions"
            data-testid="pref-task-mentions"
            @update:model-value="updatePreference('taskMentions', $event)"
          />
        </SettingsRow>
        <p class="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">Marketing</p>
        <SettingsRow label="Marketing digest" description="Daily email with new mentions of your products">
          <Switch
            :model-value="preferences.marketingDigest"
            data-testid="pref-marketing-digest"
            @update:model-value="updatePreference('marketingDigest', $event)"
          />
        </SettingsRow>
      </div>
    </SettingsSection>
  </div>
</template>

<script>
export default {
  name: 'SettingsNotifications',
  data() {
    return {
      isLoading: true,
      error: false,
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
        marketingDigest: true,
      },
    }
  },
  methods: {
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
  mounted() {
    this.fetchPreferences()
  },
}
</script>
