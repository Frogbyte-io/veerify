<template>
  <div class="mx-auto w-full max-w-3xl space-y-4" data-testid="epic-full">
    <div v-if="epicLoading && !epic" class="space-y-4" data-testid="epic-full-loading">
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-32 w-full" />
    </div>
    <div v-else-if="epicNotFound" class="space-y-3 py-10 text-center" data-testid="epic-not-found">
      <p class="font-medium">Epic not found</p>
      <Button variant="outline" size="sm" @click="go(epicsListLink)">Go to epics</Button>
    </div>
    <div v-else-if="epicError" class="space-y-3 py-6 text-center text-sm" data-testid="epic-full-error">
      <p class="text-destructive">{{ epicError }}</p>
      <Button variant="outline" size="sm" @click="loadEpic()">Retry</Button>
    </div>
    <template v-else-if="epic">
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <!-- The key is in the page's header (or the large view's bar). -->
        <span>Epic</span>
        <div class="ml-auto flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            :disabled="epicBusy.status"
            data-testid="epic-full-close-epic"
            @click="saveEpic({ status: epic.status === 'closed' ? 'open' : 'closed' })"
          >
            <Icon :name="epic.status === 'closed' ? 'lucide:rotate-ccw' : 'lucide:check'" class="mr-1.5 h-4 w-4" />
            {{ epic.status === 'closed' ? 'Reopen' : 'Close epic' }}
          </Button>
          <Button
            size="sm"
            variant="outline"
            class="text-destructive"
            :disabled="deleting"
            data-testid="epic-delete"
            @click="showDelete = true"
          >
            <Icon name="lucide:trash-2" class="mr-1.5 h-4 w-4" />Delete
          </Button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <TaskEpicIcon :size="22" />
        <Input
          v-model="titleDraft"
          class="h-11 flex-1 border-transparent px-2 text-xl font-semibold shadow-none hover:border-input md:text-xl"
          maxlength="200"
          aria-label="Title"
          data-testid="epic-title"
          @keydown.enter.prevent="$event.target.blur()"
          @blur="saveTitle"
        />
      </div>

      <TaskEpicBody
        :epic="epic"
        :tasks="epicTasks"
        :members="epicMembers"
        :areas="epicAreas"
        :epics="projectEpics"
        :api="epicApi"
        :busy="epicBusy"
        :can-manage="canManage"
        :reload-token="reloadToken"
        @save="saveEpic"
        @open-task="openTask"
        @open-epic="openEpic"
        @add-task="showCreate = true"
        @from-library="showLibrary = true"
        @open-map="openMap"
      >
        <template #description>
          <TaskDescriptionSummary
            v-if="!editingDescription && epic.summary && epic.description"
            :summary="epic.summary"
          />
          <TaskDescriptionClamp
            v-if="!editingDescription"
            :lines="epic.summary ? 6 : 0"
            :reset-key="epic.id"
            testid="epic-description-clamp"
          >
            <TaskMentionText
              v-if="epic.description"
              class="cursor-text rounded-md border border-transparent px-3 py-2 hover:border-input"
              :text="epic.description"
              :members="epicMembers"
              data-testid="epic-description"
              @click="onDescriptionClick"
            />
            <button
              v-else
              type="button"
              class="w-full rounded-md border border-dashed px-3 py-2 text-left text-sm text-muted-foreground hover:border-input"
              data-testid="epic-description-add"
              @click="startDescription"
            >
              Add a description: the goal, scope and what done means.
            </button>
          </TaskDescriptionClamp>
          <template v-else>
            <TaskMentionTextarea
              ref="descriptionEditor"
              v-model="descriptionDraft"
              :members="epicMembers"
              accept-images
              textarea-class="min-h-[200px]"
              placeholder="The goal, scope and what done means (markdown). Type @ to mention someone."
              testid="epic-description-input"
              @images="onDescriptionImages"
            />
            <div class="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                :disabled="imageUploads > 0 || epicBusy.description"
                data-testid="epic-description-save"
                @click="saveDescription"
              >
                Save
              </Button>
              <Button size="sm" variant="ghost" :disabled="imageUploads > 0" @click="editingDescription = false"
                >Cancel</Button
              >
              <Button
                size="sm"
                variant="ghost"
                class="text-muted-foreground"
                :disabled="imageUploads > 0"
                data-testid="epic-description-add-image"
                @click="$refs.imageInput?.click()"
              >
                <Icon
                  :name="imageUploads > 0 ? 'lucide:loader-2' : 'lucide:image-plus'"
                  :class="['mr-1.5 h-3.5 w-3.5', imageUploads > 0 ? 'animate-spin' : '']"
                />
                {{ imageUploads > 0 ? 'Uploading…' : 'Add image' }}
              </Button>
              <input
                ref="imageInput"
                type="file"
                :accept="imageAccept"
                multiple
                class="sr-only"
                tabindex="-1"
                @change="onPickImages"
              />
            </div>
          </template>
        </template>
      </TaskEpicBody>

      <!-- Full view only: who changed what. -->
      <section class="space-y-2" data-testid="epic-activity">
        <h2 class="text-sm font-semibold">Activity</h2>
        <p v-if="activityError" class="text-sm text-destructive">
          {{ activityError }} <button type="button" class="underline" @click="loadActivity">Retry</button>
        </p>
        <ul v-else class="space-y-1 text-xs text-muted-foreground">
          <li v-for="row in activity" :key="row.id" :data-testid="`epic-activity-${row.kind}`">
            <span class="font-medium text-foreground">{{ row.actor?.name || 'Someone' }}</span>
            {{ activityText(row) }} · {{ formatTime(row.createdAt) }}
          </li>
          <li v-if="!activity.length && !activityLoading">No activity yet.</li>
        </ul>
      </section>
    </template>

    <Dialog :open="showDelete" @update:open="showDelete = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete epic</DialogTitle>
          <DialogDescription
            >Delete {{ epic?.key }} "{{ epic?.title }}"? Its tasks stay, without an epic.</DialogDescription
          >
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDelete = false">Cancel</Button>
          <Button variant="destructive" :disabled="deleting" data-testid="epic-delete-confirm" @click="remove"
            >Delete</Button
          >
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <TaskQuickCreateDialog
      v-if="epic"
      v-model:open="showCreate"
      :project-id="projectId"
      :default-epic-id="epic.id"
      lists-project-id=""
      @created="loadEpic({ quiet: true })"
    />
    <TaskLibraryDialog
      v-if="epic"
      v-model:open="showLibrary"
      :projects="libraryProjects"
      :default-project-id="projectId"
      :default-epic-id="epic.id"
      @added="loadEpic({ quiet: true })"
    />
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { epicActivityText, epicPageLink } from '~/lib/task-epic'
import taskEpicMixin from '~/lib/task-epic-mixin'
import {
  imageUploadPlaceholder,
  insertOnOwnLine,
  replacePlaceholder,
  stripUploadPlaceholders,
  TASK_IMAGE_ACCEPT,
  taskImageProblem,
} from '~/lib/task-images'

