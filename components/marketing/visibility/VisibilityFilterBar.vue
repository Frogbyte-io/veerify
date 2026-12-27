<template>
  <div
    class="flex flex-wrap items-center gap-2"
    role="group"
    aria-label="Filter results"
    data-testid="visibility-filters"
  >
    <Select :model-value="filters.range" @update:model-value="setRange">
      <SelectTrigger aria-label="Time range" data-testid="visibility-filter-range"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem v-for="range in ranges" :key="range.id" :value="range.id">{{ range.label }}</SelectItem>
      </SelectContent>
    </Select>
    <template v-if="filters.range === 'custom'">
      <Input
        type="date"
        class="w-36"
        aria-label="From"
        :model-value="filters.from"
        data-testid="visibility-filter-from"
        @change="setDay('from', $event.target.value)"
      />
      <Input
        type="date"
        class="w-36"
        aria-label="To"
        :model-value="filters.to"
        data-testid="visibility-filter-to"
        @change="setDay('to', $event.target.value)"
      />
    </template>
    <Select
      v-for="item in selects"
      :key="item.key"
      :model-value="filters[item.key] || 'all'"
      @update:model-value="(value) => update({ [item.key]: value === 'all' ? '' : value })"
    >
      <SelectTrigger class="max-w-48" :aria-label="item.label" :data-testid="`visibility-filter-${item.key}`">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ item.all }}</SelectItem>
        <SelectItem v-for="option in item.options" :key="option.value" :value="option.value">
          {{ option.label }}
        </SelectItem>
      </SelectContent>
    </Select>
    <Button v-if="active" variant="ghost" size="sm" data-testid="visibility-filters-clear" @click="$emit('clear')">
      Clear filters
    </Button>
  </div>
</template>

<script>
import { dayParam, engineLabel, hasVisibilityFilters, VISIBILITY_RANGES } from '~/lib/visibility-filters'
import { hasTag, localeLabel } from '~/lib/visibility-prompts'

/** The viewer's own calendar day. */
function localDay(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export default {
  name: 'VisibilityFilterBar',
  props: {
    /** `VisibilityFilters` (lib/visibility-filters.ts) */
    filters: { type: Object, required: true },
    /** { tags, providers, locales } there are to filter on */
    options: { type: Object, required: true },
  },
  emits: ['change', 'clear'],
  data() {
    return { ranges: VISIBILITY_RANGES }
  },
  computed: {
    active() {
      return hasVisibilityFilters(this.filters)
    },
    selects() {
      const { tag, provider, locale } = this.filters
      // The chosen value stays in its list, also when nothing has it any more.
      const tags = tag && !this.options.tags.includes(tag) ? [tag, ...this.withoutTag(tag)] : this.options.tags
      const withChosen = (list, chosen) => (chosen && !list.includes(chosen) ? [chosen, ...list] : list)
      const locales = withChosen(this.options.locales, locale)
      return [
        { key: 'tag', label: 'Tag', all: 'All tags', options: tags.map((name) => ({ value: name, label: name })) },
        {
          key: 'provider',
          label: 'Engine',
          all: 'All engines',
          options: withChosen(this.options.providers, provider).map((id) => ({ value: id, label: engineLabel(id) })),
        },
        {
          key: 'locale',
          label: 'Language',
          all: 'All languages',
          options: locales.map((code) => ({ value: code, label: localeLabel(code) })),
          hidden: !locale && locales.length < 2,
        },
      ].filter((item) => item.options.length > 0 && !item.hidden)
    },
  },
  methods: {
    withoutTag(tag) {
      return this.options.tags.filter((name) => !hasTag([tag], name))
    },
    update(changes) {
      this.$emit('change', { ...this.filters, ...changes })
    },
    setRange(range) {
      if (range !== 'custom') return this.update({ range, from: '', to: '' })
      const now = new Date()
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)
      this.update({ range, from: localDay(from), to: localDay(now) })
    },
    setDay(key, value) {
      const day = dayParam(value)
      // A year that is still being typed ("0002-…") is not a date yet.
      if (value && (!day || day < '2000')) return
      const next = { ...this.filters, [key]: day }
      if (next.from && next.to && next.from > next.to) next[key === 'from' ? 'to' : 'from'] = day
      this.$emit('change', next)
    },
  },
}
</script>
