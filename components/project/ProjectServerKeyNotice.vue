<template>
  <p class="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="project-server-key-notice">
    <Icon name="lucide:key-round" class="mt-0.5 h-3.5 w-3.5 shrink-0" />
    <span v-if="isAdmin">
      Uses a project server key: manage keys in
      <NuxtLink to="/project/settings?tab=api-keys" class="underline hover:no-underline"
        >Project settings → API keys</NuxtLink
      >. Keep it on your server, never in browser code.
    </span>
    <span v-else>
      Uses a project server key, which a project admin creates in Project settings → API keys. Keep it on your server,
      never in browser code.
    </span>
  </p>
</template>

<script>
/** The one-line pointer that tools taking a server key (Inbox forms, Newsletter) show instead of their own key list. */
export default {
  name: 'ProjectServerKeyNotice',
  props: {
    // The API keys tab is for project admins; members are told who to ask instead of getting a link.
    isAdmin: { type: Boolean, default: true },
  },
}
</script>