/**
 * The whole epic (Stage 12J): its page (`/tasks/epics/<key>`) and the Tasks page's large view (`embedded`, where
 * every navigation is asked of the host with `navigate`). The panel's content plus the title and description editors
 * (images pasted, dropped or picked), Close / Reopen, Delete and the activity history.
 */
export default {
  name: 'TaskEpicFullView',
  mixins: [taskEpicMixin],
  props: {
    epicKey: { type: String, required: true },
    projectId: { type: String, required: true },
    embedded: { type: Boolean, default: false },
    /** Whether the viewer administers the project (deletes any comment). */
    canManage: { type: Boolean, default: false },
    /** The project's name, for the library dialog's project choice. */
    projectName: { type: String, default: '' },
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['navigate', 'changed', 'deleted'],
  data() {
    return {
      titleDraft: '',
      descriptionDraft: '',
      editingDescription: false,
      imageUploads: 0,
      imageAccept: TASK_IMAGE_ACCEPT,
      activity: [],
      activityLoading: false,
      activityError: '',
      showDelete: false,
      deleting: false,
      showCreate: false,
      showLibrary: false,
    }
  },
  computed: {
    epicsListLink() {
      return { path: '/tasks/epics', query: { project: this.projectId } }
    },
    libraryProjects() {
      return [{ id: this.projectId, name: this.projectName || 'This project' }]
    },
  },
  watch: {
    'epic.title'(title) {
      if (title !== undefined && document.activeElement?.dataset?.testid !== 'epic-title') this.titleDraft = title
    },
    'epic.updatedAt'() {
      this.loadActivity()
    },
    reloadToken() {
      this.loadEpic({ quiet: true })
      // A deleted comment changes the activity, not the epic.
      this.loadActivity()
    },
  },
  async mounted() {
    await this.loadEpic()
    if (this.epic) this.titleDraft = this.epic.title
  },
  methods: {
    epicProjectId() {
      return this.projectId
    },
    epicRef() {
      return this.epicKey
    },
    async loadActivity() {
      if (!this.epicApi) return
      this.activityLoading = true
      try {
        const response = await $fetch(`${this.epicApi}/activity`)
        this.activity = response.data || []
        this.activityError = ''
      } catch (err) {
        this.activityError = apiErrorMessage(err, 'Could not load the activity')
      } finally {
        this.activityLoading = false
      }
    },
    activityText(row) {
      const lead = this.epicMembers.find((person) => person.userId === row.data?.to)
      return epicActivityText(row, () => lead?.name || 'someone')
    },
    formatTime(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
    go(location, options = {}) {
      if (this.embedded) this.$emit('navigate', location, options)
      else if (options.replace) this.$router.replace(location)
      else this.$router.push(location)
    },
    openTask(task) {
      this.go({ path: `/tasks/${task.key}`, query: { project: this.projectId } })
    },
    openEpic(target) {
      this.go(epicPageLink({ key: target.key, projectId: this.projectId }))
    },
    openMap() {
      this.go({ path: '/tasks', query: { project: this.projectId, layout: 'map', mapEpic: this.epic.key } })
    },
    async saveTitle() {
      const title = this.titleDraft.trim()
      if (!title) {
        this.titleDraft = this.epic.title
        return
      }
      if (title !== this.epic.title) await this.saveEpic({ title })
    },
    startDescription() {
      this.descriptionDraft = this.epic.description || ''
      this.editingDescription = true
    },
    /** A click on the text (not a link or an image) edits it. */
    onDescriptionClick(event) {
      if (event.target?.closest?.('a, img')) return
      this.startDescription()
    },
    async saveDescription() {
      const description = stripUploadPlaceholders(this.descriptionDraft)
      if (description === this.epic.description || (await this.saveEpic({ description }))) {
        this.editingDescription = false
      }
    },
    /** Images are uploaded for the epic and their markdown put where the caret was, each on its own line. */
    async onDescriptionImages({ files, start, end }) {
      const url = `${this.epicApi}/images`
      const accepted = files.filter((file) => {
        const problem = taskImageProblem(file)
        if (problem) toast.error(`${file.name || 'Image'}: ${problem}`)
        return !problem
      })
      if (!accepted.length) return
      const uploads = accepted.map((file) => ({ file, placeholder: imageUploadPlaceholder(file.name) }))
      const text = this.descriptionDraft || ''
      this.descriptionDraft = insertOnOwnLine(
        text,
        Math.min(start, text.length),
        Math.min(end, text.length),
        uploads.map((upload) => upload.placeholder).join('\n')
      ).text
      this.imageUploads++
      try {
        for (const { file, placeholder } of uploads) {
          let markdown = ''
          try {
            const response = await $fetch(url, {
              method: 'POST',
              body: file,
              headers: { 'content-type': file.type },
              query: { name: file.name || 'image' },
            })
            markdown = response.data.markdown
          } catch (err) {
            toast.error(apiErrorMessage(err, 'Could not upload the image'))
          }
          this.descriptionDraft = replacePlaceholder(this.descriptionDraft || '', placeholder, markdown)
        }
      } finally {
        this.imageUploads--
      }
    },
    onPickImages(event) {
      const files = [...(event.target.files || [])]
      event.target.value = ''
      if (!files.length) return
      const text = this.descriptionDraft || ''
      const at = this.$refs.descriptionEditor?.selection?.() || { start: text.length, end: text.length }
      this.onDescriptionImages({ files, ...at })
    },
    async remove() {
      this.deleting = true
      try {
        await $fetch(this.epicApi, { method: 'DELETE' })
        this.showDelete = false
        this.$emit('deleted')
        this.go(this.epicsListLink, { deleted: true, replace: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the epic'))
      } finally {
        this.deleting = false
      }
    },
  },
}
</script>
