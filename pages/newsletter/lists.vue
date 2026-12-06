<template>
  <PageContainer data-testid="newsletter-lists-page">
    <PageHeader title="Lists" description="What people can subscribe to, and how they sign up">
      <template #actions>
        <Button
          data-testid="newsletter-new-list"
          :disabled="isLoading || newsletterOff || !isAdmin"
          @click="openEditor(null)"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New list
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="space-y-3">
      <Skeleton v-for="i in 3" :key="i" class="h-24 w-full" />
    </div>

    <NewsletterOff v-else-if="newsletterOff" :is-admin="isAdmin" />

    <Card v-else-if="error">
      <CardContent class="py-8 text-center">
        <Icon name="lucide:alert-circle" class="mx-auto mb-3 h-8 w-8 text-destructive" />
        <p class="mb-2 font-medium">Could not load lists</p>
        <p class="mb-4 text-sm text-muted-foreground">{{ error }}</p>
        <Button variant="outline" @click="init">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Try again
        </Button>
      </CardContent>
    </Card>

    <Card v-else-if="lists.length === 0" data-testid="newsletter-lists-empty">
      <CardContent class="space-y-3 py-12 text-center">
        <Icon name="lucide:list-checks" class="mx-auto h-8 w-8 text-muted-foreground" />
        <p class="text-lg font-medium">No lists yet</p>
        <p class="mx-auto max-w-sm text-sm text-muted-foreground">
          {{
            isAdmin
              ? 'Create a list, then connect your website or turn on the signup box on your public site.'
              : 'Project admins can create lists.'
          }}
        </p>
      </CardContent>
    </Card>

    <div v-else class="space-y-3">
      <Card v-for="list in lists" :key="list.id" data-testid="newsletter-list-row" :data-list-slug="list.slug">
        <CardContent class="space-y-3 p-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <p class="truncate font-medium">{{ list.name }}</p>
                <Badge v-if="list.showOnPublicSite" variant="outline" class="text-xs">Public site</Badge>
                <Badge v-if="list.browserSignupsEnabled" variant="outline" class="text-xs">Website</Badge>
                <Badge v-if="list.apiConsentAllowed" variant="outline" class="text-xs">Server consent</Badge>
              </div>
              <p class="text-xs text-muted-foreground">
                <code>{{ list.slug }}</code> · {{ list.counts.confirmed }} subscribed ·
                {{ list.counts.pending }} waiting for confirmation · {{ list.counts.unsubscribed }} unsubscribed
              </p>
              <p v-if="list.description" class="text-sm text-muted-foreground">{{ list.description }}</p>
            </div>
            <div class="flex gap-1">
              <Button variant="ghost" size="sm" @click="connectId = connectId === list.id ? null : list.id">
                <Icon name="lucide:code" class="mr-1.5 h-4 w-4" />
                {{ connectId === list.id ? 'Hide' : 'Connect' }}
              </Button>
              <template v-if="isAdmin">
                <Button
                  variant="ghost"
                  size="sm"
                  :data-testid="`newsletter-list-edit-${list.slug}`"
                  @click="openEditor(list)"
                >
                  <Icon name="lucide:pencil" class="mr-1.5 h-4 w-4" />
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  class="text-destructive hover:text-destructive"
                  @click="deleting = list"
                >
                  <Icon name="lucide:trash-2" class="h-4 w-4" />
                  <span class="sr-only">Delete {{ list.name }}</span>
                </Button>
              </template>
            </div>
          </div>

          <div v-if="connectId === list.id" class="space-y-3" data-testid="newsletter-list-connect">
            <!-- The browser snippet first: it needs no secret, only the list's public ID and allowed websites -->
            <div v-if="list.browserSignupsEnabled" data-testid="newsletter-list-connect-browser">
              <p class="mb-1 text-xs font-medium">A form on your website</p>
              <pre
                class="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs"
                >{{ browserExample(list) }}</pre
              >
              <p class="mt-1 text-xs text-muted-foreground">
                Works from
                {{
                  list.allowedOrigins.length ? list.allowedOrigins.join(', ') : 'no websites yet: add yours in Edit'
                }}.
              </p>
            </div>
            <p v-else class="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              Website signups are off for this list.
              {{
                isAdmin ? 'Edit the list to turn them on and add your website.' : 'A project admin can turn them on.'
              }}
            </p>

            <details class="group border-t pt-3" data-testid="newsletter-list-connect-server">
              <summary class="cursor-pointer select-none text-xs font-medium">Advanced: from your server (API)</summary>
              <div class="mt-2 space-y-2">
                <p class="text-xs text-muted-foreground">
                  For sites that collect signups in their own backend. Send a project server key; never put it in a
                  browser.
                </p>
                <pre
                  class="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs"
                  >{{ serverExample(list) }}</pre
                >
                <ProjectServerKeyNotice :is-admin="isAdmin" />
              </div>
            </details>
            <p class="text-xs text-muted-foreground">
              Full reference: <NuxtLink to="/api-docs" class="underline hover:no-underline">API docs</NuxtLink>
              (Newsletter). All signup options:
              <NuxtLink to="/newsletter/settings" class="underline hover:no-underline">Newsletter settings</NuxtLink>.
            </p>
          </div>
        </CardContent>
      </Card>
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

    <Dialog :open="Boolean(deleting)" @update:open="(value) => !value && (deleting = null)">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Delete list</DialogTitle>
          <DialogDescription>
            Delete "{{ deleting?.name }}" with its {{ totalCount(deleting) }} subscriptions and their consent history?
            Signup forms that use it will stop working. This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="deleting = null">Cancel</Button>
          <Button variant="destructive" :disabled="isDeleting" @click="remove">
            <Icon v-if="isDeleting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'

