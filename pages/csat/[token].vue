<template>
  <NuxtLayout name="clean">
    <main class="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <section
        class="w-full max-w-xl rounded-lg border bg-card p-5 text-card-foreground sm:p-6"
        aria-live="polite"
        data-testid="csat-card"
      >
        <div class="flex items-center gap-2 font-mono text-[11px] font-medium tracking-wider text-muted-foreground">
          <Icon name="lucide:sparkles" class="h-4 w-4" />
          <span>VEE / FEEDBACK LOOP</span>
          <span class="h-px flex-1 bg-border" />
          <span class="flex items-center gap-1 text-success"
            ><span class="h-1.5 w-1.5 rounded-full bg-success" /> LIVE</span
          >
        </div>

        <div v-if="isLoading" class="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
          <Icon name="lucide:loader-2" class="h-6 w-6 animate-spin text-muted-foreground" />
          <p class="text-sm text-muted-foreground">Opening your private feedback link…</p>
        </div>

        <div v-else-if="errorMessage" class="flex min-h-64 flex-col items-center justify-center gap-2 text-center">
          <Icon name="lucide:link-2-off" class="mb-1 h-8 w-8 text-destructive" />
          <h1 class="text-xl font-semibold">This link is no longer available</h1>
          <p class="max-w-sm text-sm text-muted-foreground">{{ errorMessage }}</p>
        </div>

        <div
          v-else-if="isComplete"
          class="flex min-h-64 flex-col items-center justify-center gap-2 text-center"
          data-testid="csat-thanks"
        >
          <div class="mb-1 flex size-10 items-center justify-center rounded-lg bg-success/10 text-success">
            <Icon name="lucide:check" class="h-6 w-6" />
          </div>
          <p class="text-xs font-medium tracking-wider text-muted-foreground">SIGNAL RECEIVED</p>
          <h1 class="text-xl font-semibold">Thank you for the clarity.</h1>
          <p class="max-w-sm text-sm text-muted-foreground">
            Your response is attached to the support conversation. It helps the team tune the next reply.
          </p>
        </div>

        <div v-else-if="survey">
          <div class="mt-8 mb-6 max-w-lg">
            <p class="text-xs font-medium tracking-wider text-muted-foreground">A QUICK CHECK-IN</p>
            <h1 class="mt-2 text-2xl font-semibold tracking-tight text-balance">{{ survey.question }}</h1>
            <p class="mt-2 text-sm text-muted-foreground">
              One tap is all we need. Your answer goes straight to the support team.
            </p>
          </div>

          <div class="grid gap-2" :class="survey.scale === 'nps_10' ? 'grid-cols-6' : 'grid-cols-5'">
            <button
              v-for="rating in ratings"
              :key="rating"
              type="button"
              :class="[
                'flex flex-col items-center justify-center gap-0.5 rounded-md border bg-background transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60',
                survey.scale === 'nps_10' ? 'min-h-14' : 'min-h-16',
                selectedRating === rating
                  ? 'selected border-primary bg-primary/10 text-primary hover:bg-primary/10'
                  : '',
              ]"
              :aria-label="`Rate ${ratingLabel(rating)}`"
              :data-testid="`csat-rating-${rating}`"
              :disabled="isSubmitting"
              @click="submitRating(rating)"
            >
              <span class="font-mono text-lg font-semibold sm:text-xl">{{ ratingLabel(rating) }}</span>
              <span v-if="survey.scale === 'nps_10'" class="font-mono text-[9px] uppercase text-muted-foreground">
                {{ rating === 0 ? 'not likely' : rating === 10 ? 'very likely' : '' }}
              </span>
            </button>
          </div>

          <p v-if="submitError" class="mt-3 text-sm text-destructive">{{ submitError }}</p>
          <p
            v-if="isSubmitting"
            class="mt-3 flex items-center justify-center gap-1.5 text-[13px] text-muted-foreground"
          >
            <Icon name="lucide:loader-2" class="h-4 w-4 animate-spin" /> Saving your signal…
          </p>

          <form v-if="response?.status === 'comment_open'" class="mt-6 border-t pt-5" @submit.prevent="submitComment">
            <div class="flex flex-col items-start justify-between gap-2 sm:flex-row">
              <div>
                <p class="text-xs font-medium tracking-wider text-muted-foreground">OPTIONAL FOLLOW-UP</p>
                <h2 class="mt-1 text-[15px] font-semibold">
                  {{ survey.followUpQuestion || 'Want to tell us a little more?' }}
                </h2>
              </div>
              <Badge variant="success" class="font-mono">OPEN {{ commentWindowLabel }}</Badge>
            </div>
            <Textarea
              v-model="comment"
              data-testid="csat-comment"
              class="mt-3"
              maxlength="2000"
              rows="4"
              placeholder="The useful details are usually the small ones…"
              aria-label="Follow-up comment"
            />
            <div class="mt-2 flex items-center justify-between">
              <span class="font-mono text-xs text-muted-foreground">{{ comment.length }}/2000</span>
              <Button type="submit" data-testid="csat-comment-submit" :disabled="isSubmitting || !comment.trim()">
                {{ isSubmitting ? 'Sending…' : 'Send note' }}
                <Icon name="lucide:arrow-up-right" class="h-4 w-4" />
              </Button>
            </div>
          </form>
        </div>
      </section>

      <p class="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name="lucide:lock-keyhole" class="h-3.5 w-3.5" /> Private, one-time response link
      </p>
    </main>
  </NuxtLayout>
