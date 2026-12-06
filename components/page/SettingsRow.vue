<template>
  <component
    :is="tag"
    :class="[
      'flex min-w-0 items-center gap-3 px-4 py-3',
      stack ? 'flex-col items-stretch sm:flex-row sm:items-center' : '',
      muted ? '[&>[data-row-text]]:opacity-60 [&>[data-row-icon]]:opacity-60' : '',
    ]"
  >
    <Icon v-if="icon" data-row-icon :name="icon" class="h-4 w-4 shrink-0 self-start text-muted-foreground mt-0.5" />
    <div data-row-text class="min-w-0 flex-1">
      <component :is="labelFor ? 'label' : 'p'" :for="labelFor || undefined" class="block text-sm font-medium">
        <slot name="label">{{ label }}</slot>
      </component>
      <p v-if="description || $slots.description" class="mt-0.5 text-[13px] leading-snug text-muted-foreground">
        <slot name="description">{{ description }}</slot>
      </p>
      <slot name="below" />
    </div>
    <div v-if="$slots.default" class="flex shrink-0 items-center gap-2">
      <slot />
    </div>
  </component>
</template>

<script>
/**
 * One row inside a `SettingsSection` panel: optional muted icon, label, description and a control
 * on the right (default slot: a Switch, Button, Badge, value...). Rows are divided by the section,
 * so a row never draws its own border. `muted` dims the text for an "off" state; `stack` puts the
 * control under the text on phones (wide controls such as a Select).
 */
export default {
  name: 'SettingsRow',
  props: {
    label: { type: String, default: '' },
    description: { type: String, default: '' },
    icon: { type: String, default: '' },
    labelFor: { type: String, default: '' },
    muted: { type: Boolean, default: false },
    stack: { type: Boolean, default: false },
    tag: { type: String, default: 'div' },
  },
}
</script>
