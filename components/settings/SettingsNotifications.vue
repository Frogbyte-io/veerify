<template>
  <div class="space-y-6">
    <SettingsPushNotifications :push-preference-on="preferences.pushNotifications" />
    <div class="bg-card rounded-lg border">
      <div class="p-6 border-b">
        <h2 class="text-lg font-semibold">Notification Preferences</h2>
        <p class="text-sm text-muted-foreground">Configure how you receive notifications about your projects.</p>
      </div>
      <div class="p-6">
        <div v-if="isLoading" class="space-y-6">
          <Skeleton v-for="i in 5" :key="i" class="h-12 w-full" />
        </div>
        <div v-else-if="error" class="text-center py-6">
          <p class="text-sm text-destructive mb-2">Failed to load preferences</p>
          <Button variant="outline" size="sm" @click="fetchPreferences">Retry</Button>
        </div>
        <div v-else class="space-y-6">
          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Email Notifications</h3>
              <p class="text-sm text-muted-foreground">Receive email updates about subscribed feedback items</p>
            </div>
            <Switch
              :model-value="preferences.emailNotifications"
              @update:model-value="updatePreference('emailNotifications', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">In-App Notifications</h3>
              <p class="text-sm text-muted-foreground">Show notifications in the dashboard notification bell</p>
            </div>
            <Switch
              :model-value="preferences.inAppNotifications"
              @update:model-value="updatePreference('inAppNotifications', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Push Notifications</h3>
              <p class="text-sm text-muted-foreground">
                Also send in-app notifications to the devices you enabled above
              </p>
            </div>
            <Switch
              :model-value="preferences.pushNotifications"
              aria-label="Push notifications"
              data-testid="pref-push-notifications"
              @update:model-value="updatePreference('pushNotifications', $event)"
            />
          </div>

          <SidebarSeparator />

          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">Notification Types</p>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">New Feedback</h3>
              <p class="text-sm text-muted-foreground">When someone submits feedback to your projects</p>
            </div>
            <Switch
              :model-value="preferences.newFeedback"
              @update:model-value="updatePreference('newFeedback', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Status Changes</h3>
              <p class="text-sm text-muted-foreground">When a feedback item's status is updated</p>
            </div>
            <Switch
              :model-value="preferences.statusChanges"
              @update:model-value="updatePreference('statusChanges', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">New Comments</h3>
              <p class="text-sm text-muted-foreground">When someone comments on feedback in your projects</p>
            </div>
            <Switch
              :model-value="preferences.newComments"
              @update:model-value="updatePreference('newComments', $event)"
            />
          </div>

          <SidebarSeparator />

          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">Inbox</p>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Conversation Assigned</h3>
              <p class="text-sm text-muted-foreground">When an inbox conversation is assigned to you</p>
            </div>
            <Switch
              :model-value="preferences.conversationAssigned"
              @update:model-value="updatePreference('conversationAssigned', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Mentions</h3>
              <p class="text-sm text-muted-foreground">When a teammate mentions you in an inbox conversation</p>
            </div>
            <Switch
              :model-value="preferences.conversationMentions"
              @update:model-value="updatePreference('conversationMentions', $event)"
            />
          </div>

          <SidebarSeparator />

          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">Tasks</p>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Task Assigned</h3>
              <p class="text-sm text-muted-foreground">When someone assigns you a task</p>
            </div>
            <Switch
              :model-value="preferences.taskAssigned"
              data-testid="pref-task-assigned"
              @update:model-value="updatePreference('taskAssigned', $event)"
            />
          </div>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Task Mentions</h3>
              <p class="text-sm text-muted-foreground">When someone mentions you in a task or its comments</p>
            </div>
            <Switch
              :model-value="preferences.taskMentions"
              data-testid="pref-task-mentions"
              @update:model-value="updatePreference('taskMentions', $event)"
            />
          </div>

          <SidebarSeparator />

          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">Marketing</p>

          <div class="flex items-center justify-between">
            <div>
              <h3 class="font-medium">Marketing digest</h3>
              <p class="text-sm text-muted-foreground">Daily email with new mentions of your products</p>
            </div>
            <Switch
              :model-value="preferences.marketingDigest"
              data-testid="pref-marketing-digest"
              @update:model-value="updatePreference('marketingDigest', $event)"
            />
          </div>
        </div>
      </div>
    </div>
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
