<template>
  <PageContainer>
    <PageHeader title="Help Center" description="Find answers to your questions and get support for Veerify" />

    <!-- Search Bar -->
    <div class="relative max-w-md">
      <Icon
        name="lucide:search"
        class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input type="text" placeholder="Search help articles..." class="pl-8" aria-label="Search help articles" />
    </div>

    <!-- Quick Actions -->
    <div class="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
      <div class="cursor-pointer rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50">
        <Icon name="lucide:book-open" class="mb-3 h-4 w-4 text-muted-foreground" />
        <h3 class="mb-1 text-sm font-medium text-card-foreground">User Guide</h3>
        <p class="text-[13px] text-muted-foreground">Complete guide to using Veerify for feedback management</p>
      </div>

      <div class="cursor-pointer rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50">
        <Icon name="lucide:video" class="mb-3 h-4 w-4 text-muted-foreground" />
        <h3 class="mb-1 text-sm font-medium text-card-foreground">Video Tutorials</h3>
        <p class="text-[13px] text-muted-foreground">Step-by-step tutorials for managing feedback</p>
      </div>

      <div class="cursor-pointer rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50">
        <Icon name="lucide:message-circle" class="mb-3 h-4 w-4 text-muted-foreground" />
        <h3 class="mb-1 text-sm font-medium text-card-foreground">Contact Support</h3>
        <p class="text-[13px] text-muted-foreground">Get help from our support team</p>
      </div>

      <div class="cursor-pointer rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50">
        <Icon name="lucide:zap" class="mb-3 h-4 w-4 text-muted-foreground" />
        <h3 class="mb-1 text-sm font-medium text-card-foreground">API Documentation</h3>
        <p class="text-[13px] text-muted-foreground">Integration guides and API references</p>
      </div>
    </div>

    <!-- Popular Articles -->
    <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <!-- FAQ Section -->
      <SettingsSection title="Frequently Asked Questions">
        <div>
          <div class="divide-y">
            <div>
              <button
                class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
              >
                <h3 class="text-sm font-medium text-card-foreground">How do I create a feedback board?</h3>
                <Icon name="lucide:chevron-down" class="w-4 h-4 text-muted-foreground" />
              </button>
              <div class="hidden px-4 pb-3 text-[13px] text-muted-foreground">
                To create a new feedback board, navigate to your dashboard and click "Create Board"...
              </div>
            </div>

            <div>
              <button
                class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
              >
                <h3 class="text-sm font-medium text-card-foreground">How can I invite users to submit feedback?</h3>
                <Icon name="lucide:chevron-down" class="w-4 h-4 text-muted-foreground" />
              </button>
            </div>

            <div>
              <button
                class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
              >
                <h3 class="text-sm font-medium text-card-foreground">Can I customize the feedback forms?</h3>
                <Icon name="lucide:chevron-down" class="w-4 h-4 text-muted-foreground" />
              </button>
            </div>

            <div>
              <button
                class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
              >
                <h3 class="text-sm font-medium text-card-foreground">How do I manage feature requests?</h3>
                <Icon name="lucide:chevron-down" class="w-4 h-4 text-muted-foreground" />
              </button>
            </div>

            <div>
              <button
                class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
              >
                <h3 class="text-sm font-medium text-card-foreground">Can I integrate Veerify with other tools?</h3>
                <Icon name="lucide:chevron-down" class="w-4 h-4 text-muted-foreground" />
              </button>
            </div>
          </div>
        </div>
      </SettingsSection>

      <!-- Getting Started -->
      <SettingsSection title="Getting Started" padded>
        <div>
          <div class="space-y-4">
            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">1</span>
              </div>
              <div>
                <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Set up your workspace</h3>
                <p class="text-[13px] text-muted-foreground">Create your first feedback board and customize settings</p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">2</span>
              </div>
              <div>
                <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Invite your users</h3>
                <p class="text-[13px] text-muted-foreground">Share your feedback board with customers and users</p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">3</span>
              </div>
              <div>
                <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Organize feedback</h3>
                <p class="text-[13px] text-muted-foreground">
                  Use tags, categories, and statuses to organize submissions
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">4</span>
              </div>
              <div>
                <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Create your roadmap</h3>
                <p class="text-[13px] text-muted-foreground">Plan and share your product development roadmap</p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">5</span>
              </div>
              <div>
                <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Engage with users</h3>
                <p class="text-[13px] text-muted-foreground">Respond to feedback and keep users updated</p>
              </div>
            </div>
          </div>
        </div>
      </SettingsSection>
    </div>

    <!-- Popular Resources -->
    <SettingsSection title="Popular Resources" padded>
      <div>
        <div class="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          <div class="flex items-start gap-3">
            <Icon name="lucide:file-text" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Setting up SSO</h3>
              <p class="text-[13px] text-muted-foreground">Configure single sign-on for your workspace</p>
            </div>
          </div>

          <div class="flex items-start gap-3">
            <Icon name="lucide:code" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Widget Integration</h3>
              <p class="text-[13px] text-muted-foreground">Embed feedback widgets in your app</p>
            </div>
          </div>

          <div class="flex items-start gap-3">
            <Icon name="lucide:bell" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Notification Setup</h3>
              <p class="text-[13px] text-muted-foreground">Configure alerts for new feedback</p>
            </div>
          </div>

          <div class="flex items-start gap-3">
            <Icon name="lucide:users" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Workspace members</h3>
              <p class="text-[13px] text-muted-foreground">
                Invite people to your workspace and choose which projects they can open
              </p>
            </div>
          </div>

          <div class="flex items-start gap-3">
            <Icon name="lucide:bar-chart" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Analytics Guide</h3>
              <p class="text-[13px] text-muted-foreground">Understanding your feedback analytics</p>
            </div>
          </div>

          <div class="flex items-start gap-3">
            <Icon name="lucide:settings" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="mb-0.5 text-sm font-medium text-card-foreground">Custom Branding</h3>
              <p class="text-[13px] text-muted-foreground">Customize your feedback portal appearance</p>
            </div>
          </div>
        </div>
      </div>
    </SettingsSection>

    <!-- Marketing -->
    <SettingsSection
      title="Marketing"
      description="Help your product get found by search engines, AI assistants and people discussing the problem it solves"
      padded
    >
      <div class="space-y-6">
        <!-- Marketing: Getting Started -->
        <div>
          <h3 class="mb-3 text-sm font-semibold text-card-foreground">Getting started</h3>
          <div class="space-y-4">
            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">1</span>
              </div>
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Turn on Marketing</h4>
                <p class="text-[13px] text-muted-foreground">
                  Enable the Marketing tool in Settings, under Tools. Then turn it on for each product in that product's
                  Features tab. Marketing only appears for a product when both switches are on.
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">2</span>
              </div>
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Add and verify your site</h4>
                <p class="text-[13px] text-muted-foreground">
                  Enter your product's website and prove you own it. Veerify accepts a DNS TXT record, a meta tag, or a
                  verification file. If your product already has a verified custom domain on the same site, it counts as
                  verified automatically. Nothing is crawled until the site is verified.
                  <NuxtLink to="/marketing/settings" class="text-primary hover:underline">
                    Open Marketing settings
                  </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">3</span>
              </div>
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Add brand and competitor names</h4>
                <p class="text-[13px] text-muted-foreground">
                  Add your brand name with any aliases, plus the competitors you want to track. Veerify uses these names
                  to find your product in AI answers and public posts. Competitors are only tracked by name and public
                  pages.
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">4</span>
              </div>
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Add your own API keys</h4>
                <p class="text-[13px] text-muted-foreground">
                  Features that call AI models or outside services use keys from your workspace. You can add keys for
                  Anthropic, OpenAI, Gemini and Perplexity, plus Firecrawl (full site crawls) and PageSpeed (Core Web
                  Vitals). Keys are encrypted and never shown again after saving, only their last four characters. Only
                  workspace owners and admins can add or remove them, under Workspace settings, AI &amp; API keys.
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted">
                <span class="text-[11px] font-medium text-muted-foreground">5</span>
              </div>
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Set monthly budgets (optional)</h4>
                <p class="text-[13px] text-muted-foreground">
                  Set a monthly cap per AI provider if you want to limit spend. When a cap is reached, runs for that
                  provider stop until the next month.
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- Marketing: Features -->
        <div>
          <h3 class="mb-3 text-sm font-semibold text-card-foreground">Features</h3>
          <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div class="flex items-start gap-3">
              <Icon name="lucide:gauge" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Site audit</h4>
                <p class="text-[13px] text-muted-foreground">
                  Checks titles, descriptions, links, structured data and sitemaps across your site and gives it a
                  score. It also shows whether search and AI crawlers are allowed in robots.txt and whether your
                  llms.txt file is valid. Basic mode checks the key site files and home page. A full crawl checks more
                  pages and needs a Firecrawl key.
                  <NuxtLink to="/marketing/audit" class="text-primary hover:underline"> Open site audit </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:sparkles" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">AI visibility</h4>
                <p class="text-[13px] text-muted-foreground">
                  Asks AI assistants the questions your customers ask, such as "best tool for collecting feedback", and
                  checks whether they mention your product and your competitors. Each prompt runs several times, so
                  results show a mention rate and share of voice rather than a single yes or no. Results come from the
                  provider APIs, so they approximate what people see in the consumer apps.
                  <NuxtLink to="/marketing/ai-visibility" class="text-primary hover:underline">
                    Open AI visibility
                  </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:search" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Search</h4>
                <p class="text-[13px] text-muted-foreground">
                  Connect Google Search Console to see clicks, impressions, average position and top queries for your
                  verified site. Data is synced daily and shown alongside your audit results. Only sites you have
                  verified can be connected.
                  <NuxtLink to="/marketing/search" class="text-primary hover:underline"> Open search </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:at-sign" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Mentions</h4>
                <p class="text-[13px] text-muted-foreground">
                  Finds posts on Hacker News, Reddit and Bluesky that mention your brand, competitors or problem
                  keywords. Triage each mention as new, seen or dismissed, or escalate it to an inbox conversation
                  (needs Inbox enabled). A daily email digest summarises new mentions. You can turn the digest off in
                  your notification settings.
                  <NuxtLink to="/marketing/mentions" class="text-primary hover:underline"> Open mentions </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:megaphone" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Announcements</h4>
                <p class="text-[13px] text-muted-foreground">
                  When you publish a changelog entry, Veerify drafts posts for X, LinkedIn, Bluesky and your newsletter.
                  You can edit or regenerate each draft. Nothing is ever posted automatically. You copy the text and
                  post it yourself.
                  <NuxtLink to="/marketing/announcements" class="text-primary hover:underline">
                    Open announcements
                  </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:star" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Reviews and testimonials</h4>
                <p class="text-[13px] text-muted-foreground">
                  Off by default for each product. When turned on, it can email customers who gave a high rating or
                  whose requested feature shipped, asking for a review or a testimonial. Only verified recipients are
                  contacted, each address at most once per cooldown period, and every email has an unsubscribe link.
                  Approved testimonials appear on your public wall.
                  <NuxtLink to="/marketing/reviews" class="text-primary hover:underline"> Open reviews </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:messages-square" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Customer language</h4>
                <p class="text-[13px] text-muted-foreground">
                  Finds the words customers use in feedback and inbox conversations, and turns them into keyword and
                  prompt suggestions. Feedback and inbox text is only sent to an AI provider after a workspace admin
                  gives consent, separately for each source. You can withdraw consent at any time.
                  <NuxtLink to="/marketing/language" class="text-primary hover:underline">
                    Open customer language
                  </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:target" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Competitors</h4>
                <p class="text-[13px] text-muted-foreground">
                  Watches public pages of competitors you have listed, such as pricing and changelog pages, and shows
                  what changed. Pages are checked once a day. Veerify respects each site's robots.txt and never fetches
                  a page that robots.txt blocks. Competitor sites are never crawled beyond these pages.
                  <NuxtLink to="/marketing/competitors" class="text-primary hover:underline">
                    Open competitors
                  </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:rocket" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Launch kit</h4>
                <p class="text-[13px] text-muted-foreground">
                  A checklist of launch sites and directories, such as Product Hunt, BetaList, AlternativeTo and G2,
                  with a submission link for each. Track each one as to do, in progress, submitted, live, rejected or
                  skipped. You can add your own directories.
                  <NuxtLink to="/marketing/launch" class="text-primary hover:underline"> Open launch kit </NuxtLink>
                </p>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <Icon name="lucide:list-checks" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <h4 class="mb-0.5 text-sm font-medium text-card-foreground">Changelog</h4>
                <p class="text-[13px] text-muted-foreground">
                  Write release notes with labels such as new, improved and fixed, and link each entry to the feedback
                  it ships. Entries start as drafts and are published when you are ready. Published entries appear on
                  your public changelog page and in an RSS feed.
                  <NuxtLink to="/dashboard/changelog" class="text-primary hover:underline"> Open changelog </NuxtLink>
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- Marketing: Privacy and Costs -->
        <div>
          <h3 class="mb-3 text-sm font-semibold text-card-foreground">Privacy and costs</h3>
          <ul class="list-disc pl-5 space-y-2 text-sm text-muted-foreground">
            <li>
              A basic audit fetches your robots.txt, llms.txt, sitemap and home page directly from Veerify. A full crawl
              sends your site to Firecrawl (your key, or the one set by the install), which fetches the pages.
              Competitor pages are fetched directly from Veerify, once a day.
            </li>
            <li>
              Prompts, brand names and product facts are sent to the AI provider you chose when you run AI visibility or
              announcement drafts. Feedback and inbox text is sent only if you have given consent in Customer language.
            </li>
            <li>
              LLM costs are billed by your own provider accounts, because you bring your own keys. Veerify does not
              charge for AI usage. The usage card shows estimates based on token counts. Your provider's invoice is the
              accurate figure.
            </li>
            <li>
              Retention: mention excerpts are kept 180 days, competitor changes 12 months. After 180 days a review
              request is anonymised (the email address and name are removed; only a keyed, irreversible fingerprint of
              the address is kept so unsubscribe and withdraw links keep working and the person is not asked again), and
              a testimonial author's email address is removed the same way. Requests still waiting after 30 days expire.
              Turning Marketing off hides your data but does not delete it.
            </li>
            <li>
              In Workspace settings, Data &amp; privacy lets workspace admins erase a person's data by email, export a
              project's Marketing data as a JSON file, and delete it permanently. People who sent a testimonial can
              remove it from the public page with the link in their email, also after the 180 days.
            </li>
          </ul>
        </div>

        <!-- Marketing: Self-hosters -->
        <div>
          <h3 class="mb-1.5 text-sm font-semibold text-card-foreground">Marketing for self-hosters</h3>
          <p class="text-[13px] text-muted-foreground">
            Every Marketing feature works on a self-hosted install. Set <code>SECRETS_ENCRYPTION_KEY</code> so
            workspaces can save their own keys. The other settings are optional and each one unlocks a single
            capability, such as <code>FIRECRAWL_API_KEY</code> for full crawls or <code>REDDIT_CLIENT_ID</code> for
            Reddit mentions. The Marketing environment variables table in the project README lists them all. Workspace
            settings, Integrations also shows which integrations are configured.
          </p>
        </div>
      </div>
    </SettingsSection>

    <!-- Contact Support -->
    <Empty class="rounded-lg bg-muted/50 md:p-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon name="lucide:headphones" />
        </EmptyMedia>
        <EmptyTitle>Still need help?</EmptyTitle>
        <EmptyDescription>Our support team is here to help you get the most out of Veerify</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div class="flex justify-center gap-2">
          <Button>
            <Icon name="lucide:message-circle" class="h-4 w-4" />
            Start Live Chat
          </Button>
          <Button variant="outline">
            <Icon name="lucide:mail" class="h-4 w-4" />
            Send Email
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  </PageContainer>
</template>

<script>
export default {
  name: 'HelpPage',
  created() {
    useHead({ title: 'Help' })
  },
}
</script>
