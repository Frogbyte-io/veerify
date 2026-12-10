<template>
  <div
    v-if="visible"
    class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2"
    data-testid="tasks-github-connect"
  >
    <Icon name="lucide:github" class="h-4 w-4 shrink-0" />
    <div class="min-w-0 flex-1 text-sm">
      <p class="flex items-center gap-1.5">
        <span>Connect GitHub to see your GitHub assignments in My tasks.</span>
        <TaskGithubHelp topic="Which issues?" testid="tasks-github-connect-help">
          <p>
            Only issues in GitHub repositories connected to a Veerify project you can open. Issues in other repositories
            are not included.
          </p>
          <p>
            Issues that are already tasks get you as an assignee. With Auto-import on for a repository, an issue
            assigned to you there becomes a Backlog task. Other issues can be picked in Import issues.
          </p>
          <p>From then on, assigning or unassigning on either side syncs to the other.</p>
        </TaskGithubHelp>
      </p>
      <p class="text-muted-foreground" data-testid="tasks-github-connect-scope">
        Covers issues in {{ repositoriesText }} connected to your Veerify projects.
      </p>
    </div>
    <div class="flex items-center gap-1">
      <Button size="sm" :disabled="busy" data-testid="tasks-github-connect-button" @click="connect">
        <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
        Connect GitHub
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="h-8 w-8"
        aria-label="Dismiss"
        data-testid="tasks-github-connect-dismiss"
        @click="dismiss"
      >
        <Icon name="lucide:x" class="h-4 w-4" />
      </Button>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { authClient } from '~/lib/auth-client'

const DISMISSED_KEY = 'veerify:tasks-github-connect-dismissed'

function readDismissed() {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * The Tasks page's prompt to connect GitHub: shown when the workspace has repositories connected to Tasks in projects
 * the viewer can open and the viewer has no GitHub account connected. Connecting brings issues already assigned to
 * them on GitHub into their tasks (`server/services/github/link-catchup.ts`). Dismissed per browser. Nothing shows
 * while it loads or when the check fails: it is a hint, not content.
 */
export default {
  name: 'TaskGithubConnectBanner',

  data() {
    return { state: null, dismissed: false, busy: false }
  },

  computed: {
    repositoriesText() {
      const count = this.state?.connectedRepositories || 0
      return count === 1 ? 'the 1 GitHub repository' : `the ${count} GitHub repositories`
    },
    visible() {
      const state = this.state
      return Boolean(state && state.available && !state.linked && state.connectedRepositories > 0 && !this.dismissed)
    },
  },

  mounted() {
    const result = this.$route.query.github
    if (result === 'linked') {
      toast.success(
        'GitHub connected. Tasks from connected repositories whose issues are assigned to you on GitHub are being assigned to you.'
      )
    } else if (result === 'link-failed') {
      toast.error('Connecting GitHub did not work. Is that GitHub account already used by another Veerify user?')
    }
    if (result) {
      const query = { ...this.$route.query }
      delete query.github
      this.$router.replace({ query })
    }
    this.dismissed = readDismissed()
    if (!this.dismissed) this.load()
  },

  methods: {
    async load() {
      try {
        const response = await $fetch('/api/tasks/github-account')
        this.state = response?.data ?? null
      } catch {
        this.state = null
      }
    },

    async connect() {
      this.busy = true
      try {
        const result = await authClient.linkSocial({
          provider: 'github',
          callbackURL: '/tasks?github=linked',
          errorCallbackURL: '/tasks?github=link-failed',
        })
        // On success the browser is on its way to GitHub.
        if (result?.error) {
          toast.error(result.error.message || 'Could not connect GitHub')
          this.busy = false
        }
      } catch {
        toast.error('Could not connect GitHub')
        this.busy = false
      }
    },

    dismiss() {
      this.dismissed = true
      try {
        window.localStorage.setItem(DISMISSED_KEY, '1')
      } catch {
        // Private mode: hidden for this visit only.
      }
    },
  },
}
</script>
