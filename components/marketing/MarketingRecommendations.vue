<template>
  <div class="grid gap-6" data-testid="marketing-recommendations">
    <Skeleton v-if="isLoading" class="h-56 w-full" />

    <MarketingLoadError v-else-if="error" title="Failed to load recommendations" :message="error" @retry="load()" />

    <template v-else-if="data">
      <SettingsSection
        :title="compact ? 'Do this next' : 'This week'"
        description="From your AI visibility, site audit, mentions, launch kit and search data."
        data-testid="recommendations-week"
      >
        <ul v-if="week.length" class="divide-y">
          <MarketingRecommendationRow
            v-for="item in week"
            :key="item.id"
            :item="item"
            :busy="busyId === item.id"
            @decide="decide(item, $event)"
          />
        </ul>
        <p v-else class="px-4 py-3 text-sm text-muted-foreground" data-testid="recommendations-empty">
          Nothing to do right now. Recommendations appear after a
          <NuxtLink to="/marketing/audit" class="underline">site audit</NuxtLink>
          or an
          <NuxtLink to="/marketing/ai-visibility" class="underline">AI visibility run</NuxtLink>
          finds something.
        </p>
        <div v-if="compact" class="border-t px-4 py-2">
          <Button as-child size="sm" variant="ghost">
            <NuxtLink to="/marketing/recommendations" data-testid="recommendations-all">
              {{ data.open.length > week.length ? `See all ${data.open.length}` : 'See all recommendations' }}
            </NuxtLink>
          </Button>
        </div>
      </SettingsSection>

      <template v-if="!compact">
        <SettingsSection
          v-for="list in lists"
          :key="list.id"
          :title="list.title"
          :description="list.description"
          :data-testid="`recommendations-${list.id}`"
        >
          <ul class="divide-y">
            <MarketingRecommendationRow
              v-for="item in list.items"
              :key="item.id"
              :item="item"
              :snoozed="list.id === 'snoozed'"
              :busy="busyId === item.id"
              @decide="decide(item, $event)"
            />
          </ul>
        </SettingsSection>

        <SettingsSection title="Wording" data-testid="recommendations-settings">
          <SettingsRow
            label="Explain with AI"
            description="Your workspace’s own AI key rewrites this week’s explanations, now and before each Monday email. The evidence, including searches from Search Console, is sent to that provider. What is recommended does not change."
          >
            <Switch
              :model-value="data.aiWording"
              :disabled="savingWording || !data.canManage"
              aria-label="Explain with AI"
              data-testid="recommendations-ai"
              @update:model-value="setAiWording"
            />
          </SettingsRow>
          <p v-if="!data.canManage" class="px-4 pb-3 text-[13px] text-muted-foreground">
            Only project admins can change this.
          </p>
        </SettingsSection>
      </template>
    </template>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/** Actions the overview shows; the page lists every one. */
const COMPACT_ACTIONS = 3

/** What to do next for the active project's site (#61): `compact` on the overview, whole on its own page. */
export default {
  name: 'MarketingRecommendations',

  props: {
    projectId: { type: String, required: true },
    compact: { type: Boolean, default: false },
  },

  data() {
    return { data: null, isLoading: true, error: null, busyId: null, savingWording: false, unmounted: false }
  },

  computed: {
    basePath() {
      return `/api/marketing/projects/${this.projectId}/recommendations`
    },
    week() {
      const items = this.data.open.filter((item) => this.data.thisWeek.includes(item.id))
      return this.compact ? items.slice(0, COMPACT_ACTIONS) : items
    },
    lists() {
      const { open, thisWeek, snoozed, closed } = this.data
      return [
        {
          id: 'later',
          title: 'After that',
          description: 'Worth doing, but the ones above come first.',
          items: open.filter((item) => !thisWeek.includes(item.id)),
        },
        { id: 'snoozed', title: 'Snoozed', items: snoozed },
        {
          id: 'closed',
          title: 'Closed',
          description: 'A dismissed one returns only when the problem grows. Solved ones close by themselves.',
          items: closed,
        },
      ].filter((list) => list.items.length)
    },
  },

  mounted() {
    this.load()
  },

  beforeUnmount() {
    this.unmounted = true
  },

  methods: {
    async load({ quiet = false } = {}) {
      if (!quiet) this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.basePath)
        this.data = response.data
      } catch (err) {
        if (quiet) toast.error(apiErrorMessage(err, 'Failed to load recommendations'))
        else this.error = apiErrorMessage(err, 'Failed to load recommendations')
      } finally {
        this.isLoading = false
      }
    },

    async decide(item, decision, { undo = true } = {}) {
      this.busyId = item.id
      try {
        await $fetch(`${this.basePath}/${item.id}`, { method: 'PATCH', body: decision })
        if (!this.unmounted) await this.load({ quiet: true })
        if (undo && !(decision.status === 'open' && !decision.snoozeDays)) {
          const message = { done: 'Marked done', dismissed: 'Dismissed', open: 'Snoozed' }[decision.status]
          toast.success(message, {
            action: { label: 'Undo', onClick: () => this.decide(item, { status: 'open' }, { undo: false }) },
          })
        }
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save that'))
      } finally {
        this.busyId = null
      }
    },

    async setAiWording(aiWording) {
      this.savingWording = true
      try {
        await $fetch(`${this.basePath}/settings`, { method: 'PUT', body: { aiWording } })
        this.data.aiWording = aiWording
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the wording'))
      } finally {
        this.savingWording = false
      }
    },
  },
}
</script>
