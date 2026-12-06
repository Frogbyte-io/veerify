<template>
  <component
    :is="tag"
    :type="tag === 'button' ? 'button' : undefined"
    :class="[
      'flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left',
      interactive
        ? 'transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50'
        : '',
      stack ? 'flex-col items-stretch sm:flex-row sm:items-center' : '',
      muted ? '[&>[data-row-icon]]:opacity-60 [&>[data-row-text]]:opacity-60' : '',
    ]"
  >
    <!-- Spans only, so the row stays valid HTML when it is a button or link -->
    <span v-if="$slots.leading" data-row-icon class="flex shrink-0 self-start">
      <slot name="leading" />
    </span>
    <Icon
      v-else-if="icon"
      data-row-icon
      :name="icon"
      class="mt-0.5 h-4 w-4 shrink-0 self-start text-muted-foreground"
    />
    <span data-row-text class="block min-w-0 flex-1">
      <component :is="labelFor ? 'label' : 'span'" :for="labelFor || undefined" class="block text-sm font-medium">
        <slot name="label">{{ label }}</slot>
      </component>
      <span
        v-if="description || $slots.description"
        class="mt-0.5 block text-[13px] leading-snug text-muted-foreground"
      >
        <slot name="description">{{ description }}</slot>
      </span>
      <slot name="below" />
    </span>
    <span v-if="$slots.default" class="flex shrink-0 items-center gap-2">
      <slot />
    </span>
    <Icon
      v-else-if="interactive && chevron"
      name="lucide:chevron-right"
      class="h-4 w-4 shrink-0 text-muted-foreground"
    />
  </component>
</template>

<script>
/**
 * One row inside a `SettingsSection` panel: optional muted icon, label, description and a control
 * on the right (default slot: a Switch, Button, Badge, value...). Rows are divided by the section,
 * so a row never draws its own border. `muted` dims the text for an "off" state; `stack` puts the
 * control under the text on phones (wide controls such as a Select). `tag="button"` (or `a`,
 * `NuxtLink` with `to`) makes the whole row clickable with a hover state and a chevron. The
 * `leading` slot replaces the icon (an avatar, a step number, a colour dot).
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
    tag: { type: [String, Object], default: 'div' },
    chevron: { type: Boolean, default: true },
  },
  computed: {
    interactive() {
      // Only real controls: a button, a link, or a component such as NuxtLink
      return ['button', 'a', 'NuxtLink'].includes(this.tag) || typeof this.tag === 'object'
    },
  },
}
</script>
