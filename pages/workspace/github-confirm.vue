<template>
  <PageContainer width="narrow" data-testid="github-confirm-page">
    <PageHeader title="Connect GitHub" description="Confirm the GitHub account to connect to this workspace" />

    <Card>
      <CardContent class="space-y-4 p-6">
        <div v-if="isLoading" class="space-y-3">
          <Skeleton class="h-5 w-3/4" />
          <Skeleton class="h-9 w-40" />
        </div>

        <div v-else-if="error" class="space-y-3" data-testid="github-confirm-error">
          <p class="text-sm text-destructive">{{ error }}</p>
          <div class="flex gap-2">
            <Button variant="outline" size="sm" @click="load">Retry</Button>
            <Button variant="ghost" size="sm" as-child>
              <NuxtLink to="/workspace?tab=github">Back to Workspace settings</NuxtLink>
            </Button>
          </div>
        </div>

        <div v-else class="space-y-4">
          <p class="text-sm" data-testid="github-confirm-text">
            Connect the GitHub {{ pending.accountType === 'Organization' ? 'organization' : 'account' }}
            <strong>{{ pending.accountLogin }}</strong> to the workspace <strong>{{ pending.workspaceName }}</strong
            >?
          </p>
          <p class="text-xs text-muted-foreground">
            GitHub came back without confirming this is the install you started here. Only continue if you expected this
            account. GitHub then checks that you administer it.
          </p>
          <div class="flex gap-2">
            <Button :disabled="confirming" data-testid="github-confirm-continue" @click="confirm">
              <Icon v-if="confirming" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Continue
            </Button>
            <Button variant="outline" as-child data-testid="github-confirm-cancel">
              <NuxtLink to="/workspace?tab=github&github=cancelled">Cancel</NuxtLink>
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  </PageContainer>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'

/**
 * GitHub's Setup redirect came back without the install flow's state (for example after saving an existing
 * installation's settings): nothing continues until the user confirms the account here.
 */
export default {
  name: 'GithubConfirmPage',

  data() {
    return { isLoading: true, error: null, pending: null, confirming: false }
  },

  created() {
    useHead({ title: 'Connect GitHub' })
  },

  mounted() {
    this.load()
  },

  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch('/api/github/app/pending')
        this.pending = response.data
      } catch (err) {
        this.error = apiErrorMessage(err, 'Nothing is waiting to be connected. Start again from Workspace settings.')
      } finally {
        this.isLoading = false
      }
    },

    async confirm() {
      this.confirming = true
      try {
        const response = await $fetch('/api/github/app/confirm', { method: 'POST' })
        window.location.assign(response.data.url)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not continue connecting GitHub')
        this.confirming = false
      }
    },
  },
}
</script>
