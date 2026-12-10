<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        variant="outline"
        size="sm"
        class="w-32 justify-between font-normal"
        :disabled="disabled"
        :aria-label="`Send ${label} to: ${summary}`"
        :data-testid="`pref-channels-${preference}`"
      >
        <span class="truncate">{{ summary }}</span>
        <Icon name="lucide:chevron-down" class="h-3.5 w-3.5 shrink-0 opacity-60" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-44">
      <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">Also send to</DropdownMenuLabel>
      <DropdownMenuCheckboxItem
        v-for="channel in channels"
        :key="channel.key"
        :model-value="isOn(channel.key)"
        :data-testid="`pref-channel-${preference}-${channel.key}`"
        @select.prevent="toggle(channel.key)"
      >
        {{ channel.label }}
      </DropdownMenuCheckboxItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script>
import { NOTIFICATION_CHANNELS, channelPreferenceKey, channelsOf, prefersChannelFor } from '~/lib/notification-channels'

/**
 * "Send to" menu of one notification row: a checkbox per channel the row offers (`lib/notification-channels.ts`).
 * Emits `update` with the stored key (`taskAssignedEmail`) and value, like the row's switch.
 */
export default {
  name: 'SettingsNotificationChannels',
  props: {
    preference: { type: String, required: true },
    preferences: { type: Object, required: true },
    label: { type: String, default: 'notifications' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update'],
  computed: {
    channels() {
      const offered = channelsOf(this.preference)
      return NOTIFICATION_CHANNELS.filter((channel) => offered.includes(channel.key))
    },
    summary() {
      const on = this.channels.filter((channel) => this.isOn(channel.key)).map((channel) => channel.label)
      return on.length ? on.join(', ') : 'In-app only'
    },
  },
  methods: {
    isOn(channel) {
      return prefersChannelFor(this.preferences, this.preference, channel)
    },
    toggle(channel) {
      this.$emit('update', channelPreferenceKey(this.preference, channel), !this.isOn(channel))
    },
  },
}
</script>
