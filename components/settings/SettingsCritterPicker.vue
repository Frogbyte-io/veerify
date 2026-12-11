<template>
  <Dialog :open="open" @update:open="(value) => !value && close()">
    <DialogContent class="sm:max-w-[520px]" data-testid="critter-picker">
      <DialogHeader>
        <DialogTitle>Pick a critter</DialogTitle>
        <DialogDescription>Shuffle until one feels like you. Everyone in your workspaces sees it.</DialogDescription>
      </DialogHeader>

      <div class="flex items-center gap-4">
        <img :src="previewUrl" alt="Selected critter" class="h-20 w-20 shrink-0 rounded-full" />
        <div class="space-y-2">
          <p class="text-sm font-medium">Finish</p>
          <div class="flex gap-1" role="radiogroup" aria-label="Finish">
            <Button
              v-for="option in finishes"
              :key="option.value"
              type="button"
              size="sm"
              role="radio"
              :variant="finish === option.value ? 'secondary' : 'ghost'"
              :aria-checked="finish === option.value ? 'true' : 'false'"
              :disabled="isSaving"
              :data-testid="`critter-finish-${option.value}`"
              @click="finish = option.value"
            >
              {{ option.label }}
            </Button>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-4 gap-2 sm:grid-cols-6" role="radiogroup" aria-label="Critters">
        <button
          v-for="(seed, index) in seeds"
          :key="seed"
          type="button"
          role="radio"
          :aria-checked="seed === selected ? 'true' : 'false'"
          :aria-label="`Critter ${index + 1}`"
          :disabled="isSaving"
          :class="
            cn(
              'rounded-full p-0.5 outline-none ring-offset-background transition-shadow focus-visible:ring-2 focus-visible:ring-ring',
              seed === selected ? 'ring-2 ring-primary ring-offset-2' : 'hover:ring-2 hover:ring-border'
            )
          "
          data-testid="critter-option"
          @click="selected = seed"
        >
          <img :src="thumbnails[seed]" alt="" class="aspect-square w-full rounded-full" />
        </button>
      </div>

      <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
      <DialogFooter class="gap-2 sm:justify-between">
        <Button type="button" variant="outline" :disabled="isSaving" data-testid="critter-shuffle" @click="shuffle">
          <Icon name="lucide:shuffle" class="h-4 w-4" />
          Shuffle
        </Button>
        <div class="flex gap-2">
          <Button type="button" variant="ghost" :disabled="isSaving" @click="close">Cancel</Button>
          <Button type="button" :disabled="isSaving || !selected" data-testid="critter-save" @click="save">
            <Icon v-if="isSaving" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Use this critter
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  CRITTER_FINISH_LABELS,
  CRITTER_FINISHES,
  critterDataUrl,
  parseCritterAvatarUrl,
  randomCritterSeed,
} from '~/lib/critter-avatar'
import { setUserCritterAvatar } from '~/lib/user-avatar'
import { cn } from '~/lib/utils'

const CHOICES = 12

export default {
  name: 'SettingsCritterPicker',

  props: {
    open: { type: Boolean, default: false },
    /** The user's image now: a critter starts selected, in its finish. */
    currentImage: { type: String, default: null },
  },

  emits: ['update:open', 'saved'],

  data() {
    return {
      seeds: [],
      selected: '',
      finish: 'flat',
      isSaving: false,
      error: '',
    }
  },

  computed: {
    finishes() {
      return CRITTER_FINISHES.map((value) => ({ value, label: CRITTER_FINISH_LABELS[value] }))
    },
    /** Drawn in the browser, so shuffling is instant (the server draws the same picture once saved). */
    thumbnails() {
      return Object.fromEntries(this.seeds.map((seed) => [seed, critterDataUrl(seed, this.finish)]))
    },
    previewUrl() {
      return this.selected ? critterDataUrl(this.selected, this.finish) : ''
    },
  },

  watch: {
    open: {
      immediate: true,
      handler(value) {
        if (value) this.reset()
      },
    },
  },

  methods: {
    cn,

    reset() {
      const current = parseCritterAvatarUrl(this.currentImage)
      this.error = ''
      this.finish = current?.finish ?? 'flat'
      this.seeds = [...(current ? [current.seed] : []), ...this.freshSeeds(current ? CHOICES - 1 : CHOICES)]
      this.selected = this.seeds[0]
    },

    freshSeeds(count) {
      return Array.from({ length: count }, () => randomCritterSeed())
    },

    shuffle() {
      // The selected one stays, first, so shuffling never loses it.
      this.seeds = [this.selected, ...this.freshSeeds(CHOICES - 1)]
    },

    async save() {
      this.isSaving = true
      this.error = ''
      try {
        const image = await setUserCritterAvatar(this.selected, this.finish)
        this.isSaving = false
        this.$emit('saved', image)
        toast.success('Avatar updated')
        this.close()
      } catch (error) {
        this.isSaving = false
        this.error = apiErrorMessage(error, 'Could not update your avatar')
      }
    },

    close() {
      if (!this.isSaving) this.$emit('update:open', false)
    },
  },
}
</script>
