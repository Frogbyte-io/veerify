<template>
  <PageContainer data-testid="newsletter-settings-page">
    <PageHeader title="Newsletter settings" description="How people subscribe, and how their data is kept">
      <template #actions>
        <Button variant="outline" size="sm" as-child>
          <NuxtLink to="/newsletter/lists">
            <Icon name="lucide:list-checks" class="mr-2 h-4 w-4" />
            Lists
          </NuxtLink>
        </Button>
      </template>
    </PageHeader>

    <SettingsTabs
      v-if="isLoading || ready"
      :tabs="tabs"
      default-tab="signups"
      test-id-prefix="newsletter-settings"
      :loading="isLoading"
      :skeleton-count="2"
    >
      <template #default="{ active, warm }">
        <p
          v-if="!isAdmin"
          class="mb-4 flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground"
          data-testid="newsletter-settings-lock"
        >
          <Icon name="lucide:lock" class="h-4 w-4" />
          Project admins can change this.
        </p>

        <!-- Signups: every way in, list by list -->
        <div
          v-if="warm.includes('signups')"
          v-show="active === 'signups'"
          class="grid gap-6"
          data-testid="newsletter-settings-signups"
        >
          <div
            v-if="lists.length === 0"
            class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
          >
            No lists yet. <NuxtLink to="/newsletter/lists" class="underline">Create a list</NuxtLink> first; each list
            has its own signup options.
          </div>

          <template v-else>
            <SettingsSection
              title="Signup box on your public site"
              description="A subscribe box on the project's public site, for the lists you pick. Always double opt-in."
              data-testid="newsletter-settings-public-site"
            >
              <p
                v-if="!projectIsPublic"
                class="flex items-start gap-2 bg-muted/40 px-4 py-3 text-[13px] text-muted-foreground"
              >
                <Icon name="lucide:eye-off" class="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  This project is private, so it has no public site and the box doesn't show. Make the project public in
                  <NuxtLink to="/project/settings?tab=general" class="underline">Project settings</NuxtLink> to use it.
                </span>
              </p>
              <SettingsRow
                v-for="list in lists"
                :key="list.id"
                icon="lucide:list-checks"
                :label="list.name"
                :label-for="`newsletter-public-${list.id}`"
              >
                <Switch
                  :id="`newsletter-public-${list.id}`"
                  :model-value="list.showOnPublicSite"
                  :disabled="!isAdmin || !projectIsPublic || savingId === list.id"
                  :data-testid="`newsletter-settings-public-${list.slug}`"
                  @update:model-value="setPublic(list, $event)"
                />
              </SettingsRow>
            </SettingsSection>

            <SettingsSection
              title="Forms on your website"
              description="A form on your own site posts straight from the visitor's browser, with the list's public ID. Only the websites you allow can use it; there is a hidden spam field and a rate limit. No key needed. The snippet is under Connect on the Lists page."
              data-testid="newsletter-settings-website"
            >
              <SettingsRow
                v-for="list in lists"
                :key="list.id"
                icon="lucide:code"
                :label="list.name"
                :muted="!list.browserSignupsEnabled"
                data-testid="newsletter-settings-website-row"
              >
                <template #description>
                  <template v-if="list.browserSignupsEnabled">
                    {{
                      list.allowedOrigins.length ? list.allowedOrigins.join(', ') : 'On, but no websites allowed yet'
                    }}
                  </template>
                  <template v-else>Off</template>
                </template>
                <Button v-if="isAdmin" variant="ghost" size="sm" @click="openEditor(list)">
                  <Icon name="lucide:pencil" class="mr-1.5 h-3.5 w-3.5" />
                  Edit
                </Button>
              </SettingsRow>
            </SettingsSection>

            <SettingsSection
              description="Your backend calls POST /api/v1/newsletter/subscribers with a project server key. New subscribers get a confirmation email, unless the list lets your server attest consent your site already collected."
              data-testid="newsletter-settings-server"
            >
              <template #title>
                From your server
                <Badge variant="muted">Advanced</Badge>
              </template>
              <SettingsRow
                v-for="list in lists"
                :key="list.id"
                icon="lucide:server"
                :label="list.name"
                :description="`${list.slug} · ${list.apiConsentAllowed ? 'Server may confirm consent' : 'Always double opt-in'}`"
              >
                <Button v-if="isAdmin" variant="ghost" size="sm" @click="openEditor(list)">
                  <Icon name="lucide:pencil" class="mr-1.5 h-3.5 w-3.5" />
                  Edit
                </Button>
              </SettingsRow>
              <div class="px-4 py-3">
                <ProjectServerKeyNotice :is-admin="isAdmin" />
              </div>
            </SettingsSection>
          </template>
        </div>

        <!-- Privacy: what Veerify does with subscriber data (fixed rules, nothing to switch) -->
        <div
          v-if="warm.includes('privacy')"
          v-show="active === 'privacy'"
          class="grid gap-6"
          data-testid="newsletter-settings-privacy"
        >
          <SettingsSection
            title="Consent and data"
            description="These rules apply to every list and can't be switched off."
          >
            <SettingsRow
              icon="lucide:mail-check"
              label="Double opt-in"
              description="Everyone confirms by email before they get anything, except on lists where your server may confirm consent it collected itself."
            />
            <SettingsRow
              icon="lucide:history"
              label="Consent log"
              description="Every signup, confirmation and unsubscribe is recorded with the exact wording the person agreed to. See it on each subscriber."
            />
            <SettingsRow
              icon="lucide:timer"
              label="Unconfirmed signups"
              :description="`Deleted after ${pendingRetentionDays} days.`"
            />
            <SettingsRow
              icon="lucide:mail-x"
              label="Leaving is easy"
              description="Every email links a preference page where people can leave any list."
            />
          </SettingsSection>

          <SettingsSection
            title="Workspace-wide"
            description="Erasing a person everywhere, data exports and the do-not-email list are workspace-wide."
          >
            <SettingsRow icon="lucide:shield-check" label="Workspace settings → Data & privacy">
              <Button as-child variant="outline" size="sm">
                <NuxtLink to="/workspace?tab=privacy">Open</NuxtLink>
              </Button>
            </SettingsRow>
          </SettingsSection>
        </div>
      </template>
    </SettingsTabs>

    <div
      v-else-if="isAll"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
      data-testid="newsletter-settings-all-projects"
    >
      Newsletter settings belong to one project. Pick a project in the switcher to change its settings.
    </div>

    <NewsletterOff v-else-if="newsletterOff" :is-admin="isAdmin" />

    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <Icon name="lucide:alert-circle" class="mx-auto mb-3 h-6 w-6 text-destructive" />
      <p class="mb-1 text-sm font-medium">Could not load newsletter settings</p>
      <p class="mb-4 text-[13px] text-muted-foreground">{{ error }}</p>
      <Button variant="outline" @click="init">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Try again
      </Button>
    </div>

    <NewsletterListDialog
      v-if="projectSlug"
      v-model:open="editorOpen"
      :project-slug="projectSlug"
      :project-is-public="projectIsPublic"
      :products="products"
      :list="editing"
      @saved="init"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { NEWSLETTER_PENDING_RETENTION_DAYS } from '~/lib/newsletter'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'

