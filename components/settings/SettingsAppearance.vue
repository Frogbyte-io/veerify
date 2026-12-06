<template>
  <SettingsSection title="Appearance" description="Customize the look and feel of your interface." padded>
    <div class="space-y-4">
      <p class="text-sm font-medium">Theme</p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <button
          type="button"
          :class="[
            'relative rounded-md border p-3 text-left transition-colors',
            isClient && currentTheme === 'light' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
          ]"
          @click="setColorMode('light')"
        >
          <div
            v-if="isClient && currentTheme === 'light'"
            class="absolute top-2 right-2 flex h-4 w-4 items-center justify-center rounded-full bg-primary"
          >
            <Icon name="lucide:check" class="h-2.5 w-2.5 text-primary-foreground" />
          </div>
          <div class="space-y-1.5">
            <div class="h-7 w-full rounded border border-gray-200 bg-white" />
            <div class="h-3 w-full rounded bg-gray-100" />
            <div class="h-3 w-2/3 rounded bg-gray-100" />
          </div>
          <p class="mt-2.5 text-sm font-medium">Light</p>
        </button>

        <button
          type="button"
          :class="[
            'relative rounded-md border p-3 text-left transition-colors',
            isClient && currentTheme === 'dark' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
          ]"
          @click="setColorMode('dark')"
        >
          <div
            v-if="isClient && currentTheme === 'dark'"
            class="absolute top-2 right-2 flex h-4 w-4 items-center justify-center rounded-full bg-primary"
          >
            <Icon name="lucide:check" class="h-2.5 w-2.5 text-primary-foreground" />
          </div>
          <div class="space-y-1.5">
            <div class="h-7 w-full rounded border border-gray-700 bg-gray-800" />
            <div class="h-3 w-full rounded bg-gray-700" />
            <div class="h-3 w-2/3 rounded bg-gray-700" />
          </div>
          <p class="mt-2.5 text-sm font-medium">Dark</p>
        </button>

        <button
          type="button"
          :class="[
            'relative rounded-md border p-3 text-left transition-colors',
            isClient && currentTheme === 'system' ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
          ]"
          @click="setColorMode('system')"
        >
          <div
            v-if="isClient && currentTheme === 'system'"
            class="absolute top-2 right-2 flex h-4 w-4 items-center justify-center rounded-full bg-primary"
          >
            <Icon name="lucide:check" class="h-2.5 w-2.5 text-primary-foreground" />
          </div>
          <div class="space-y-1.5">
            <div class="h-7 w-full rounded border border-gray-300 bg-gradient-to-r from-white to-gray-800" />
            <div class="h-3 w-full rounded bg-gradient-to-r from-gray-100 to-gray-700" />
            <div class="h-3 w-2/3 rounded bg-gradient-to-r from-gray-100 to-gray-700" />
          </div>
          <p class="mt-2.5 text-sm font-medium">System</p>
        </button>
      </div>

      <div class="flex items-start gap-3 rounded-md bg-muted px-3 py-2.5">
        <Icon name="lucide:info" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div>
          <p class="text-sm font-medium">Current setting: {{ isClient ? currentTheme : 'loading...' }}</p>
          <p class="mt-0.5 text-[13px] text-muted-foreground">
            <span v-if="isClient && currentTheme === 'system'">
              Automatically switches between light and dark mode based on your system preference.
            </span>
            <span v-else-if="isClient && currentTheme === 'light'">
              Always use light mode regardless of system preference.
            </span>
            <span v-else-if="isClient && currentTheme === 'dark'">
              Always use dark mode regardless of system preference.
            </span>
            <span v-else-if="!isClient"> Loading theme preferences... </span>
          </p>
        </div>
      </div>
    </div>
  </SettingsSection>
</template>

<script>
export default {
  name: 'SettingsAppearance',
  data() {
    return {
      isClient: false,
      colorMode: null,
    }
  },
  computed: {
    currentTheme() {
      return this.colorMode?.preference || 'system'
    },
  },
  mounted() {
    this.isClient = true
    this.colorMode = useColorMode()
  },
  methods: {
    setColorMode(mode) {
      if (this.colorMode) {
        this.colorMode.preference = mode
      }
    },
  },
}
</script>
