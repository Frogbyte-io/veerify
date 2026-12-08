<template>
  <div class="space-y-2" data-testid="task-repeat">
    <span class="text-xs text-muted-foreground">Repeat</span>
    <select
      :value="rule ? rule.freq : ''"
      :class="selectClass"
      :disabled="disabled"
      aria-label="Repeat"
      data-testid="task-repeat-freq"
      @change="setFreq($event.target.value)"
    >
      <option value="">Does not repeat</option>
      <option value="daily">Daily</option>
      <option value="weekly">Weekly</option>
      <option value="monthly">Monthly</option>
    </select>
    <template v-if="rule">
      <label class="flex items-center gap-2 text-xs text-muted-foreground">
        Every
        <input
          type="number"
          min="1"
          :max="intervalMax"
          :value="rule.interval"
          :disabled="disabled"
          class="h-8 w-16 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          data-testid="task-repeat-interval"
          @change="setInterval($event.target.value)"
        />
        {{ unit }}
      </label>
      <div v-if="rule.freq === 'weekly'" class="flex flex-wrap gap-1">
        <button
          v-for="day in weekdays"
          :key="day.value"
          type="button"
          :disabled="disabled"
          :aria-pressed="rule.weekdays.includes(day.value)"
          :class="[
            'rounded-full border px-2 py-0.5 text-xs transition-colors',
            rule.weekdays.includes(day.value)
              ? 'border-primary bg-primary/10 text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          ]"
          :data-testid="`task-repeat-day-${day.value}`"
          @click="toggleDay(day.value)"
        >
          {{ day.label }}
        </button>
      </div>
      <label class="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          :checked="rule.fromCompletion"
          :disabled="disabled"
          data-testid="task-repeat-after-done"
          @change="emitRule({ ...rule, fromCompletion: $event.target.checked })"
        />
        Count from when it is done
      </label>
      <p class="text-xs text-muted-foreground" data-testid="task-repeat-summary">
        {{ summary }}. The next one is created when this is done.
      </p>
    </template>
  </div>
</template>

<script>
import {
  describeRecurrence,
  parseRecurrence,
  RECURRENCE_INTERVAL_MAX,
  WEEKDAY_LABELS,
  WEEKDAY_ORDER,
} from '~/lib/task-recurrence'

const UNITS = { daily: 'days', weekly: 'weeks', monthly: 'months' }

/** A task's repeat rule; emits `change` with the new rule, or null to stop repeating. */
export default {
  name: 'TaskRepeatEditor',
  props: {
    value: { type: Object, default: null },
    /** Whether the task has a due date (a monthly rule's anchor day only applies then). */
    dated: { type: Boolean, default: true },
    disabled: { type: Boolean, default: false },
    selectClass: { type: String, default: '' },
  },
  emits: ['change'],
  data() {
    return {
      intervalMax: RECURRENCE_INTERVAL_MAX,
      weekdays: WEEKDAY_ORDER.map((value) => ({ value, label: WEEKDAY_LABELS[value] })),
    }
  },
  computed: {
    rule() {
      return parseRecurrence(this.value)
    },
    unit() {
      return this.rule ? UNITS[this.rule.freq] : ''
    },
    summary() {
      return describeRecurrence(this.rule, { dated: this.dated })
    },
  },
  methods: {
    emitRule(rule) {
      const parsed = parseRecurrence(rule)
      if (parsed && JSON.stringify(parsed) === JSON.stringify(this.rule)) return
      this.$emit('change', parsed)
    },
    setFreq(freq) {
      if (!freq) {
        if (this.rule) this.$emit('change', null)
        return
      }
      this.emitRule({
        freq,
        interval: this.rule?.interval ?? 1,
        weekdays: [],
        fromCompletion: !!this.rule?.fromCompletion,
      })
    },
    setInterval(value) {
      const interval = Math.min(RECURRENCE_INTERVAL_MAX, Math.max(1, Math.round(Number(value) || 1)))
      this.emitRule({ ...this.rule, interval })
    },
    toggleDay(day) {
      const days = this.rule.weekdays.includes(day)
        ? this.rule.weekdays.filter((value) => value !== day)
        : [...this.rule.weekdays, day]
      this.emitRule({ ...this.rule, weekdays: days })
    },
  },
}
</script>
