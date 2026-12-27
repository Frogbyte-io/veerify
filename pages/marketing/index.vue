<template>
  <PageContainer data-testid="marketing-overview-page">
    <PageHeader title="Marketing" description="Get your project found by search engines, AI assistants and people" />

    <MarketingProjectLoader @change="onProjectChange" @error="onPickerError" />

    <template v-if="!pickerError">
      <div v-if="!pickerReady || isLoading" class="space-y-6">
        <Skeleton class="h-40 w-full" />
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton class="h-40" />
          <Skeleton class="h-40" />
          <Skeleton class="h-40" />
        </div>
        <Skeleton class="h-24 w-full" />
      </div>

      <MarketingNotice v-else-if="!project" title="No project yet">
        Marketing works on a project. Create one to get started.
        <template #actions>
          <Button as-child variant="outline">
            <NuxtLink to="/workspace">Go to workspace settings</NuxtLink>
          </Button>
        </template>
      </MarketingNotice>

      <MarketingDisabled v-else-if="disabledMessage !== null" :project="project" :message="disabledMessage" />

      <MarketingLoadError
        v-else-if="error"
        title="Failed to load the marketing overview"
        :message="error"
        @retry="load()"
      />

      <template v-else-if="overview">
        <SettingsSection
          v-if="!setupComplete"
          title="Get set up"
          :description="`${completedSteps} of ${steps.length} steps done`"
          data-testid="marketing-setup"
        >
          <ul class="divide-y">
            <li
              v-for="step in steps"
              :key="step.key"
              class="flex items-start gap-3 px-4 py-3"
              :data-testid="`setup-${step.key}`"
            >
              <Icon
                :name="step.done ? 'lucide:circle-check' : 'lucide:circle'"
                class="mt-0.5 h-4 w-4 shrink-0"
                :class="step.done ? 'text-success' : 'text-muted-foreground'"
              />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium" :class="step.done ? 'text-muted-foreground' : ''">
                  <span class="sr-only">{{ step.done ? 'Done: ' : 'To do: ' }}</span>
                  {{ step.title }}
                </p>
                <p v-if="!step.done" class="mt-0.5 text-[13px] text-muted-foreground">{{ step.hint }}</p>
              </div>
              <template v-if="!step.done">
                <span
                  v-if="step.adminOnly && canManageSite === false"
                  class="text-xs text-muted-foreground"
                  :data-testid="`setup-${step.key}-admin-note`"
                >
                  Ask a project admin
                </span>
                <Button v-else as-child size="sm" variant="outline">
                  <NuxtLink :to="`${settingsLink}#${step.section}`">{{ step.action }}</NuxtLink>
                </Button>
              </template>
            </li>
          </ul>
        </SettingsSection>

        <MarketingRecommendations v-if="overview.site" :key="project.id" :project-id="project.id" compact />

        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card data-testid="marketing-card-audit">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:search-check" class="h-4 w-4 text-muted-foreground" />
                Site audit
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.latestAudit">
                <p class="text-2xl font-semibold tabular-nums">
                  {{ overview.latestAudit.score === null ? 'n/a' : overview.latestAudit.score }}
                  <span v-if="overview.latestAudit.score !== null" class="text-sm font-normal text-muted-foreground">
                    / 100
                  </span>
                </p>
                <p class="text-xs text-muted-foreground">
                  {{ auditSummary }}
                </p>
              </template>
              <p v-else class="text-sm text-muted-foreground">No audit yet.</p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/audit">Open audit</NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-visibility">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:sparkles" class="h-4 w-4 text-muted-foreground" />
                AI visibility
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.latestVisibilityRun">
                <p class="text-2xl font-semibold tabular-nums">
                  {{ mentionRateLabel }}
                </p>
                <p class="text-xs text-muted-foreground">
                  of sampled AI answers mention your brand.
                  {{ runSummary }}
                </p>
              </template>
              <p v-else-if="!overview.setup.hasLlmKey" class="text-sm text-muted-foreground">
                Add an Anthropic, OpenAI, Gemini or Perplexity key to measure how AI assistants talk about you.
              </p>
              <p v-else class="text-sm text-muted-foreground">No run yet.</p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/ai-visibility">Open AI visibility</NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-mentions">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:at-sign" class="h-4 w-4 text-muted-foreground" />
                Mentions
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <p class="text-2xl font-semibold tabular-nums">{{ overview.newMentions ?? 0 }}</p>
              <p class="text-xs text-muted-foreground">
                new {{ overview?.newMentions === 1 ? 'mention' : 'mentions' }}
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/mentions">Open mentions</NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-search">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:trending-up" class="h-4 w-4 text-muted-foreground" />
                Search
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.search?.connected && overview.search.totals">
                <p class="text-2xl font-semibold tabular-nums">
                  {{ formatNumber(overview.search.totals.current.clicks) }}
                </p>
                <p class="text-xs text-muted-foreground">
                  clicks and {{ formatNumber(overview.search.totals.current.impressions) }} impressions, last
                  {{ overview.search.totals.days }} days
                </p>
                <p v-if="searchDelta" class="text-xs" :class="searchDelta.className" data-testid="search-delta">
                  {{ searchDelta.label }}
                </p>
              </template>
              <p v-else-if="overview.search?.connected" class="text-sm text-muted-foreground">
                Connected. Waiting for the first sync.
              </p>
              <p v-else class="text-sm text-muted-foreground">Connect Search Console to see clicks and impressions.</p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/search">
                  {{ overview.search?.connected ? 'Open search' : 'Connect Search Console' }}
                </NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-reviews">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:star" class="h-4 w-4 text-muted-foreground" />
                Reviews
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.reviews?.enabled">
                <p class="text-2xl font-semibold tabular-nums">{{ formatNumber(overview.reviews.requestsSent) }}</p>
                <p class="text-xs text-muted-foreground">
                  {{ overview.reviews.requestsSent === 1 ? 'request' : 'requests' }} sent in the last
                  {{ overview.reviews.sinceDays }} days.
                  {{ formatNumber(overview.reviews.pendingTestimonials) }} pending
                  {{ overview.reviews.pendingTestimonials === 1 ? 'testimonial' : 'testimonials' }}.
                </p>
              </template>
              <p v-else class="text-sm text-muted-foreground">
                Review requests are off. Ask happy customers for reviews and testimonials.
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/reviews">
                  {{ overview.reviews?.enabled ? 'Open reviews' : 'Turn on review requests' }}
                </NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-announcements">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:megaphone" class="h-4 w-4 text-muted-foreground" />
                Announcements
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.announcements?.changelogEnabled">
                <p class="text-2xl font-semibold tabular-nums">
                  {{ formatNumber(overview.announcements.withoutDrafts) }}
                </p>
                <p class="text-xs text-muted-foreground">
                  published {{ overview.announcements.withoutDrafts === 1 ? 'entry' : 'entries' }} without drafts
                </p>
              </template>
              <p v-else class="text-sm text-muted-foreground">
                Changelog is off. Turn it on to draft announcements for what you ship.
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/announcements">Open announcements</NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-language">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:message-circle-heart" class="h-4 w-4 text-muted-foreground" />
                Customer language
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.language?.lastRunAt">
                <p class="text-2xl font-semibold tabular-nums">{{ formatDate(overview.language.lastRunAt) }}</p>
                <p class="text-xs text-muted-foreground">last analysis</p>
              </template>
              <p v-else-if="overview.language?.consented" class="text-sm text-muted-foreground">
                No analysis yet. Run one to see how customers describe you.
              </p>
              <p v-else class="text-sm text-muted-foreground">
                Give consent to analyse customer feedback and learn the words they use.
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/language">
                  {{ overview.language?.consented ? 'Open customer language' : 'Give consent to analyse' }}
                </NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-changelog">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:newspaper" class="h-4 w-4 text-muted-foreground" />
                Changelog
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.changelog?.latest">
                <p class="line-clamp-2 text-sm font-semibold">{{ overview.changelog.latest.title }}</p>
                <p class="text-xs text-muted-foreground">
                  Published {{ formatDate(overview.changelog.latest.publishedAt) }}
                </p>
              </template>
              <p v-else-if="overview.changelog?.enabled" class="text-sm text-muted-foreground">
                Nothing published yet.
              </p>
              <p v-else class="text-sm text-muted-foreground">Changelog is off for this project.</p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/dashboard/changelog">Open changelog</NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-competitors">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:binoculars" class="h-4 w-4 text-muted-foreground" />
                Competitors
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <template v-if="overview.competitors?.watching || overview.competitors?.unseenChanges">
                <p class="text-2xl font-semibold tabular-nums">{{ overview.competitors.unseenChanges ?? 0 }}</p>
                <p class="text-xs text-muted-foreground">
                  unseen {{ overview.competitors.unseenChanges === 1 ? 'change' : 'changes' }} across
                  {{ overview.competitors.watching ?? 0 }} watched
                  {{ overview.competitors.watching === 1 ? 'page' : 'pages' }}
                </p>
              </template>
              <p v-else class="text-sm text-muted-foreground">
                Watch competitors' pricing and changelog pages for changes.
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/competitors">
                  {{
                    overview.competitors?.watching || overview.competitors?.unseenChanges
                      ? 'Review changes'
                      : 'Watch a competitor'
                  }}
                </NuxtLink>
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="marketing-card-launch-kit">
            <CardHeader>
              <CardTitle role="heading" aria-level="2" class="flex items-center gap-2 text-sm font-medium">
                <Icon name="lucide:rocket" class="h-4 w-4 text-muted-foreground" />
                Launch kit
              </CardTitle>
            </CardHeader>
            <CardContent class="space-y-2">
              <p class="text-2xl font-semibold tabular-nums">
                {{ overview.launchKit?.live ?? 0 }}
                <span class="text-sm font-normal text-muted-foreground">
                  / {{ overview.launchKit?.catalogSize ?? 0 }} live
                </span>
              </p>
              <p class="text-xs text-muted-foreground">
                {{ overview.launchKit?.submitted ?? 0 }} submitted · {{ overview.launchKit?.inProgress ?? 0 }} in
                progress
              </p>
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/marketing/launch">Open launch kit</NuxtLink>
              </Button>
            </CardContent>
          </Card>
        </div>

        <SettingsSection
          title="Usage this month"
          description="Counted for your whole workspace. Provider invoices are the source of truth."
          padded
          data-testid="marketing-usage"
        >
          <dl class="grid gap-4 sm:grid-cols-2">
            <div>
              <dt class="text-[13px] text-muted-foreground">AI tokens (input and output)</dt>
              <dd class="text-lg font-semibold tabular-nums">{{ formatNumber(llmTokens) }}</dd>
            </div>
            <div>
              <dt class="text-[13px] text-muted-foreground">Pages crawled</dt>
              <dd class="text-lg font-semibold tabular-nums">{{ formatNumber(crawledPages) }}</dd>
            </div>
            <div v-for="item in llmCosts" :key="item.provider" :data-testid="`usage-cost-${item.provider}`">
              <dt class="text-[13px] text-muted-foreground">Estimated cost, {{ item.provider }}</dt>
              <dd class="text-lg font-semibold tabular-nums">{{ item.label }}</dd>
            </div>
          </dl>
        </SettingsSection>
      </template>
    </template>
  </PageContainer>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