/**
 * `/newsletter/settings`: how people can subscribe (public site box, website forms, server API) and the
 * fixed privacy rules. List options are edited with the same dialog as on the Lists page.
 */
export default {
  name: 'NewsletterSettingsPage',

  data() {
    return {
      tabs: [
        { id: 'signups', label: 'Signups', icon: 'lucide:user-plus' },
        { id: 'privacy', label: 'Privacy', icon: 'lucide:shield-check' },
      ],
      pendingRetentionDays: NEWSLETTER_PENDING_RETENTION_DAYS,
      projectSlug: '',
      projectIsPublic: false,
      products: [],
      isAdmin: false,
      newsletterOff: false,
      lists: [],
      isLoading: true,
      error: null,
      editorOpen: false,
      editing: null,
      savingId: null,
      loadToken: 0,
      isAll: false,
    }
  },

  computed: {
    ready() {
      return !this.isAll && !this.newsletterOff && !this.error && Boolean(this.projectSlug)
    },
  },

  created() {
    useHead({ title: 'Settings · Newsletter' })
  },

  async mounted() {
    await this.init()
    window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
  },

  beforeUnmount() {
    window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
  },

  methods: {
    async init() {
      const token = ++this.loadToken
      this.isLoading = this.lists.length === 0
      this.error = null
      this.newsletterOff = false
      this.isAll = false
      try {
        const context = await loadActiveProject()
        if (token !== this.loadToken) return
        if (!context?.project?.slug) {
          this.error = 'No active project found'
          return
        }
        // Another project: drop the previous project's lists so no row acts on the new one.
        if (context.project.slug !== this.projectSlug) {
          this.lists = []
          this.editorOpen = false
          this.editing = null
          this.isLoading = true
        }
        this.isAll = context.scope === 'all'
        if (this.isAll) return
        this.projectSlug = context.project.slug
        this.projectIsPublic = context.project.isPublic === true
        this.products = context.products || []
        this.isAdmin = context.project.role === 'admin'
        if (context.modules?.newsletterEnabled === false) {
          this.newsletterOff = true
          return
        }
        const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/lists`)
        if (token !== this.loadToken) return
        this.lists = response?.data?.lists || []
      } catch (err) {
        if (token !== this.loadToken) return
        if (apiErrorStatus(err) === 403 && /off/i.test(apiErrorMessage(err, ''))) {
          this.newsletterOff = true
        } else {
          this.error = apiErrorMessage(err, 'Something went wrong. Please try again.')
        }
      } finally {
        if (token === this.loadToken) this.isLoading = false
      }
    },

    openEditor(list) {
      this.editing = list
      this.editorOpen = true
    },

    async setPublic(list, value) {
      this.savingId = list.id
      try {
        await $fetch(`/api/projects/${this.projectSlug}/newsletter/lists/${list.id}`, {
          method: 'PUT',
          body: { showOnPublicSite: value },
        })
        list.showOnPublicSite = value
        toast.success(
          value ? `${list.name} is offered on your public site` : `${list.name} removed from your public site`
        )
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the list.'))
      } finally {
        this.savingId = null
      }
    },
  },
}
</script>
