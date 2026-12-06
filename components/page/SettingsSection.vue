<template>
  <section
    :class="['grid min-w-0 gap-3', layout === 'columns' ? 'lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-8' : '']"
    :aria-labelledby="title ? headingId : undefined"
  >
    <div v-if="title || $slots.title || $slots.actions" class="flex min-w-0 items-start justify-between gap-3">
      <div class="min-w-0">
        <h2
          v-if="title || $slots.title"
          :id="headingId"
          class="flex items-center gap-2 text-[15px] leading-6 font-semibold text-foreground"
        >
          <Icon v-if="icon" :name="icon" class="h-4 w-4 shrink-0 text-muted-foreground" />
          <slot name="title">{{ title }}</slot>
        </h2>
        <p v-if="description || $slots.description" class="mt-0.5 max-w-prose text-[13px] text-muted-foreground">
          <slot name="description">{{ description }}</slot>
        </p>
      </div>
      <div v-if="$slots.actions" class="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <slot name="actions" />
      </div>
    </div>

    <!-- One surface per section: rows inside are divided by hairlines, never wrapped in their own cards -->
    <div
      v-if="!bare"
      :class="[
        'min-w-0 overflow-hidden rounded-lg border bg-card text-card-foreground',
        tone === 'danger' ? 'border-destructive/40' : '',
        tone === 'warning' ? 'border-warning/40' : '',
      ]"
    >
      <!-- Rows are divided by hairlines; a padded body is free-form, so it is not -->
      <div :class="padded ? 'p-4' : 'divide-y'">
        <slot />
      </div>
      <div
        v-if="$slots.footer"
        :class="[
          'flex flex-wrap items-center gap-2 border-t bg-muted/40 px-4 py-2.5',
          footerAlign === 'between' ? 'justify-between' : 'justify-end',
        ]"
      >
        <slot name="footer" />
      </div>
    </div>
    <div v-else class="min-w-0">
      <slot />
    </div>
  </section>
</template>

<script>
/**
 * A settings (or any form-like) section: a heading and description, then a single panel.
 * Put `SettingsRow`s inside for toggle/value rows (they get hairline dividers), or pass `padded`
 * for a free-form body such as a form built from `Field`s. `bare` drops the panel for content
 * that brings its own surface (a `Table`, an empty state). `layout="columns"` puts the heading in
 * a left column on desktop. Never nest a `Card` inside a section.
 */
export default {
  name: 'SettingsSection',
  props: {
    title: { type: String, default: '' },
    description: { type: String, default: '' },
    padded: { type: Boolean, default: false },
    bare: { type: Boolean, default: false },
    icon: { type: String, default: '' },
    tone: { type: String, default: 'default', validator: (value) => ['default', 'danger', 'warning'].includes(value) },
    footerAlign: { type: String, default: 'end', validator: (value) => ['end', 'between'].includes(value) },
    layout: { type: String, default: 'stacked', validator: (value) => ['stacked', 'columns'].includes(value) },
  },
  computed: {
    // Derived from the title (not a counter) so SSR and the client agree
    headingId() {
      return `section-${(this.title || 'untitled')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}`
    },
  },
}
</script>
