<template>
  <SettingsSection
    :title="`Set up ${projectName}`"
    :description="`${doneCount} of ${total} done. Each step disappears once it is done.`"
    data-testid="dashboard-setup"
  >
    <SettingsRow
      v-for="step in steps"
      :key="step.tool"
      :icon="iconOf(step.tool)"
      :label="step.title"
      :description="step.description"
      :data-testid="`dashboard-setup-${step.tool}`"
    >
      <Button as-child size="sm" variant="outline">
        <NuxtLink :to="step.href">{{ step.action }}</NuxtLink>
      </Button>
    </SettingsRow>
  </SettingsSection>
</template>

<script>
import { MODULES } from '~/lib/modules'

/**
 * The first step of each tool that is on and not set up yet (`lib/project-setup.ts`). `steps` are the open ones;
 * `total` counts every tool with a step, so the progress reads "2 of 4 done".
 */
export default {
  name: 'OverviewSetupChecklist',
  props: {
    projectName: { type: String, default: 'this project' },
    steps: { type: Array, required: true },
    total: { type: Number, required: true },
  },
  computed: {
    doneCount() {
      return this.total - this.steps.length
    },
  },
  methods: {
    iconOf(tool) {
      return MODULES.find((module) => module.key === tool)?.icon || 'lucide:circle'
    },
  },
}
</script>
