<template>
  <div class="space-y-5" data-testid="project-tool-setup">
    <div class="space-y-2">
      <div class="space-y-1.5">
        <p class="text-xs text-muted-foreground">Start from</p>
        <div class="flex flex-wrap gap-2" role="group" aria-label="Tool presets">
          <Button
            v-for="preset in presets"
            :key="preset.id"
            type="button"
            size="sm"
            :variant="activePreset === preset.id ? 'secondary' : 'outline'"
            :aria-pressed="activePreset === preset.id ? 'true' : 'false'"
            :title="preset.description"
            :disabled="disabled"
            :data-testid="`project-tool-preset-${preset.id}`"
            @click="applyPreset(preset)"
          >
            {{ preset.label }}
          </Button>
        </div>
      </div>
      <div class="flex items-baseline justify-between gap-2">
        <p class="text-sm font-medium">Tools</p>
        <p class="text-xs text-muted-foreground">{{ countLabel }}</p>
      </div>
      <div class="grid gap-2 sm:grid-cols-2" role="group" aria-label="Tools">
        <button
          v-for="tool in tools"
          :key="tool.key"
          type="button"
          role="checkbox"
          :aria-checked="isPicked(tool.key) ? 'true' : 'false'"
          :disabled="disabled"
          :data-testid="`project-tool-${tool.key}`"
          :class="
            cn(
              'flex items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors outline-none',
              'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
              isPicked(tool.key) ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
            )
          "
          @click="toggle(tool.key)"
        >
          <Icon
            :name="tool.icon"
            :class="cn('mt-0.5 size-4 shrink-0', isPicked(tool.key) ? 'text-primary' : 'text-muted-foreground')"
          />
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium">{{ tool.label }}</span>
            <span class="block text-xs text-muted-foreground">{{ tool.description }}</span>
          </span>
          <span
            :class="
              cn(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
                isPicked(tool.key) ? 'border-primary bg-primary text-primary-foreground' : 'border-input'
              )
            "
            aria-hidden="true"
          >
            <Icon v-if="isPicked(tool.key)" name="lucide:check" class="size-3" />
          </span>
        </button>
      </div>
      <div
        v-for="item in missing"
        :key="item.tool"
        class="flex items-center justify-between gap-3 rounded-md bg-warning/10 px-3 py-2 text-xs"
        data-testid="project-tool-missing"
      >
        <span
          >{{ labelOf(item.neededBy) }} shows {{ labelOf(item.tool).toLowerCase() }} items. Add
          {{ labelOf(item.tool) }}?</span
        >
        <Button
          type="button"
          size="sm"
          variant="outline"
          :disabled="disabled"
          :data-testid="`project-tool-add-${item.tool}`"
          @click="toggle(item.tool)"
        >
          Add {{ labelOf(item.tool) }}
        </Button>
      </div>
      <p class="text-xs text-muted-foreground">You can switch tools on or off later in Project settings → Tools.</p>
    </div>

    <ProjectVisibilityChoice
      v-if="showsVisibility"
      :model-value="isPublic"
      :tools="modelValue"
      :public-url="publicUrl"
      :disabled="disabled"
      @update:model-value="$emit('update:isPublic', $event)"
    />
  </div>
</template>

<script>
import { MODULES, TOOL_PRESETS, hasPublicSiteTool, missingRequiredTools } from '~/lib/modules'
import { cn } from '~/lib/utils'

export default {
  name: 'ProjectToolSetup',

  props: {
    // Module keys of the picked tools
    modelValue: { type: Array, required: true },
    isPublic: { type: Boolean, default: true },
    publicUrl: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  },

  emits: ['update:modelValue', 'update:isPublic'],

  data() {
    return { tools: MODULES, presets: TOOL_PRESETS }
  },

  computed: {
    picked() {
      return Object.fromEntries(this.modelValue.map((key) => [key, true]))
    },
    showsVisibility() {
      return hasPublicSiteTool(this.picked)
    },
    // The preset the picks match exactly, if any
    activePreset() {
      const picked = [...this.modelValue].sort().join(',')
      return this.presets.find((preset) => [...preset.tools].sort().join(',') === picked)?.id || null
    },
    missing() {
      return missingRequiredTools(this.modelValue)
    },
    countLabel() {
      const count = this.modelValue.length
      if (count === 0) return 'None picked'
      return `${count} picked`
    },
  },

  methods: {
    cn,
    labelOf(key) {
      return MODULES.find((module) => module.key === key)?.label || key
    },
    applyPreset(preset) {
      if (this.disabled) return
      this.$emit(
        'update:modelValue',
        MODULES.map((module) => module.key).filter((key) => preset.tools.includes(key))
      )
    },
    isPicked(key) {
      return this.picked[key] === true
    },
    toggle(key) {
      if (this.disabled) return
      const next = this.isPicked(key) ? this.modelValue.filter((k) => k !== key) : [...this.modelValue, key]
      // Keep the registry's order, so the payload and any summaries read the same way everywhere.
      this.$emit(
        'update:modelValue',
        MODULES.map((module) => module.key).filter((k) => next.includes(k))
      )
    },
  },
}
</script>
