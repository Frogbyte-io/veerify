<template>
  <div
    class="relative"
    data-testid="task-pull-refresh"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="reset"
  >
    <div
      v-if="distance > 0 || refreshing"
      class="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center"
      :style="{ transform: `translateY(${refreshing ? commitAt / 2 : distance / 2}px)` }"
      role="status"
      :aria-label="refreshing ? 'Refreshing' : 'Pull to refresh'"
      data-testid="task-pull-indicator"
    >
      <span class="flex h-8 w-8 items-center justify-center rounded-full border bg-background">
        <Icon
          name="lucide:refresh-cw"
          class="h-4 w-4 text-muted-foreground"
          :class="{ 'animate-spin motion-reduce:animate-none': refreshing }"
          :style="refreshing || reducedMotion ? undefined : { transform: `rotate(${distance * 4}deg)` }"
        />
      </span>
    </div>
    <div
      class="flex min-w-0 flex-col gap-4"
      :class="{ 'transition-transform duration-200': settling && !reducedMotion }"
      :style="
        distance > 0
          ? { transform: `translateY(${distance}px)` }
          : refreshing
            ? { transform: `translateY(${commitAt / 2 + 40}px)` }
            : undefined
      "
    >
      <slot />
    </div>
  </div>
</template>

<script>
import {
  prefersReducedMotion,
  pullCommits,
  pullDistance,
  PULL_COMMIT_PX,
  swipeAxis,
  TASK_DRAG_START,
} from '~/lib/task-gestures'

/**
 * Pull to refresh on phones: a downward pull that starts with the page scrolled to the top runs `refresh()` (a
 * function returning a promise) once it passes 64 px. Touch only; a horizontal swipe (rows, board columns) or a
 * pull that starts lower on the page is left alone.
 */
export default {
  name: 'TaskPullRefresh',
  props: {
    refresh: { type: Function, required: true },
    disabled: { type: Boolean, default: false },
  },
  data() {
    return {
      touch: null,
      distance: 0,
      refreshing: false,
      settling: false,
      reducedMotion: false,
      commitAt: PULL_COMMIT_PX,
      previousOverscroll: '',
    }
  },
  mounted() {
    // A board card being dragged down is a drag, not a pull.
    window.addEventListener(TASK_DRAG_START, this.reset)
    this.reducedMotion = prefersReducedMotion()
    // The browser's own pull-to-refresh (a full reload) would fire on the same gesture.
    this.previousOverscroll = document.documentElement.style.overscrollBehaviorY
    document.documentElement.style.overscrollBehaviorY = 'contain'
  },
  beforeUnmount() {
    window.removeEventListener(TASK_DRAG_START, this.reset)
    document.removeEventListener('touchstart', this.onOtherTouch, { capture: true })
    document.documentElement.style.overscrollBehaviorY = this.previousOverscroll || ''
  },
  methods: {
    onTouchStart(event) {
      // A second finger ends a pull in progress.
      if (event.touches.length !== 1) {
        if (this.touch) this.reset()
        return
      }
      if (this.disabled || this.refreshing || window.scrollY > 0) return
      const point = event.touches[0]
      this.touch = { x: point.clientX, y: point.clientY, axis: null }
      this.settling = false
      // A second finger anywhere on the page (the header too, outside this wrapper) ends the pull.
      document.addEventListener('touchstart', this.onOtherTouch, { capture: true, passive: true })
    },
    onTouchMove(event) {
      if (!this.touch) return
      const point = event.touches[0]
      const dx = point.clientX - this.touch.x
      const dy = point.clientY - this.touch.y
      if (!this.touch.axis) this.touch.axis = swipeAxis(dx, dy)
      if (this.touch.axis === 'x' || (this.touch.axis === 'y' && dy < 0) || window.scrollY > 0) {
        this.reset()
        return
      }
      if (this.touch.axis === 'y') this.distance = pullDistance(dy)
    },
    async onTouchEnd(event) {
      // Another finger is still down: not a one-finger pull.
      if (event?.touches?.length) {
        this.reset()
        return
      }
      const commit = Boolean(this.touch) && pullCommits(this.distance)
      document.removeEventListener('touchstart', this.onOtherTouch, { capture: true })
      this.touch = null
      this.settling = true
      this.distance = 0
      if (!commit) return
      this.refreshing = true
      try {
        await this.refresh()
      } finally {
        this.refreshing = false
      }
    },
    onOtherTouch(event) {
      if (this.touch && event.touches.length > 1) this.reset()
    },
    reset() {
      document.removeEventListener('touchstart', this.onOtherTouch, { capture: true })
      this.touch = null
      this.settling = true
      this.distance = 0
    },
  },
}
</script>