</template>

<script setup lang="ts">
type Survey = {
  scale: 'csat_5' | 'thumbs' | 'nps_10'
  question: string
  followUpQuestion: string | null
}

type ResponseState = {
  status: 'pending_rating' | 'comment_open' | 'complete'
  rating: number | null
  comment: string | null
  respondedAt: string | null
  commentWindowEndsAt: string | null
}

type CsatApiPayload = {
  data?: {
    survey?: Survey
    response?: ResponseState
  }
}

const route = useRoute()
const token = String(route.params.token || '')
const isLoading = ref(true)
const errorMessage = ref('')
const submitError = ref('')
const isSubmitting = ref(false)
const survey = ref<Survey | null>(null)
const response = ref<ResponseState | null>(null)
const selectedRating = ref<number | null>(null)
const comment = ref('')

const ratings = computed(() => {
  if (survey.value?.scale === 'thumbs') return [1, 2]
  if (survey.value?.scale === 'nps_10') return Array.from({ length: 11 }, (_, index) => index)
  return [1, 2, 3, 4, 5]
})

const isComplete = computed(() => response.value?.status === 'complete')

const commentWindowLabel = computed(() => {
  if (!response.value?.commentWindowEndsAt) return ''
  const endsAt = new Date(response.value.commentWindowEndsAt).getTime()
  const hours = Math.max(1, Math.ceil((endsAt - Date.now()) / 3_600_000))
  return hours < 24 ? `${hours}H` : `${Math.ceil(hours / 24)}D`
})

function ratingLabel(rating: number) {
  if (survey.value?.scale === 'thumbs') return rating === 2 ? 'Helpful' : 'Not helpful'
  return String(rating)
}

function readResponse(payload: CsatApiPayload) {
  survey.value = payload?.data?.survey || null
  response.value = payload?.data?.response || null
  selectedRating.value = response.value?.rating ?? null
  comment.value = response.value?.comment || ''
}

function readErrorMessage(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null || !('data' in error)) return fallback
  const data = error.data
  if (typeof data !== 'object' || data === null || !('error' in data)) return fallback
  const details = data.error
  if (typeof details !== 'object' || details === null || !('message' in details)) return fallback
  return typeof details.message === 'string' ? details.message : fallback
}

// Untyped call: the typed Nitro route map makes inference for this path exceed the instantiation depth limit.
const fetchCsat = $fetch as unknown as <T>(url: string, options?: { method?: 'POST'; body?: unknown }) => Promise<T>

async function loadSurvey() {
  try {
    const payload = await fetchCsat<CsatApiPayload>(`/api/public/csat/${encodeURIComponent(token)}`)
    readResponse(payload)

    const requestedRating = route.query.rating
    const parsedRating = typeof requestedRating === 'string' ? Number(requestedRating) : NaN
    if (
      import.meta.client &&
      response.value?.status === 'pending_rating' &&
      Number.isInteger(parsedRating) &&
      ratings.value.includes(parsedRating)
    ) {
      await submitRating(parsedRating)
    }
  } catch (error: unknown) {
    errorMessage.value = readErrorMessage(error, 'Please ask the support team for a fresh link.')
  } finally {
    isLoading.value = false
  }
}

async function submitRating(rating: number) {
  if (isSubmitting.value) return
  isSubmitting.value = true
  submitError.value = ''
  try {
    const payload = await fetchCsat<CsatApiPayload>(`/api/public/csat/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: { rating },
    })
    selectedRating.value = rating
    const refreshed = await fetchCsat<CsatApiPayload>(`/api/public/csat/${encodeURIComponent(token)}`)
    readResponse(refreshed)
    if (!response.value) readResponse(payload)
  } catch (error: unknown) {
    submitError.value = readErrorMessage(error, 'We could not save that signal. Please try again.')
  } finally {
    isSubmitting.value = false
  }
}

async function submitComment() {
  if (isSubmitting.value || !comment.value.trim()) return
  isSubmitting.value = true
  submitError.value = ''
  try {
    await fetchCsat<CsatApiPayload>(`/api/public/csat/${encodeURIComponent(token)}`, {
      method: 'POST',
      body: { comment: comment.value.trim() },
    })
    const refreshed = await fetchCsat<CsatApiPayload>(`/api/public/csat/${encodeURIComponent(token)}`)
    readResponse(refreshed)
  } catch (error: unknown) {
    submitError.value = readErrorMessage(error, 'We could not save your note. Please try again.')
  } finally {
    isSubmitting.value = false
  }
}

await loadSurvey()
</script>