export default {
  name: 'NewsletterListsPage',

  data() {
    return {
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
      deleting: null,
      isDeleting: false,
      connectId: null,
    }
  },

  created() {
    useHead({ title: 'Lists · Newsletter' })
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
      this.isLoading = this.lists.length === 0
      this.error = null
      this.newsletterOff = false
      try {
        const context = await loadActiveProject()
        if (!context?.project?.slug) {
          this.error = 'No active project found'
          return
        }
        this.projectSlug = context.project.slug
        this.projectIsPublic = context.project.isPublic === true
        this.products = context.products || []
        this.isAdmin = context.project.role === 'admin'
        if (context.modules?.newsletterEnabled === false) {
          this.newsletterOff = true
          return
        }
        const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/lists`)
        this.lists = response?.data?.lists || []
      } catch (err) {
        if (apiErrorStatus(err) === 403 && /off/i.test(apiErrorMessage(err, ''))) {
          this.newsletterOff = true
        } else {
          this.error = apiErrorMessage(err, 'Something went wrong. Please try again.')
        }
      } finally {
        this.isLoading = false
      }
    },

    openEditor(list) {
      this.editing = list
      this.editorOpen = true
    },

    async remove() {
      if (!this.deleting) return
      this.isDeleting = true
      try {
        await $fetch(`/api/projects/${this.projectSlug}/newsletter/lists/${this.deleting.id}`, { method: 'DELETE' })
        toast.success('List deleted')
        this.lists = this.lists.filter((list) => list.id !== this.deleting.id)
        this.deleting = null
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the list.'))
      } finally {
        this.isDeleting = false
      }
    },

    totalCount(list) {
      if (!list) return 0
      return list.counts.confirmed + list.counts.pending + list.counts.unsubscribed
    },

    origin() {
      return import.meta.client ? window.location.origin : ''
    },

    serverExample(list) {
      return `curl -X POST ${this.origin()}/api/v1/newsletter/subscribers \\
  -H "Authorization: Bearer vfy_srv_..." \\
  -H "Content-Type: application/json" \\
  -d '{"email":"kari@example.com","name":"Kari","lists":["${list.slug}"],"timezone":"Europe/Oslo"}'`
    },

    /** The snippet is pasted into someone's site, so the consent wording must arrive as text, not markup. */
    escapeHtml(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
    },

    browserExample(list) {
      return `<form method="post" action="${this.origin()}/api/public/newsletter/${list.publicId}/subscribe">
  <input type="email" name="email" required>
  <label><input type="checkbox" name="consent" required>
    ${this.escapeHtml(list.consentText)}</label>
  <input type="hidden" name="consent_version" value="${list.consentTextVersion}">
  <input type="text" name="_hp" hidden tabindex="-1" autocomplete="off">
  <button type="submit">Subscribe</button>
</form>`
    },
  },
}
</script>