export default {
  name: 'MarketingOverviewPage',

  created() {
    useHead({ title: 'Marketing overview' })
  },

  data() {
    return {
      pickerReady: false,
      project: null,
      overview: null,
      isLoading: false,
      error: null,
      disabledMessage: null,
      pickerError: false,
      canManageSite: null,
    }
  },

  computed: {
    steps() {
      const setup = this.overview?.setup
      if (!setup) return []
      return [
        {
          key: 'site',
          section: 'site',
          title: 'Add your site',
          hint: 'Tell Marketing which website to look at.',
          action: 'Add site',
          adminOnly: true,
          done: setup.siteAdded,
        },
        {
          key: 'verify',
          section: 'site',
          title: 'Verify you own it',
          hint: 'Add a DNS record, a meta tag or a file. Nothing runs before this.',
          action: 'Verify',
          adminOnly: true,
          done: setup.siteVerified,
        },
        {
          key: 'terms',
          section: 'terms',
          title: 'Add your brand name',
          hint: 'Add competitors and keywords too, if you like.',
          action: 'Add terms',
          done: setup.hasBrandTerm,
        },
        {
          key: 'keys',
          section: 'keys',
          title: 'Add an AI key',
          hint: 'An Anthropic, OpenAI, Gemini or Perplexity key unlocks AI visibility. A Firecrawl key is optional and unlocks the full site crawl.',
          action: 'Add keys',
          done: setup.hasLlmKey,
        },
      ]
    },

    completedSteps() {
      return this.steps.filter((step) => step.done).length
    },

    setupComplete() {
      return this.steps.length > 0 && this.completedSteps === this.steps.length
    },

    settingsLink() {
      return '/marketing/settings'
    },

    auditSummary() {
      const audit = this.overview?.latestAudit
      if (!audit) return ''
      const mode = audit.mode === 'full' ? 'Full crawl' : 'Basic mode'
      if (audit.status !== 'done') return `${mode}, ${audit.status}`
      return `${mode}, finished ${this.formatDate(audit.finishedAt)}`
    },

    mentionRateLabel() {
      const rate = this.overview?.latestVisibilityRun?.mentionRate
      return rate === null || rate === undefined ? 'n/a' : `${Math.round(rate * 100)}%`
    },

    runSummary() {
      const run = this.overview?.latestVisibilityRun
      if (!run) return ''
      return run.finishedAt ? `Last run ${this.formatDate(run.finishedAt)}.` : `Run ${run.status}.`
    },

    llmTokens() {
      const usage = this.overview?.usage || {}
      return Object.entries(usage)
        .filter(([metric]) => metric.startsWith('llm:') && /:(input|output)_tokens$/.test(metric))
        .reduce((sum, [, units]) => sum + units, 0)
    },

    llmCosts() {
      const usage = this.overview?.usage || {}
      return Object.entries(usage)
        .map(([metric, micros]) => ({ match: /^llm:(.+):cost_usd_micros$/.exec(metric), micros }))
        .filter((item) => item.match)
        .map((item) => ({
          provider: item.match[1],
          label: `$${(item.micros / 1_000_000).toFixed(2)}`,
        }))
        .sort((a, b) => a.provider.localeCompare(b.provider))
    },

    searchDelta() {
      const totals = this.overview?.search?.totals
      if (!totals?.previous || totals.previous.clicks === 0) return null
      const change = (totals.current.clicks - totals.previous.clicks) / totals.previous.clicks
      const pct = Math.round(Math.abs(change) * 100)
      if (pct === 0) return { label: 'Clicks unchanged vs the previous period', className: 'text-muted-foreground' }
      const up = change > 0
      return {
        label: `Clicks ${up ? 'up' : 'down'} ${pct}% vs the previous period`,
        className: up ? 'text-success' : 'text-destructive',
      }
    },

    crawledPages() {
      return this.overview?.usage?.['crawl:pages'] || 0
    },
  },

  methods: {
    formatNumber(value) {
      return new Intl.NumberFormat().format(value || 0)
    },

    formatDate(value) {
      if (!value) return 'never'
      return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    },

    onPickerError() {
      this.project = null
      this.overview = null
      this.pickerError = true
      this.pickerReady = true
    },

    async loadCanManage(projectId) {
      try {
        const response = await $fetch(`/api/marketing/projects/${projectId}/site`)
        if (this.project?.id === projectId) this.canManageSite = response?.data?.canManage ?? null
      } catch {
        // Unknown: keep the action buttons rather than hide them wrongly
      }
    },

    async onProjectChange(project) {
      this.pickerReady = true
      this.pickerError = false
      this.project = project
      this.canManageSite = null
      this.overview = null
      this.disabledMessage = null
      this.error = null
      if (project) await this.load()
    },

    async load() {
      if (!this.project) return
      const projectId = this.project.id
      this.isLoading = true
      this.error = null
      this.disabledMessage = null
      this.loadCanManage(projectId)
      try {
        const response = await $fetch(`/api/marketing/projects/${projectId}/overview`)
        if (this.project?.id !== projectId) return
        this.overview = response?.data || null
      } catch (err) {
        if (this.project?.id !== projectId) return
        if (apiErrorStatus(err) === 403) {
          this.disabledMessage = apiErrorMessage(err, '')
        } else {
          this.error = apiErrorMessage(err, 'Failed to load the overview')
        }
      } finally {
        if (this.project?.id === projectId) this.isLoading = false
      }
    },
  },
}
</script>
