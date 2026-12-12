<template>
  <div :data-testid="testid">
    <div
      ref="body"
      :class="['relative', !expanded && 'overflow-hidden']"
      :style="expanded ? undefined : { maxHeight: `${lines * LINE_REM}rem` }"
    >
      <slot />
      <!-- Fades the last clamped line so the cut reads as "more below". -->
      <div
        v-if="overflowing && !expanded"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-background to-transparent"
        aria-hidden="true"
      />
    </div>
    <button
      v-if="overflowing || expanded"
      type="button"
      class="mt-1 text-xs font-medium text-primary hover:underline focus-visible:underline focus-visible:outline-none"
      :aria-expanded="expanded ? 'true' : 'false'"
      :data-testid="`${testid}-more`"
      @click="expanded = !expanded"
    >
      {{ expanded ? 'Show less' : 'Show more' }}
    </button>
  </div>
</template>

<script>
/** One line of task markdown (`TaskMentionText`: 14px at line-height 1.6), in rem. */
const LINE_REM = 0.875 * 1.6

/**
 * Task text clamped to a few lines, with Show more / Show less when it is longer (Stage 12A panel layout): the
 * description stays visible at the top of the task without pushing everything else below the fold. `resetKey` (the
 * task id) collapses it again when another task shows.
 */
export default {
  name: 'TaskDescriptionClamp',
  props: {
    lines: { type: Number, default: 6 },
    resetKey: { type: String, default: '' },
    testid: { type: String, default: 'task-description-clamp' },
  },
  data() {
    return { LINE_REM, expanded: false, overflowing: false }
  },
  watch: {
    resetKey() {
      this.expanded = false
      this.$nextTick(() => this.measure())
    },
    expanded() {
      this.$nextTick(() => this.measure())
    },
  },
  mounted() {
    this.measure()
    if (typeof ResizeObserver === 'function' && this.$refs.body) {
      this.observer = new ResizeObserver(() => this.measure())
      this.observer.observe(this.$refs.body)
      // The content changing height (images loading, another description) is seen through its first child.
      if (this.$refs.body.firstElementChild) this.observer.observe(this.$refs.body.firstElementChild)
    }
  },
  updated() {
    this.measure()
  },
  beforeUnmount() {
    this.observer?.disconnect()
  },
  methods: {
    measure() {
      const body = this.$refs.body
      if (!body || this.expanded) return
      const overflowing = body.scrollHeight > body.clientHeight + 1
      if (overflowing !== this.overflowing) this.overflowing = overflowing
    },
  },
}
</script>
