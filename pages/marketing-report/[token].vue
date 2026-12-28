<template>
  <NuxtLayout name="clean">
    <main class="mx-auto grid max-w-4xl gap-8 px-4 py-8 sm:py-12" data-testid="shared-report">
      <template v-if="isLoading">
        <div class="space-y-2">
          <Skeleton class="h-7 w-72 max-w-full" />
          <Skeleton class="h-4 w-56" />
        </div>
        <Skeleton class="h-40 w-full" />
        <Skeleton class="h-72 w-full" />
      </template>

      <MarketingNotice v-else-if="notFound" title="This link does not work" data-testid="shared-report-gone">
        It has expired or was revoked. Ask the person who sent it for a new one.
      </MarketingNotice>

      <MarketingLoadError v-else-if="error" title="Failed to load the report" :message="error" @retry="load" />

      <template v-else>
        <header>
          <h1 class="font-display text-2xl font-semibold tracking-tight">
            Marketing report for {{ report.productName }}
          </h1>
          <p class="mt-1 text-sm text-muted-foreground">
            {{ report.site }} · {{ formatDate(report.from) }} to {{ formatDate(report.to) }}, compared with the 30 days
            before
          </p>
        </header>

        <dl
          class="grid grid-cols-2 overflow-hidden rounded-lg border bg-card sm:grid-cols-3"
          data-testid="shared-report-figures"
        >
          <div v-for="figure in report.figures" :key="figure.id" class="-mr-px -mb-px border-r border-b p-4">
            <dt class="text-[13px] text-muted-foreground">{{ figure.label }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ figure.value }}</dd>
            <dd v-if="figure.change"><MarketingMetricChange :change="figure.change" /></dd>
          </div>
        </dl>

        <VisibilityTrends v-if="report.trend.weeks.length" :preset="trend" />

        <SettingsSection
          v-if="benchmarkRows.length > 1"
          title="Compared with competitors"
          description="How often AI assistants name each product, and how."
        >
          <VisibilityBenchmarkTable :rows="benchmarkRows" label="Compared with competitors" />
        </SettingsSection>

        <SettingsSection v-if="report.actions.length" title="What to do next">
          <SettingsRow
            v-for="(action, index) in report.actions"
            :key="index"
            :label="action.title"
            :description="action.evidence"
          />
        </SettingsSection>

        <SettingsSection v-if="report.mentions.items.length" title="Top new mentions" :description="mentionsText">
          <SettingsRow
            v-for="item in report.mentions.items"
            :key="item.url"
            :description="`${item.sourceLabel} · ${KINDS[item.kind]}`"
          >
            <template #label>
              <a
                v-if="isWebLink(item.url)"
                :href="item.url"
                target="_blank"
                rel="noopener noreferrer nofollow"
                class="line-clamp-2 break-words hover:underline"
              >
                {{ item.title || item.excerpt }}
              </a>
              <span v-else class="line-clamp-2 break-words">{{ item.title || item.excerpt }}</span>
            </template>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection v-if="report.issues.items.length" title="New site issues" :description="issuesText">
          <SettingsRow v-for="item in report.issues.items" :key="item.title" :label="item.title">
            <span class="text-[13px] text-muted-foreground">
              {{ item.pages === null ? 'Whole site' : `${item.pages} ${item.pages === 1 ? 'page' : 'pages'}` }}
            </span>
            <Badge :variant="SEVERITIES[item.severity]">{{ item.severity }}</Badge>
          </SettingsRow>
        </SettingsSection>

        <p class="text-xs text-muted-foreground">
          This link works until {{ formatDate(report.expiresAt) }}. Made with Veerify.
        </p>
      </template>
    </main>
  </NuxtLayout>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

/** The read-only report behind a share link (#64). `server/middleware/marketing-report.ts` sets its headers. */
export default {
  name: 'SharedMarketingReportPage',

  created() {
    useHead({
      title: () => (this.report ? `Marketing report for ${this.report.productName}` : 'Marketing report'),
      meta: [{ name: 'robots', content: 'noindex, nofollow' }],
    })
  },

  data() {
    return {
      KINDS: { mention: 'Brand mention', competitor: 'Competitor mention', opportunity: 'Opportunity' },
      SEVERITIES: { error: 'danger', warning: 'warning', notice: 'muted' },
      report: null,
      isLoading: true,
      notFound: false,
      error: null,
    }
  },

  computed: {
    trend() {
      return { split: 'competitor', subjects: [], runCount: 1, truncated: false, ...this.report.trend }
    },
    benchmarkRows() {
      return this.report.benchmark.map((row, index) => ({
        key: index,
        label: row.label,
        isBrand: row.isBrand,
        cells: row.figures,
      }))
    },
    mentionsText() {
      const { mention, competitor, opportunity } = this.report.mentions.counts
      return `${mention} of the brand, ${competitor} of competitors and ${opportunity} opportunities.`
    },
    issuesText() {
      const more = this.report.issues.total - this.report.issues.items.length
      return `Found by the latest audit and not by the one before these 30 days.${more > 0 ? ` And ${more} more.` : ''}`
    },
  },

  mounted() {
    this.load()
  },

  methods: {
    formatDate(value) {
      return new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    },

    isWebLink(value) {
      return /^https?:\/\//i.test(value)
    },

    async load() {
      this.isLoading = true
      this.error = null
      try {
        const token = encodeURIComponent(this.$route.params.token)
        this.report = (await $fetch(`/api/public/marketing-reports/${token}`)).data
      } catch (err) {
        this.notFound = apiErrorStatus(err) === 404
        this.error = apiErrorMessage(err, 'Try again in a moment.')
      } finally {
        this.isLoading = false
      }
    },
  },
}
</script>
