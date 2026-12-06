<template>
  <NuxtLayout name="clean">
    <div class="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-8 px-4 py-8 sm:px-6">
      <!-- Header -->
      <PageHeader
        title="UI library"
        description="Every building block of the compact, flat Veerify UI. The rules live in docs/ui.md. Development only."
      >
        <template #actions>
          <ToggleGroup
            type="single"
            variant="outline"
            :model-value="themePreference"
            aria-label="Theme"
            @update:model-value="setTheme"
          >
            <ToggleGroupItem value="light" aria-label="Light">
              <Icon name="lucide:sun" class="h-4 w-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="dark" aria-label="Dark">
              <Icon name="lucide:moon" class="h-4 w-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="system" aria-label="System">
              <Icon name="lucide:monitor" class="h-4 w-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </template>
      </PageHeader>

      <nav class="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground" aria-label="Sections">
        <a v-for="link in sectionLinks" :key="link.id" :href="`#${link.id}`" class="hover:text-foreground">
          {{ link.label }}
        </a>
      </nav>

      <!-- Colour tokens -->
      <SettingsSection
        id="colors"
        title="Colour tokens"
        description="Theme variables from assets/css/main.css. Switch the theme above to see the other palette."
        padded
      >
        <div class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
          <div v-for="token in colorTokens" :key="token" class="flex min-w-0 items-center gap-2.5">
            <span class="h-8 w-8 shrink-0 rounded-md border" :style="{ background: `var(--${token})` }" />
            <code class="truncate font-mono text-xs text-muted-foreground">--{{ token }}</code>
          </div>
        </div>
      </SettingsSection>

      <!-- Typography -->
      <SettingsSection id="typography" title="Typography" description="Geist for text, Geist Mono for code and ids.">
        <SettingsRow v-for="style in typeScale" :key="style.label" :label="style.label" :description="style.usage">
          <span :class="style.class">{{ style.sample }}</span>
        </SettingsRow>
      </SettingsSection>

      <!-- Buttons -->
      <SettingsSection id="buttons" title="Buttons" description='32px by default, 28px with size="sm".' padded>
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center gap-2">
            <Button>Publish entry</Button>
            <Button variant="secondary">Save draft</Button>
            <Button variant="outline">Preview</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="link">View on roadmap</Button>
            <Button variant="destructive">Delete feedback</Button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button size="lg">Large</Button>
            <Button>Default</Button>
            <Button size="sm">Small</Button>
            <Button size="xs">Extra small</Button>
            <Button variant="outline">
              <Icon name="lucide:plus" class="h-4 w-4" />
              New feedback
            </Button>
            <Button variant="outline" size="icon" aria-label="Filter">
              <Icon name="lucide:list-filter" class="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="More actions">
              <Icon name="lucide:ellipsis" class="h-4 w-4" />
            </Button>
            <Button disabled>
              <Icon name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              Saving…
            </Button>
          </div>
        </div>
      </SettingsSection>

      <!-- Badges -->
      <SettingsSection
        id="badges"
        title="Badges"
        description="Soft variants for status. Never raw green-100/red-800 classes."
        padded
      >
        <div class="flex flex-wrap items-center gap-2">
          <Badge>New</Badge>
          <Badge variant="secondary">Feature request</Badge>
          <Badge variant="outline">dot x</Badge>
          <Badge variant="success">Shipped</Badge>
          <Badge variant="warning">Awaiting reply</Badge>
          <Badge variant="info">In progress</Badge>
          <Badge variant="danger">SLA breached</Badge>
          <Badge variant="muted">Closed</Badge>
          <Badge variant="destructive">Spam</Badge>
          <Badge variant="success">
            <Icon name="lucide:circle-check" />
            Operational
          </Badge>
        </div>
      </SettingsSection>

      <!-- Form controls with Field -->
      <SettingsSection
        id="forms"
        title="Form controls"
        description="Inputs inside Field, FieldLabel and FieldDescription. A form is a padded section with a footer."
        padded
      >
        <FieldGroup>
          <div class="grid gap-5 sm:grid-cols-2">
            <Field>
              <FieldLabel for="gallery-title">Title</FieldLabel>
              <Input id="gallery-title" v-model="form.title" placeholder="Dark mode for the public board" />
              <FieldDescription>Shown on the board and in notification emails.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel for="gallery-status">Status</FieldLabel>
              <Select v-model="form.status">
                <SelectTrigger id="gallery-status" class="w-full">
                  <SelectValue placeholder="Choose a status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="status in statuses" :key="status.value" :value="status.value">
                    {{ status.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field>
            <FieldLabel for="gallery-body">Description</FieldLabel>
            <Textarea
              id="gallery-body"
              v-model="form.body"
              rows="3"
              placeholder="What problem would this solve for you?"
            />
          </Field>
          <Field data-invalid="true">
            <FieldLabel for="gallery-email">Reply-to address</FieldLabel>
            <Input id="gallery-email" v-model="form.email" type="email" aria-invalid="true" />
            <FieldError :errors="['Enter an address on a verified domain.']" />
          </Field>
          <FieldSet>
            <FieldLegend variant="label">Visibility</FieldLegend>
            <RadioGroup v-model="form.visibility">
              <Field orientation="horizontal">
                <RadioGroupItem id="gallery-public" value="public" />
                <FieldContent>
                  <FieldLabel for="gallery-public" class="font-normal">Public</FieldLabel>
                  <FieldDescription>Anyone can see and vote on this board.</FieldDescription>
                </FieldContent>
              </Field>
              <Field orientation="horizontal">
                <RadioGroupItem id="gallery-private" value="private" />
                <FieldContent>
                  <FieldLabel for="gallery-private" class="font-normal">Private</FieldLabel>
                  <FieldDescription>Only project members can open it.</FieldDescription>
                </FieldContent>
              </Field>
            </RadioGroup>
          </FieldSet>
          <div class="flex flex-wrap gap-x-6 gap-y-3">
            <Field orientation="horizontal" class="w-auto">
              <Checkbox id="gallery-notify" v-model="form.notify" />
              <FieldLabel for="gallery-notify" class="font-normal">Notify voters</FieldLabel>
            </Field>
            <Field orientation="horizontal" class="w-auto">
              <Switch id="gallery-pinned" v-model="form.pinned" />
              <FieldLabel for="gallery-pinned" class="font-normal">Pin to top</FieldLabel>
            </Field>
          </div>
        </FieldGroup>
        <template #footer>
          <Button variant="ghost">Cancel</Button>
          <Button>Save feedback</Button>
        </template>
      </SettingsSection>

      <!-- SettingsSection + SettingsRow -->
      <div id="sections" class="flex flex-col gap-6">
        <SettingsSection title="Notifications" description="Toggle rows: icon, label, description and a control.">
          <SettingsRow
            v-for="pref in notificationPrefs"
            :key="pref.key"
            :icon="pref.icon"
            :label="pref.label"
            :description="pref.description"
            :muted="!pref.on"
          >
            <Switch v-model="pref.on" :aria-label="pref.label" />
          </SettingsRow>
          <SettingsRow label="Digest" description="A daily summary instead of single emails." stack>
            <Select v-model="digest">
              <SelectTrigger class="w-full sm:w-40" aria-label="Digest">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">Off</SelectItem>
                <SelectItem value="daily">Daily at 9:00</SelectItem>
                <SelectItem value="weekly">Weekly on Monday</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          title="Inbox addresses"
          description='layout="columns" puts the heading on the left on desktop; actions sit beside it.'
          layout="columns"
        >
          <template #actions>
            <Button size="sm" variant="outline">
              <Icon name="lucide:plus" class="h-4 w-4" />
              Add address
            </Button>
          </template>
          <SettingsRow v-for="address in inboxAddresses" :key="address.email" icon="lucide:at-sign">
            <template #label>
              <span class="font-mono text-[13px]">{{ address.email }}</span>
            </template>
            <template #description>{{ address.description }}</template>
            <Badge :variant="address.badge">{{ address.status }}</Badge>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title="Delete project" tone="danger" padded>
          <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p class="text-[13px] text-muted-foreground">
              Deletes Dotmatrixlabs with its products, feedback, roadmap and Inbox history. This cannot be undone.
            </p>
            <Button variant="destructive" class="shrink-0">Delete project</Button>
          </div>
        </SettingsSection>

        <SettingsSection
          id="table"
          title="Recent feedback"
          description="bare: a Table brings its own rounded border."
          bare
        >
          <div class="overflow-hidden rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead class="text-right">Votes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="item in feedback" :key="item.id">
                  <TableCell class="font-medium">{{ item.title }}</TableCell>
                  <TableCell class="text-muted-foreground">{{ item.product }}</TableCell>
                  <TableCell>
                    <Badge :variant="item.badge">{{ item.status }}</Badge>
                  </TableCell>
                  <TableCell class="text-right font-mono tabular-nums">{{ item.votes }}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </SettingsSection>
      </div>

      <!-- Item list -->
      <SettingsSection
        id="items"
        title="Item list"
        description="Item components for record lists outside settings. Icons stay muted and unboxed."
        bare
      >
        <ItemGroup class="rounded-lg border bg-card">
          <template v-for="(entry, index) in changelog" :key="entry.title">
            <ItemSeparator v-if="index > 0" />
            <Item as-child>
              <a href="#items">
                <ItemMedia>
                  <Icon :name="entry.icon" class="h-4 w-4 text-muted-foreground" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{{ entry.title }}</ItemTitle>
                  <ItemDescription>{{ entry.description }}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge :variant="entry.badge">{{ entry.label }}</Badge>
                </ItemActions>
              </a>
            </Item>
          </template>
        </ItemGroup>
      </SettingsSection>

      <!-- Tabs -->
      <SettingsSection id="tabs" title="Tabs" bare>
        <Tabs default-value="open">
          <TabsList>
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="planned">Planned</TabsTrigger>
            <TabsTrigger value="shipped">Shipped</TabsTrigger>
          </TabsList>
          <TabsContent value="open" class="text-[13px] text-muted-foreground">
            14 open requests across dot x and Decker.
          </TabsContent>
          <TabsContent value="planned" class="text-[13px] text-muted-foreground">
            6 requests are on the roadmap for this quarter.
          </TabsContent>
          <TabsContent value="shipped" class="text-[13px] text-muted-foreground">
            21 requests shipped since the last changelog entry.
          </TabsContent>
        </Tabs>
      </SettingsSection>

      <!-- Empty -->
      <SettingsSection id="empty" title="Empty state" description="The only place for a tinted icon tile." bare>
        <Empty class="rounded-lg border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Icon name="lucide:inbox" />
            </EmptyMedia>
            <EmptyTitle>No conversations yet</EmptyTitle>
            <EmptyDescription>
              Mail sent to support@dotmatrixlabs.com and website form submissions will show up here.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm">Connect an address</Button>
          </EmptyContent>
        </Empty>
      </SettingsSection>

      <!-- Alert -->
      <SettingsSection id="alerts" title="Alerts" bare>
        <div class="flex flex-col gap-3">
          <Alert>
            <Icon name="lucide:info" />
            <AlertTitle>Custom domain pending</AlertTitle>
            <AlertDescription>Add the CNAME record for feedback.dotmatrixlabs.com, then check again.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <Icon name="lucide:circle-alert" />
            <AlertTitle>GitHub sync failed</AlertTitle>
            <AlertDescription>The installation token expired. Reconnect GitHub in Feedback settings.</AlertDescription>
          </Alert>
        </div>
      </SettingsSection>

      <!-- Overlays -->
      <SettingsSection
        id="overlays"
        title="Menus, dialogs and tooltips"
        description="The only surfaces that cast a shadow."
        padded
      >
        <div class="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="outline">
                Actions
                <Icon name="lucide:chevron-down" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" class="w-48">
              <DropdownMenuLabel>Feedback</DropdownMenuLabel>
              <DropdownMenuItem>
                <Icon name="lucide:map" />
                Add to roadmap
              </DropdownMenuItem>
              <DropdownMenuItem>
                <Icon name="lucide:merge" />
                Merge into…
              </DropdownMenuItem>
              <DropdownMenuItem>
                <Icon name="lucide:pin" />
                Pin to top
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive">
                <Icon name="lucide:trash-2" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Dialog v-model:open="dialogOpen">
            <DialogTrigger as-child>
              <Button variant="outline">Open dialog</Button>
            </DialogTrigger>
            <DialogContent class="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Merge feedback</DialogTitle>
                <DialogDescription>
                  Votes and comments from "Dark mode on mobile" move to "Dark mode for the public board".
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" @click="dialogOpen = false">Cancel</Button>
                <Button @click="dialogOpen = false">Merge</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Tooltip>
            <TooltipTrigger as-child>
              <Button variant="ghost" size="icon" aria-label="Copy link">
                <Icon name="lucide:link" class="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Copy public link</TooltipContent>
          </Tooltip>
        </div>
      </SettingsSection>

      <!-- Skeleton -->
      <SettingsSection
        id="skeleton"
        title="Skeleton"
        description="Loading placeholders match the shape of the content."
      >
        <div v-for="n in 3" :key="n" class="flex items-center gap-3 px-4 py-3">
          <Skeleton class="h-4 w-4 rounded-sm" />
          <div class="flex-1 space-y-1.5">
            <Skeleton class="h-3.5 w-1/3" />
            <Skeleton class="h-3 w-1/2" />
          </div>
          <Skeleton class="h-5 w-16 rounded-md" />
        </div>
      </SettingsSection>
    </div>
  </NuxtLayout>
</template>

<script>
/**
 * Component gallery for the compact UI (docs/ui.md). Only served by `yarn dev`.
 */
export default {
  name: 'DevUiGallery',
  data() {
    return {
      colorMode: null,
      dialogOpen: false,
      digest: 'daily',
      form: {
        title: 'Dark mode for the public board',
        status: 'planned',
        body: '',
        email: 'help@dotmatrixlabs',
        visibility: 'public',
        notify: true,
        pinned: false,
      },
      sectionLinks: [
        { id: 'colors', label: 'Colours' },
        { id: 'typography', label: 'Typography' },
        { id: 'buttons', label: 'Buttons' },
        { id: 'badges', label: 'Badges' },
        { id: 'forms', label: 'Forms' },
        { id: 'sections', label: 'Sections' },
        { id: 'table', label: 'Table' },
        { id: 'items', label: 'Items' },
        { id: 'tabs', label: 'Tabs' },
        { id: 'empty', label: 'Empty' },
        { id: 'alerts', label: 'Alerts' },
        { id: 'overlays', label: 'Overlays' },
        { id: 'skeleton', label: 'Skeleton' },
      ],
      colorTokens: [
        'background',
        'foreground',
        'card',
        'popover',
        'muted',
        'muted-foreground',
        'accent',
        'secondary',
        'border',
        'input',
        'ring',
        'primary',
        'primary-foreground',
        'destructive',
        'success',
        'warning',
        'info',
        'sidebar',
        'sidebar-accent',
        'sidebar-border',
      ],
      typeScale: [
        {
          label: 'Page title',
          usage: 'PageHeader, 22px semibold',
          class: 'text-[22px] font-semibold tracking-tight',
          sample: 'Feedback',
        },
        {
          label: 'Section heading',
          usage: 'SettingsSection, 15px semibold',
          class: 'text-[15px] font-semibold',
          sample: 'Notifications',
        },
        { label: 'Row label', usage: '14px medium', class: 'text-sm font-medium', sample: 'New feedback' },
        { label: 'Body', usage: '14px', class: 'text-sm', sample: 'Votes from 32 people' },
        {
          label: 'Secondary',
          usage: '13px muted',
          class: 'text-[13px] text-muted-foreground',
          sample: 'Updated 2 hours ago',
        },
        { label: 'Caption', usage: '12px muted', class: 'text-xs text-muted-foreground', sample: 'dot x · Bug' },
        {
          label: 'Mono',
          usage: 'Geist Mono for ids and code',
          class: 'font-mono text-[13px]',
          sample: 'vfy_usr_3f9a…',
        },
      ],
      statuses: [
        { value: 'open', label: 'Open' },
        { value: 'planned', label: 'Planned' },
        { value: 'in_progress', label: 'In progress' },
        { value: 'shipped', label: 'Shipped' },
        { value: 'closed', label: 'Closed' },
      ],
      notificationPrefs: [
        {
          key: 'feedback',
          icon: 'lucide:message-square',
          label: 'New feedback',
          description: 'When someone posts on a board you follow.',
          on: true,
        },
        {
          key: 'comments',
          icon: 'lucide:message-circle',
          label: 'Comments',
          description: 'Replies on feedback you wrote or voted on.',
          on: true,
        },
        {
          key: 'mentions',
          icon: 'lucide:at-sign',
          label: 'Mentions',
          description: 'Posts on Hacker News, Reddit and Bluesky that name your product.',
          on: false,
        },
      ],
      inboxAddresses: [
        {
          email: 'support@dotmatrixlabs.com',
          description: 'Helpdesk · 4h first-reply SLA',
          status: 'Verified',
          badge: 'success',
        },
        {
          email: 'sales@dotmatrixlabs.com',
          description: 'Mail · forwarded from Google Workspace',
          status: 'DNS pending',
          badge: 'warning',
        },
      ],
      feedback: [
        {
          id: 1,
          title: 'Dark mode for the public board',
          product: 'dot x',
          status: 'Planned',
          badge: 'info',
          votes: 128,
        },
        { id: 2, title: 'Export roadmap as CSV', product: 'Decker', status: 'Open', badge: 'muted', votes: 41 },
        { id: 3, title: 'Slack notifications', product: 'dot x', status: 'Shipped', badge: 'success', votes: 96 },
        {
          id: 4,
          title: 'Widget breaks on Safari 17',
          product: 'Decker',
          status: 'Needs triage',
          badge: 'warning',
          votes: 7,
        },
      ],
      changelog: [
        {
          icon: 'lucide:sparkles',
          title: 'Public roadmap filters',
          description: 'Visitors can filter the roadmap by product and category.',
          label: 'New',
          badge: 'info',
        },
        {
          icon: 'lucide:zap',
          title: 'Faster Inbox search',
          description: 'Search now covers attachments and contact notes.',
          label: 'Improved',
          badge: 'success',
        },
        {
          icon: 'lucide:wrench',
          title: 'Vote counts on merged feedback',
          description: 'Merging no longer counts the same voter twice.',
          label: 'Fixed',
          badge: 'muted',
        },
      ],
    }
  },
  computed: {
    themePreference() {
      return this.colorMode?.preference || 'system'
    },
  },
  created() {
    if (!import.meta.dev) {
      throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true })
    }
    useHead({ title: 'UI library' })
    this.colorMode = useColorMode()
  },
  methods: {
    setTheme(mode) {
      if (mode && this.colorMode) this.colorMode.preference = mode
    },
  },
}
</script>
