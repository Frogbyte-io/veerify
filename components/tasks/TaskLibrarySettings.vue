<template>
  <div class="space-y-6" data-testid="task-library-settings">
    <p class="text-sm text-muted-foreground">
      The task library belongs to the workspace: every project can add its tasks. Texts may use
      <code class="font-mono">{product}</code>, <code class="font-mono">{rev}</code> and
      <code class="font-mono">{folder}</code>, filled in when tasks are added.
    </p>

    <div v-if="isLoading" class="space-y-3">
      <Skeleton class="h-32 w-full" />
      <Skeleton class="h-48 w-full" />
    </div>

    <div v-else-if="error" class="rounded-md border px-4 py-6 text-center">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </div>

    <template v-else>
      <SettingsSection title="Kits" description="Groups of tasks added together, in this order.">
        <template #actions>
          <Button
            v-if="!hasStarter"
            size="sm"
            variant="outline"
            :disabled="busy"
            data-testid="task-library-starter"
            @click="addStarter"
          >
            Add starter hardware kit
          </Button>
          <Button size="sm" :disabled="busy" data-testid="task-library-new-kit" @click="openKit(null)">
            <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
            New kit
          </Button>
        </template>
        <div v-if="!library.kits.length" class="px-4 py-6 text-center text-sm text-muted-foreground">No kits yet.</div>
        <SettingsRow v-for="(kit, index) in library.kits" :key="kit.id" :data-testid="`task-library-kit-row-${index}`">
          <template #label>{{ kit.name }}</template>
          <template #description>
            {{ kit.blueprintIds.length }} {{ kit.blueprintIds.length === 1 ? 'task' : 'tasks' }}
            <template v-if="kit.description"> · {{ kit.description }}</template>
          </template>
          <div class="flex items-center">
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === 0"
              :aria-label="`Move ${kit.name} up`"
              @click="move('kits', kit, index - 1)"
            >
              <Icon name="lucide:arrow-up" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === library.kits.length - 1"
              :aria-label="`Move ${kit.name} down`"
              @click="move('kits', kit, index + 1)"
            >
              <Icon name="lucide:arrow-down" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :aria-label="`Edit kit ${kit.name}`"
              :data-testid="`task-library-kit-edit-${index}`"
              @click="openKit(kit)"
            >
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button
              v-if="mayDelete(kit)"
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :aria-label="`Delete kit ${kit.name}`"
              @click="deleteTarget = { kind: 'kits', item: kit, name: kit.name }"
            >
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Blueprints" description="Tasks with their checklists and links.">
        <template #actions>
          <Button size="sm" :disabled="busy" data-testid="task-library-new-blueprint" @click="openBlueprint(null)">
            <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
            New blueprint
          </Button>
        </template>
        <div v-if="!library.blueprints.length" class="px-4 py-6 text-center text-sm text-muted-foreground">
          No blueprints yet. Save a task with ⋯ → Save to library, or add one here.
        </div>
        <SettingsRow
          v-for="(blueprint, index) in library.blueprints"
          :key="blueprint.id"
          :data-testid="`task-library-blueprint-row-${index}`"
        >
          <template #label>{{ blueprint.title }}</template>
          <template #description>
            {{ countLabel(blueprint.checklist.length, 'check')
            }}{{ blueprint.links.length ? ` · ${countLabel(blueprint.links.length, 'link')}` : ''
            }}{{ blueprint.areaName ? ` · ${blueprint.areaName}` : '' }}
            <template v-if="kitNames(blueprint).length"> · {{ kitNames(blueprint).join(', ') }}</template>
          </template>
          <div class="flex items-center">
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === 0"
              :aria-label="`Move ${blueprint.title} up`"
              @click="move('blueprints', blueprint, index - 1)"
            >
              <Icon name="lucide:arrow-up" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === library.blueprints.length - 1"
              :aria-label="`Move ${blueprint.title} down`"
              @click="move('blueprints', blueprint, index + 1)"
            >
              <Icon name="lucide:arrow-down" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :aria-label="`Edit ${blueprint.title}`"
              :data-testid="`task-library-blueprint-edit-${index}`"
              @click="openBlueprint(blueprint)"
            >
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button
              v-if="mayDelete(blueprint)"
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :aria-label="`Delete ${blueprint.title}`"
              @click="deleteTarget = { kind: 'blueprints', item: blueprint, name: blueprint.title }"
            >
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>
    </template>

    <!-- Blueprint editor -->
    <Dialog :open="Boolean(blueprintForm)" @update:open="!saving && !$event && (blueprintForm = null)">
      <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-[560px]">
        <form
          v-if="blueprintForm"
          class="space-y-4"
          data-testid="task-library-blueprint-form"
          @submit.prevent="saveBlueprint"
        >
          <DialogHeader>
            <DialogTitle>{{ blueprintForm.id ? 'Edit blueprint' : 'New blueprint' }}</DialogTitle>
            <DialogDescription>Tasks added from it earlier do not change.</DialogDescription>
          </DialogHeader>
          <div class="space-y-1.5">
            <Label for="task-library-title">Title</Label>
            <Input
              id="task-library-title"
              v-model="blueprintForm.title"
              maxlength="300"
              placeholder="e.g. Create the BOM for {product} rev {rev}"
              data-testid="task-library-title"
            />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <Label for="task-library-type">Type</Label>
              <select id="task-library-type" v-model="blueprintForm.type" :class="selectClass">
                <option v-for="option in typeOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </div>
            <div class="space-y-1.5">
              <Label for="task-library-priority">Priority</Label>
              <select id="task-library-priority" v-model="blueprintForm.priority" :class="selectClass">
                <option v-for="option in priorityOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </div>
          </div>
          <div class="space-y-1.5">
            <Label for="task-library-area">Area</Label>
            <Input
              id="task-library-area"
              v-model="blueprintForm.areaName"
              list="task-library-area-names"
              maxlength="40"
              placeholder="None: tasks take their epic’s area"
              data-testid="task-library-area"
            />
            <datalist id="task-library-area-names">
              <option v-for="name in areaNames" :key="name" :value="name" />
            </datalist>
            <p class="text-xs text-muted-foreground">
              Matched by name to the areas of the project the tasks are added to; a project without it leaves them to
              their epic.
            </p>
          </div>
          <div class="space-y-1.5">
            <Label for="task-library-description">Description</Label>
            <Textarea id="task-library-description" v-model="blueprintForm.description" rows="3" maxlength="50000" />
          </div>
          <div class="space-y-1.5">
            <Label for="task-library-checklist">Checklist</Label>
            <Textarea
              id="task-library-checklist"
              v-model="blueprintForm.checklist"
              rows="4"
              placeholder="One item per line"
              data-testid="task-library-checklist"
            />
          </div>
          <div class="space-y-1.5">
            <Label for="task-library-links">Links</Label>
            <Textarea
              id="task-library-links"
              v-model="blueprintForm.links"
              rows="2"
              placeholder="One per line: a URL or path, then an optional title, e.g. {folder}/production/ Production files"
              data-testid="task-library-links"
            />
            <p class="text-xs text-muted-foreground">
              Web addresses become task links; paths are listed in the task's description.
            </p>
          </div>
          <div v-if="!blueprintForm.id && library.kits.length" class="space-y-1.5">
            <Label for="task-library-kit">Add to kit</Label>
            <select id="task-library-kit" v-model="blueprintForm.kitId" :class="selectClass">
              <option value="">No kit</option>
              <option v-for="kit in library.kits" :key="kit.id" :value="kit.id">{{ kit.name }}</option>
            </select>
          </div>
          <p v-if="formError" class="text-sm text-destructive">{{ formError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="saving" @click="blueprintForm = null">Cancel</Button>
            <Button
              type="submit"
              :disabled="saving || !blueprintForm.title.trim()"
              data-testid="task-library-blueprint-save"
            >
              <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              {{ blueprintForm.id ? 'Save' : 'Add blueprint' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Kit editor -->
    <Dialog :open="Boolean(kitForm)" @update:open="!saving && !$event && (kitForm = null)">
      <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-[520px]">
        <form v-if="kitForm" class="space-y-4" data-testid="task-library-kit-form" @submit.prevent="saveKit">
          <DialogHeader>
            <DialogTitle>{{ kitForm.id ? 'Edit kit' : 'New kit' }}</DialogTitle>
            <DialogDescription>Tasks are added in this order.</DialogDescription>
          </DialogHeader>
          <div class="space-y-1.5">
            <Label for="task-library-kit-name">Name</Label>
            <Input
              id="task-library-kit-name"
              v-model="kitForm.name"
              maxlength="80"
              placeholder="e.g. Board revision"
              data-testid="task-library-kit-name"
            />
          </div>
          <div class="space-y-1.5">
            <Label for="task-library-kit-description">Description</Label>
            <Input id="task-library-kit-description" v-model="kitForm.description" maxlength="500" />
          </div>
          <div class="space-y-1.5">
            <Label>Tasks</Label>
            <ol class="divide-y rounded-md border" data-testid="task-library-kit-members">
              <li v-if="!kitForm.blueprintIds.length" class="px-3 py-2 text-sm text-muted-foreground">No tasks yet.</li>
              <li
                v-for="(id, index) in kitForm.blueprintIds"
                :key="id"
                class="flex items-center gap-1 py-1 pl-3 pr-1 text-sm"
              >
                <span class="w-5 shrink-0 tabular-nums text-muted-foreground">{{ index + 1 }}</span>
                <span class="min-w-0 flex-1 truncate">{{ titleOf(id) }}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  :disabled="index === 0"
                  :aria-label="`Move ${titleOf(id)} up`"
                  @click="shiftMember(index, -1)"
                >
                  <Icon name="lucide:arrow-up" class="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  :disabled="index === kitForm.blueprintIds.length - 1"
                  :aria-label="`Move ${titleOf(id)} down`"
                  @click="shiftMember(index, 1)"
                >
                  <Icon name="lucide:arrow-down" class="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  :aria-label="`Remove ${titleOf(id)}`"
                  @click="kitForm.blueprintIds.splice(index, 1)"
                >
                  <Icon name="lucide:x" class="h-4 w-4" />
                </Button>
              </li>
            </ol>
            <select
              v-if="addableBlueprints.length"
              :class="selectClass"
              aria-label="Add a task to the kit"
              data-testid="task-library-kit-add"
              @change="addMember($event)"
            >
              <option value="">Add a task…</option>
              <option v-for="blueprint in addableBlueprints" :key="blueprint.id" :value="blueprint.id">
                {{ blueprint.title }}
              </option>
            </select>
          </div>
          <p v-if="formError" class="text-sm text-destructive">{{ formError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="saving" @click="kitForm = null">Cancel</Button>
            <Button type="submit" :disabled="saving || !kitForm.name.trim()" data-testid="task-library-kit-save">
              <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              {{ kitForm.id ? 'Save' : 'Create kit' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog :open="Boolean(deleteTarget)" @update:open="!saving && !$event && (deleteTarget = null)">
      <DialogContent class="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle class="text-destructive"
            >Delete {{ deleteTarget?.kind === 'kits' ? 'kit' : 'blueprint' }}</DialogTitle
          >
          <DialogDescription>
            Delete "{{ deleteTarget?.name }}"?
            {{
              deleteTarget?.kind === 'kits'
                ? 'Its blueprints stay in the library.'
                : 'It leaves every kit. Tasks added from it keep their content.'
            }}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" :disabled="saving" @click="deleteTarget = null">Cancel</Button>
          <Button variant="destructive" :disabled="saving" data-testid="task-library-delete-confirm" @click="remove">
            <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { checklistLinesFromPaste } from '~/lib/task-checklist'
import { linksFromLines, linksToLines, STARTER_KIT_NAME } from '~/lib/task-library'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'

/**
 * Tasks settings → Library (Stage 12F): the workspace's kits and blueprints. Every member creates, edits and reorders;
 * deleting is for the creator and workspace owners / admins (the server checks it; the button shows for them).
 */
export default {
  name: 'TaskLibrarySettings',
  props: {
    /** The workspace (the project's). */
    organizationId: { type: String, default: '' },
    /** The project the settings page is for: its area names are offered for blueprints. */
    projectId: { type: String, default: '' },
  },
  data() {
    return {
      library: { blueprints: [], kits: [] },
      isLoading: true,
      error: '',
      busy: false,
      saving: false,
      formError: '',
      blueprintForm: null,
      areaNames: [],
      kitForm: null,
      deleteTarget: null,
      userId: '',
      // Workspace owner or admin (from the library answer): may delete what others added.
      canDeleteAll: false,
      typeOptions: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorityOptions: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      selectClass: 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm',
    }
  },
  computed: {
    hasStarter() {
      return this.library.kits.some((kit) => kit.name.toLowerCase() === STARTER_KIT_NAME.toLowerCase())
    },
    addableBlueprints() {
      if (!this.kitForm) return []
      const inKit = new Set(this.kitForm.blueprintIds)
      return this.library.blueprints.filter((blueprint) => !inKit.has(blueprint.id))
    },
  },
  mounted() {
    $fetch('/api/auth/session')
      .then((session) => (this.userId = session?.data?.user?.id || ''))
      .catch(() => {})
    this.load()
  },
  methods: {
    /** "1 check", "3 links". */
    /** The project's area names for the Area field (a suggestion list only; any name can be typed). */
    async loadAreaNames() {
      if (!this.projectId || this.areaNames.length) return
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/areas`)
        this.areaNames = (response.data || []).map((area) => area.name)
      } catch {
        // Only suggestions: the field still takes any name.
      }
    },
    countLabel(count, noun) {
      return `${count} ${noun}${count === 1 ? '' : 's'}`
    },
    base() {
      return this.organizationId ? { organizationId: this.organizationId } : {}
    },
    async load() {
      this.error = ''
      try {
        const response = await $fetch('/api/tasks/library', { query: this.base() })
        this.library = { blueprints: response.data.blueprints || [], kits: response.data.kits || [] }
        this.canDeleteAll = Boolean(response.data.canDeleteAll)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the task library')
      } finally {
        this.isLoading = false
      }
    },
    mayDelete(item) {
      return this.canDeleteAll || (this.userId && item.createdByUserId === this.userId)
    },
    kitNames(blueprint) {
      return blueprint.kitIds.map((id) => this.library.kits.find((kit) => kit.id === id)?.name).filter(Boolean)
    },
    titleOf(id) {
      return this.library.blueprints.find((blueprint) => blueprint.id === id)?.title || 'Deleted blueprint'
    },
    async run(action, failure) {
      this.busy = true
      try {
        await action()
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, failure))
      } finally {
        this.busy = false
      }
    },
    addStarter() {
      return this.run(
        () => $fetch('/api/tasks/library/starter-kit', { method: 'POST', body: this.base() }),
        'Could not add the example kit'
      )
    },
    /** Moves an item to `toIndex` of its list (`kits` or `blueprints`). */
    move(kind, item, toIndex) {
      const list = this.library[kind].filter((entry) => entry.id !== item.id)
      const afterId = toIndex > 0 ? list[toIndex - 1].id : null
      return this.run(
        () =>
          $fetch(`/api/tasks/library/${kind}/${item.id}/move`, { method: 'POST', body: { ...this.base(), afterId } }),
        'Could not reorder'
      )
    },
    openBlueprint(blueprint) {
      this.formError = ''
      this.blueprintForm = blueprint
        ? {
            id: blueprint.id,
            title: blueprint.title,
            type: blueprint.type,
            priority: blueprint.priority,
            description: blueprint.description,
            checklist: blueprint.checklist.join('\n'),
            links: linksToLines(blueprint.links),
            areaName: blueprint.areaName || '',
            kitId: '',
          }
        : {
            id: '',
            title: '',
            type: 'task',
            priority: 'none',
            description: '',
            checklist: '',
            links: '',
            areaName: '',
            kitId: '',
          }
      if (this.blueprintForm) this.loadAreaNames()
    },
    async saveBlueprint() {
      const form = this.blueprintForm
      const body = {
        ...this.base(),
        title: form.title.trim(),
        type: form.type,
        priority: form.priority,
        description: form.description,
        checklist: checklistLinesFromPaste(form.checklist).map((item) => item.text),
        links: linksFromLines(form.links),
        areaName: form.areaName.trim() || null,
        ...(!form.id && form.kitId ? { kitIds: [form.kitId] } : {}),
      }
      this.saving = true
      this.formError = ''
      try {
        await $fetch(form.id ? `/api/tasks/library/blueprints/${form.id}` : '/api/tasks/library/blueprints', {
          method: form.id ? 'PATCH' : 'POST',
          body,
        })
        this.blueprintForm = null
        toast.success(form.id ? 'Blueprint saved' : 'Blueprint added')
        await this.load()
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not save the blueprint')
      } finally {
        this.saving = false
      }
    },
    openKit(kit) {
      this.formError = ''
      this.kitForm = kit
        ? { id: kit.id, name: kit.name, description: kit.description, blueprintIds: [...kit.blueprintIds] }
        : { id: '', name: '', description: '', blueprintIds: [] }
    },
    shiftMember(index, step) {
      const ids = this.kitForm.blueprintIds
      const [id] = ids.splice(index, 1)
      ids.splice(index + step, 0, id)
    },
    addMember(event) {
      const id = event.target.value
      if (id) this.kitForm.blueprintIds.push(id)
      event.target.value = ''
    },
    async saveKit() {
      const form = this.kitForm
      this.saving = true
      this.formError = ''
      try {
        await $fetch(form.id ? `/api/tasks/library/kits/${form.id}` : '/api/tasks/library/kits', {
          method: form.id ? 'PATCH' : 'POST',
          body: {
            ...this.base(),
            name: form.name.trim(),
            description: form.description.trim(),
            blueprintIds: form.blueprintIds,
          },
        })
        this.kitForm = null
        toast.success(form.id ? 'Kit saved' : 'Kit created')
        await this.load()
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not save the kit')
      } finally {
        this.saving = false
      }
    },
    async remove() {
      const { kind, item } = this.deleteTarget
      this.saving = true
      try {
        await $fetch(`/api/tasks/library/${kind}/${item.id}`, { method: 'DELETE', query: this.base() })
        this.deleteTarget = null
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
