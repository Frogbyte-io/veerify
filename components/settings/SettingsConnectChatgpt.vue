<template>
  <SettingsSection
    data-testid="connect-chatgpt"
    title="Connect ChatGPT"
    description="Let ChatGPT (or a dot) read feedback, manage tasks and help with the Inbox, with only the permissions you pick."
  >
    <div class="grid gap-4 px-4 py-3">
      <div class="grid gap-1.5">
        <Label for="connect-chatgpt-url">Veerify MCP server URL</Label>
        <div class="flex gap-2">
          <Input
            id="connect-chatgpt-url"
            :model-value="mcpUrl"
            readonly
            class="font-mono text-[13px]"
            data-testid="connect-chatgpt-url"
            @focus="$event.target.select()"
          />
          <Button variant="outline" size="sm" data-testid="connect-chatgpt-copy" @click="copy">
            <Icon :name="copied ? 'lucide:check' : 'lucide:copy'" class="h-4 w-4" />
            {{ copied ? 'Copied' : 'Copy' }}
          </Button>
        </div>
      </div>
      <ol class="grid list-decimal gap-1 pl-5 text-sm text-muted-foreground" data-testid="connect-chatgpt-steps">
        <li>Open ChatGPT's Plugins page and choose <strong>+</strong> → <strong>Add custom MCP server</strong>.</li>
        <li>Name it Veerify, paste the URL above, pick <strong>OAuth</strong>, and create it.</li>
        <li>ChatGPT sends you to Veerify: choose what it may do and which projects, then Allow.</li>
      </ol>
      <div class="flex flex-wrap items-center gap-3">
        <Button as-child size="sm" data-testid="connect-chatgpt-open">
          <a :href="pluginsUrl" target="_blank" rel="noopener noreferrer">
            <Icon name="lucide:external-link" class="h-4 w-4" />
            Open ChatGPT
          </a>
        </Button>
        <p class="text-xs text-muted-foreground">
          Custom MCP servers need a ChatGPT plan that allows them (OpenAI documents Business and Enterprise/Edu, on the
          web).
        </p>
      </div>
    </div>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'

/** The documented place to add a custom MCP server (help.openai.com 12584461). No pre-filling link is documented. */
const CHATGPT_PLUGINS_URL = 'https://chatgpt.com/plugins'

export default {
  name: 'SettingsConnectChatgpt',
  data() {
    return { origin: '', copied: false, pluginsUrl: CHATGPT_PLUGINS_URL }
  },
  computed: {
    mcpUrl() {
      return `${this.origin}/mcp`
    },
  },
  mounted() {
    this.origin = window.location.origin
  },
  methods: {
    async copy() {
      try {
        await navigator.clipboard.writeText(this.mcpUrl)
        this.copied = true
        setTimeout(() => (this.copied = false), 2000)
      } catch {
        toast.error('Copy failed; select the URL and copy it')
      }
    },
  },
}
</script>
