<template>
  <PageContainer>
    <PageHeader title="Inbox settings" description="Configure your project's shared inbox">
      <template #actions>
        <Button variant="outline" size="sm" as-child>
          <NuxtLink to="/inbox">
            <Icon name="lucide:inbox" class="w-4 h-4 mr-2" />
            Back to inbox
          </NuxtLink>
        </Button>
      </template>
    </PageHeader>

    <!-- One section at a time (SettingsTabs, `?tab=`). The tab list fills in once the inboxes are known;
         old `#section` links become `?tab=section`. -->
    <SettingsTabs
      v-if="isLoading || showSections"
      :tabs="sectionLinks"
      default-tab="general"
      test-id-prefix="support-settings"
      :loading="isLoading"
      :skeleton-count="8"
      :aliases="sectionAliases"
    >
      <template #default="{ active }">
        <div class="grid gap-6" data-testid="support-settings-sections">
          <SettingsSection
            v-if="canManageProjectSupport && feedbackEnabled"
            v-show="active === 'project-policy'"
            id="project-policy"
            class="scroll-mt-16"
            data-testid="support-project-policy"
            title="Project support policy"
            description="Controls how signed-in customer feedback is linked to support contacts."
          >
            <SettingsRow
              label="Automatically link signed-in customer feedback"
              label-for="support-project-policy-toggle"
            >
              <Switch
                id="support-project-policy-toggle"
                v-model="autoLinkFeedback"
                data-testid="support-project-policy-toggle"
                :disabled="isSavingProjectPolicy"
                @update:model-value="saveProjectPolicy"
              />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            v-if="canManageProjectSupport"
            v-show="active === 'sla'"
            id="sla"
            class="scroll-mt-16"
            data-testid="support-sla-settings"
            title="SLA commitments"
            description="Set the working week and the default response and resolution targets."
          >
            <div v-if="isLoadingSla" class="space-y-2 p-4">
              <Skeleton class="h-8 w-full" />
              <Skeleton class="h-24 w-full" />
            </div>
            <div v-else-if="slaError" class="p-4 text-sm">
              <p class="text-destructive mb-2">{{ slaError }}</p>
              <Button variant="outline" size="sm" @click="loadSlaSettings">Retry</Button>
            </div>
            <div v-else class="divide-y">
              <div class="space-y-4 p-4">
                <div class="grid gap-4 sm:grid-cols-2">
                  <Field class="gap-2">
                    <FieldLabel for="sla-hours-name">Schedule name</FieldLabel>
                    <Input id="sla-hours-name" v-model="slaDraft.name" />
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="sla-hours-timezone">Timezone</FieldLabel>
                    <Input id="sla-hours-timezone" v-model="slaDraft.timezone" placeholder="UTC" />
                  </Field>
                </div>

                <div>
                  <Label>Weekly hours</Label>
                  <div class="mt-1 divide-y">
                    <div
                      v-for="day in slaWeekdays"
                      :key="day"
                      class="grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2 py-1.5"
                    >
                      <span class="text-xs font-medium capitalize">{{ day }}</span>
                      <Input
                        v-model="slaDraft.weeklySchedule[day][0].open"
                        type="time"
                        class="h-8 text-xs"
                        :aria-label="`${day} opens`"
                      />
                      <Input
                        v-model="slaDraft.weeklySchedule[day][0].close"
                        type="time"
                        class="h-8 text-xs"
                        :aria-label="`${day} closes`"
                      />
                    </div>
                  </div>
                  <p class="mt-1 text-xs text-muted-foreground">Use 00:00–00:00 for a closed day.</p>
                </div>

                <Field class="gap-2">
                  <FieldLabel for="sla-holidays">Holidays</FieldLabel>
                  <Input id="sla-holidays" v-model="slaHolidayText" placeholder="2026-12-25, 2027-01-01" />
                  <FieldDescription class="text-xs">Comma-separated dates excluded from the schedule.</FieldDescription>
                </Field>
              </div>

              <div class="grid gap-4 p-4 sm:grid-cols-3">
                <Field v-for="target in slaPolicyDraft.targets" :key="target.metric" class="gap-2">
                  <FieldLabel :for="`sla-target-${target.metric}`"
                    >{{ formatSlaMetric(target.metric) }} (minutes)</FieldLabel
                  >
                  <Input
                    :id="`sla-target-${target.metric}`"
                    v-model.number="target.targetMinutes"
                    type="number"
                    min="1"
                  />
                </Field>
              </div>

              <SettingsRow label="Notify assignee" label-for="sla-notify-assignee">
                <Switch id="sla-notify-assignee" v-model="slaPolicyDraft.escalation.notifyAssignee" />
              </SettingsRow>
              <SettingsRow label="Notify supervisor" label-for="sla-notify-supervisor">
                <Switch id="sla-notify-supervisor" v-model="slaPolicyDraft.escalation.notifySupervisor" />
              </SettingsRow>
              <SettingsRow label="Raise priority on breach" label-for="sla-raise-priority">
                <select
                  id="sla-raise-priority"
                  v-model="slaPolicyDraft.escalation.raisePriority"
                  :class="selectClasses + ' w-36 max-w-36 text-xs'"
                >
                  <option :value="null">No change</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </SettingsRow>
            </div>
            <template v-if="!isLoadingSla && !slaError" #footer>
              <p class="mr-auto text-xs text-muted-foreground">
                Applies to conversations without a more specific policy.
              </p>
              <Button data-testid="support-sla-save" :disabled="isSavingSla" @click="saveSlaSettings">
                <Icon v-if="isSavingSla" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                Save SLA settings
              </Button>
            </template>
          </SettingsSection>

          <SettingsSection
            v-if="canManageProjectSupport"
            v-show="active === 'csat'"
            id="csat"
            class="scroll-mt-16"
            data-testid="support-csat-settings"
            title="Customer pulse"
            description="Ask for one focused signal after a conversation is resolved or closed."
          >
            <template #actions>
              <Badge variant="muted">{{ csatSurveys.filter((survey) => survey.isEnabled).length }} live</Badge>
            </template>
            <div v-if="isLoadingCsatSurveys" class="space-y-2 p-4">
              <Skeleton v-for="i in 2" :key="i" class="h-10 w-full" />
            </div>
            <div v-else-if="csatSurveysError" class="p-4 text-sm">
              <p class="mb-2 text-destructive">{{ csatSurveysError }}</p>
              <Button variant="outline" size="sm" @click="loadCsatSurveys">Retry</Button>
            </div>
            <div v-else class="divide-y">
              <template v-if="csatSurveys.length">
                <div
                  v-for="survey in csatSurveys"
                  :key="survey.id"
                  class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  data-testid="support-csat-survey-row"
                >
                  <div class="min-w-0">
                    <div class="flex items-center gap-2">
                      <span class="truncate text-sm font-medium">{{ survey.name }}</span>
                      <Badge variant="muted" class="text-[10px] uppercase">
                        {{ survey.scale.replace('_', ' ') }}
                      </Badge>
                    </div>
                    <p class="mt-0.5 truncate text-[13px] text-muted-foreground">
                      {{ survey.sendTrigger === 'on_resolve' ? 'On resolve' : 'On close' }} ·
                      {{ survey.delayMinutes }} min delay · {{ survey.contactCooldownMinutes / 1440 }} day cooldown
                    </p>
                  </div>
                  <div class="flex items-center gap-2">
                    <Button variant="ghost" size="sm" @click="editCsatSurvey(survey)">Edit</Button>
                    <Button variant="ghost" size="sm" class="text-destructive" @click="deleteCsatSurvey(survey)">
                      <Icon name="lucide:trash-2" class="h-4 w-4" />
                    </Button>
                    <Switch
                      :model-value="survey.isEnabled"
                      :aria-label="`${survey.isEnabled ? 'Disable' : 'Enable'} ${survey.name}`"
                      @update:model-value="toggleCsatSurvey(survey, $event)"
                    />
                  </div>
                </div>
              </template>
              <p v-else class="px-4 py-3 text-sm text-muted-foreground">
                No survey configured yet. Keep the first question short and specific.
              </p>

              <div class="grid gap-4 p-4">
                <div class="flex items-center justify-between gap-3">
                  <div>
                    <p class="text-sm font-medium">{{ csatDraft.id ? 'Edit survey' : 'New survey' }}</p>
                    <p class="text-[13px] text-muted-foreground">Ratings are collected without requiring sign-in.</p>
                  </div>
                  <Button v-if="csatDraft.id" variant="ghost" size="sm" @click="resetCsatDraft">New</Button>
                </div>
                <div class="grid gap-4 sm:grid-cols-2">
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-name">Name</FieldLabel>
                    <Input id="csat-survey-name" v-model="csatDraft.name" placeholder="Default CSAT" />
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-inbox">Inbox scope</FieldLabel>
                    <select id="csat-survey-inbox" v-model="csatDraft.inboxId" :class="selectClasses">
                      <option :value="null">All inboxes</option>
                      <option v-for="inbox in inboxes" :key="inbox.id" :value="inbox.id">{{ inbox.name }}</option>
                    </select>
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-scale">Scale</FieldLabel>
                    <select id="csat-survey-scale" v-model="csatDraft.scale" :class="selectClasses">
                      <option value="csat_5">1–5 satisfaction</option>
                      <option value="thumbs">Thumbs up / down</option>
                      <option value="nps_10">0–10 likelihood</option>
                    </select>
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-trigger">Send after</FieldLabel>
                    <select id="csat-survey-trigger" v-model="csatDraft.sendTrigger" :class="selectClasses">
                      <option value="on_resolve">Conversation resolves</option>
                      <option value="on_close">Conversation closes</option>
                    </select>
                  </Field>
                </div>
                <Field class="gap-2">
                  <FieldLabel for="csat-survey-question">Question</FieldLabel>
                  <Input
                    id="csat-survey-question"
                    v-model="csatDraft.question"
                    placeholder="How was your support experience?"
                  />
                </Field>
                <Field class="gap-2">
                  <FieldLabel for="csat-survey-follow-up">Follow-up prompt (optional)</FieldLabel>
                  <Input
                    id="csat-survey-follow-up"
                    v-model="csatDraft.followUpQuestion"
                    placeholder="What could we improve?"
                  />
                </Field>
                <div class="grid gap-4 sm:grid-cols-2">
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-delay">Delay (minutes)</FieldLabel>
                    <Input id="csat-survey-delay" v-model.number="csatDraft.delayMinutes" type="number" min="0" />
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="csat-survey-cooldown">Contact cooldown (days)</FieldLabel>
                    <Input id="csat-survey-cooldown" v-model.number="csatDraft.cooldownDays" type="number" min="0" />
                  </Field>
                </div>
              </div>
            </div>
            <template v-if="!isLoadingCsatSurveys && !csatSurveysError" #footer>
              <div class="mr-auto flex items-center gap-2">
                <Switch id="csat-survey-enabled" v-model="csatDraft.isEnabled" />
                <Label for="csat-survey-enabled">Enable dispatch</Label>
              </div>
              <Button data-testid="support-csat-save" :disabled="isSavingCsatSurvey" @click="saveCsatSurvey">
                <Icon v-if="isSavingCsatSurvey" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                {{ csatDraft.id ? 'Update survey' : 'Save survey' }}
              </Button>
            </template>
          </SettingsSection>

          <!-- Automation control room -->
          <SettingsSection
            v-if="canManageProjectSupport"
            v-show="active === 'automation'"
            id="automation"
            data-testid="support-automation-settings"
            class="scroll-mt-16"
            title="Automation control room"
            description="Turn triage intent into ordered, auditable moves across every inbox."
          >
            <template #actions>
              <Badge variant="muted">{{ automationRules.filter((rule) => rule.isEnabled).length }} live</Badge>
            </template>
            <div v-if="isLoadingAutomationRules" class="space-y-2 p-4">
              <Skeleton v-for="i in 2" :key="i" class="h-12 w-full" />
            </div>
            <div v-else-if="automationRulesError" class="p-4 text-sm">
              <p class="mb-2 text-destructive">{{ automationRulesError }}</p>
              <Button variant="outline" size="sm" @click="loadAutomationRules">Retry</Button>
            </div>
            <div v-else class="divide-y">
              <div v-if="automationRules.length === 0" class="px-4 py-3 text-sm text-muted-foreground">
                No rules yet. Start with a narrow condition and one reversible action.
              </div>
              <template v-else>
                <div
                  v-for="rule in automationRules"
                  :key="rule.id"
                  class="grid gap-3 px-4 py-3 transition-colors hover:bg-muted/50 sm:grid-cols-[1fr_auto_auto] sm:items-center"
                  data-testid="support-automation-rule-row"
                >
                  <div class="min-w-0">
                    <div class="flex items-center gap-2">
                      <span
                        class="h-2 w-2 shrink-0 rounded-full"
                        :class="rule.isEnabled ? 'bg-success' : 'bg-muted-foreground/40'"
                      />
                      <p class="truncate text-sm font-medium">{{ rule.name }}</p>
                      <Badge variant="muted" class="text-[10px] uppercase">
                        {{ rule.trigger.replaceAll('_', ' ') }}
                      </Badge>
                    </div>
                    <p class="mt-0.5 truncate pl-4 text-xs text-muted-foreground">
                      {{ (rule.conditions?.all || rule.conditions?.any || []).length }} conditions ·
                      {{ rule.actions?.length || 0 }} actions · {{ rule.runCount || 0 }} runs
                    </p>
                  </div>
                  <div class="flex items-center gap-1">
                    <Button variant="ghost" size="sm" @click="editAutomationRule(rule)">Edit</Button>
                    <Button variant="ghost" size="sm" @click="loadAutomationRuns(rule)">History</Button>
                    <Button variant="ghost" size="sm" class="text-destructive" @click="deleteAutomationRule(rule)">
                      <Icon name="lucide:trash-2" class="h-4 w-4" />
                    </Button>
                  </div>
                  <Switch
                    :model-value="rule.isEnabled"
                    :aria-label="`${rule.isEnabled ? 'Disable' : 'Enable'} ${rule.name}`"
                    @update:model-value="toggleAutomationRule(rule, $event)"
                  />
                </div>
              </template>

              <div class="grid lg:grid-cols-[1.15fr_0.85fr] lg:divide-x max-lg:divide-y">
                <div class="space-y-4 p-4">
                  <div class="flex items-center justify-between gap-3">
                    <div>
                      <p class="text-sm font-medium">
                        {{ automationDraft.id ? 'Edit rule' : 'New rule' }}
                      </p>
                      <p class="text-[13px] text-muted-foreground">Conditions are evaluated top to bottom.</p>
                    </div>
                    <Button v-if="automationDraft.id" variant="ghost" size="sm" @click="resetAutomationDraft"
                      >New</Button
                    >
                  </div>
                  <div class="grid gap-4 sm:grid-cols-2">
                    <Field class="gap-2">
                      <FieldLabel for="automation-rule-name">Rule name</FieldLabel>
                      <Input
                        id="automation-rule-name"
                        v-model="automationDraft.name"
                        placeholder="Enterprise escalation"
                      />
                    </Field>
                    <Field class="gap-2">
                      <FieldLabel for="automation-rule-trigger">Trigger</FieldLabel>
                      <select id="automation-rule-trigger" v-model="automationDraft.trigger" :class="selectClasses">
                        <option value="conversation_created">Conversation created</option>
                        <option value="conversation_updated">Conversation updated</option>
                        <option value="message_created">Message created</option>
                        <option value="time_based">Time based</option>
                      </select>
                    </Field>
                    <Field class="gap-2">
                      <FieldLabel for="automation-rule-order">Order</FieldLabel>
                      <Input
                        id="automation-rule-order"
                        v-model.number="automationDraft.sortOrder"
                        type="number"
                        min="0"
                      />
                    </Field>
                  </div>

                  <div class="space-y-2 border-t pt-4">
                    <div class="flex items-center justify-between gap-3">
                      <Label>Match</Label>
                      <select v-model="automationDraft.group" :class="selectClasses + ' w-auto text-xs'">
                        <option value="all">All conditions</option>
                        <option value="any">Any condition</option>
                      </select>
                    </div>
                    <div
                      v-for="(condition, index) in automationDraft.conditions"
                      :key="condition.key"
                      class="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]"
                    >
                      <select v-model="condition.field" :class="selectClasses + ' text-xs'">
                        <option value="company">Company</option>
                        <option value="priority">Priority</option>
                        <option value="status">Status</option>
                        <option value="tag">Tag</option>
                        <option value="assignee">Assignee</option>
                        <option value="subject">Subject</option>
                        <option value="body">Body</option>
                      </select>
                      <select v-model="condition.operator" :class="selectClasses + ' text-xs'">
                        <option value="equals">Equals</option>
                        <option value="contains">Contains</option>
                        <option value="matches">Matches</option>
                        <option value="not_equals">Does not equal</option>
                      </select>
                      <Input v-model="condition.value" class="text-xs" placeholder="Value" />
                      <Button
                        variant="ghost"
                        size="icon"
                        :disabled="automationDraft.conditions.length === 1"
                        @click="removeAutomationCondition(index)"
                      >
                        <Icon name="lucide:x" class="h-4 w-4" />
                      </Button>
                    </div>
                    <Button variant="outline" size="sm" @click="addAutomationCondition">
                      <Icon name="lucide:plus" class="mr-1 h-3 w-3" /> Add condition
                    </Button>
                  </div>

                  <div class="space-y-2 border-t pt-4">
                    <div class="flex items-center justify-between gap-3">
                      <Label>Then do</Label>
                      <span class="text-xs text-muted-foreground">ordered actions</span>
                    </div>
                    <div
                      v-for="(action, index) in automationDraft.actions"
                      :key="action.key"
                      class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
                    >
                      <select v-model="action.type" :class="selectClasses + ' text-xs'">
                        <option value="set_status">Set status</option>
                        <option value="set_priority">Set priority</option>
                        <option value="assign_to_agent">Assign to agent</option>
                        <option value="add_tag">Add tag</option>
                        <option value="remove_tag">Remove tag</option>
                        <option value="add_private_note">Add private note</option>
                        <option value="call_webhook">Call webhook</option>
                      </select>
                      <Input v-model="action.value" class="text-xs" placeholder="Value or id" />
                      <Button
                        variant="ghost"
                        size="icon"
                        :disabled="automationDraft.actions.length === 1"
                        @click="removeAutomationAction(index)"
                      >
                        <Icon name="lucide:x" class="h-4 w-4" />
                      </Button>
                    </div>
                    <Button variant="outline" size="sm" @click="addAutomationAction">
                      <Icon name="lucide:plus" class="mr-1 h-3 w-3" /> Add action
                    </Button>
                  </div>

                  <div class="flex justify-end border-t pt-4">
                    <Button
                      data-testid="support-automation-save"
                      :disabled="isSavingAutomationRule"
                      @click="saveAutomationRule"
                    >
                      <Icon v-if="isSavingAutomationRule" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                      {{ automationDraft.id ? 'Update rule' : 'Save rule' }}
                    </Button>
                  </div>
                </div>

                <div class="divide-y">
                  <div class="p-4">
                    <div class="flex items-center gap-2">
                      <Icon name="lucide:flask-conical" class="h-4 w-4 text-muted-foreground" />
                      <p class="text-sm font-medium">Dry run</p>
                    </div>
                    <p class="mt-0.5 text-[13px] text-muted-foreground">
                      Preview matching actions against a real conversation without writing state.
                    </p>
                    <div class="mt-3 flex gap-2">
                      <Input v-model="automationDryRunConversationId" placeholder="Conversation ID" />
                      <Button
                        variant="outline"
                        class="shrink-0"
                        :disabled="isRunningAutomationDryRun"
                        @click="runAutomationDryRun"
                      >
                        Run
                      </Button>
                    </div>
                    <p v-if="automationDryRunError" class="mt-2 text-xs text-destructive">
                      {{ automationDryRunError }}
                    </p>
                    <div v-if="automationDryRunResult" class="mt-3 divide-y border-t">
                      <div
                        v-for="evaluation in automationDryRunResult.evaluations"
                        :key="evaluation.ruleId"
                        class="flex items-center justify-between gap-2 py-2 text-xs"
                      >
                        <span class="truncate font-medium">{{ evaluation.ruleName }}</span>
                        <span class="shrink-0 font-mono text-muted-foreground"
                          >{{ evaluation.actions.length }} actions</span
                        >
                      </div>
                    </div>
                  </div>

                  <div v-if="automationRuns.length" class="p-4">
                    <div class="flex items-center justify-between gap-3">
                      <p class="text-sm font-medium">Run history</p>
                      <span class="text-xs text-muted-foreground">{{ automationRuns.length }} latest</span>
                    </div>
                    <div class="mt-2 divide-y">
                      <div
                        v-for="run in automationRuns.slice(0, 6)"
                        :key="run.id"
                        class="flex items-center justify-between gap-3 py-2 text-xs"
                      >
                        <span class="font-mono text-muted-foreground">{{ run.status }}</span>
                        <span class="truncate">{{ run.error || `${(run.appliedActions || []).length} actions` }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </SettingsSection>

          <SupportFormsSettings
            v-if="canManageProjectSupport"
            v-show="active === 'forms'"
            :project-id="activeProjectId"
            :inboxes="inboxes"
            :select-classes="selectClasses"
          />

          <!-- Domains moved to Project settings -> Email -->
          <div
            v-show="active === 'addresses'"
            id="sending-domains"
            class="scroll-mt-16 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
            data-testid="support-domains-moved"
          >
            <p class="min-w-0 flex-1 text-muted-foreground">
              Domains and email addresses are managed per project. Connect a domain and create addresses in Project
              settings.
            </p>
            <Button variant="outline" size="sm" as-child>
              <NuxtLink to="/project/settings?tab=email">
                <Icon name="lucide:mail" class="mr-1.5 h-4 w-4" />
                Open Project settings → Email
              </NuxtLink>
            </Button>
          </div>

          <!-- Inbox settings -->
          <template v-if="hasInboxes">
            <div v-if="inboxes.length > 1" v-show="isInboxSection(active)" class="flex items-center gap-3">
              <Label for="inbox-switcher" class="shrink-0">Inbox</Label>
              <select
                id="inbox-switcher"
                v-model="selectedInboxId"
                :class="selectClasses + ' max-w-xs'"
                @change="handleInboxSwitch"
              >
                <option v-for="inbox in inboxes" :key="inbox.id" :value="inbox.id">{{ inbox.name }}</option>
              </select>
            </div>

            <!-- General -->
            <SettingsSection
              v-show="active === 'general'"
              id="general"
              class="scroll-mt-16"
              title="General"
              description="Basic identity for this inbox."
              padded
            >
              <FieldGroup class="gap-4">
                <Field class="gap-2">
                  <FieldLabel for="general-name">Name</FieldLabel>
                  <Input
                    id="general-name"
                    v-model="generalName"
                    :disabled="isSavingGeneral || !canManageInbox"
                    :readonly="!canManageInbox"
                  />
                </Field>
                <div class="grid gap-4 sm:grid-cols-2">
                  <Field class="gap-2">
                    <FieldLabel for="general-from-address">From address</FieldLabel>
                    <SupportFromAddressPicker
                      :key="selectedInboxId"
                      v-model="generalEmailAddress"
                      input-id="general-from-address"
                      :policy="senderPolicy"
                      :loading="!sendingDomainsLoaded"
                      :domains="sendingDomainsInfo?.domains || []"
                      :platform-addresses="platformAddresses"
                      :domains-enabled="sendingDomainsInfo?.enabled === true"
                      :disabled="isSavingGeneral || !canManageInbox"
                      :readonly="!canManageInbox"
                      @update:valid="fromPickerValid = $event"
                    />
                    <FieldDescription class="text-xs">Used as the From on outgoing replies.</FieldDescription>
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="general-from-name">From name</FieldLabel>
                    <Input
                      id="general-from-name"
                      v-model="generalFromName"
                      placeholder="Acme Support"
                      :disabled="isSavingGeneral || !canManageInbox"
                      :readonly="!canManageInbox"
                    />
                  </Field>
                </div>

                <div v-if="isLoadingSendingStatus" class="space-y-2">
                  <Skeleton class="h-10 w-full" />
                </div>
                <div v-else-if="sendingStatusError" class="text-sm">
                  <p class="text-destructive mb-2">{{ sendingStatusError }}</p>
                  <Button variant="outline" size="sm" @click="loadSendingStatus">Retry</Button>
                </div>
                <template v-else-if="sendingStatus">
                  <p v-if="!sendingStatus.address" class="text-sm text-muted-foreground">
                    Set a From address above to have it checked against your provider.
                  </p>
                  <div
                    v-else-if="sendingStatus.authorization.status === 'pending'"
                    class="flex items-start gap-2 rounded-md bg-warning/10 text-warning px-3 py-2.5 text-sm"
                    data-testid="support-settings-sending-pending"
                  >
                    <Icon name="lucide:clock" class="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Replies are blocked until {{ sendingStatus.authorization.domain.domain }} is verified. Publish its
                      DNS records in
                      <NuxtLink to="/project/settings?tab=email" class="underline">Project settings → Email</NuxtLink>.
                    </span>
                  </div>
                  <div
                    v-else-if="sendingStatus.authorization.status === 'unauthorized'"
                    class="flex items-start gap-2 rounded-md bg-warning/10 text-warning px-3 py-2.5 text-sm"
                    data-testid="support-settings-sending-unauthorized"
                    :data-reason="sendingStatus.authorization.reason || undefined"
                  >
                    <Icon name="lucide:alert-triangle" class="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{{ sendingUnauthorizedMessage }}</span>
                  </div>
                  <div
                    v-else-if="sendingStatus.authorization.status === 'authorized'"
                    class="flex items-center gap-2 rounded-md bg-success/10 text-success px-3 py-2.5 text-sm"
                    data-testid="support-settings-sending-authorized"
                  >
                    <Icon name="lucide:check-circle-2" class="w-4 h-4 shrink-0" />
                    <span v-if="sendingStatus.authorization.platform"
                      >"{{ sendingStatus.address }}" is your Veerify address and is ready to send.</span
                    >
                    <span v-else-if="sendingStatus.policy === 'project' && sendingStatus.authorization.domain"
                      >Your project has verified {{ sendingStatus.authorization.domain.domain }}, so replies can be sent
                      as "{{ sendingStatus.address }}".</span
                    >
                    <span v-else>Your provider is verified to send as "{{ sendingStatus.address }}".</span>
                  </div>
                  <div
                    v-else
                    class="flex items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-sm text-muted-foreground"
                    data-testid="support-settings-sending-unknown"
                  >
                    <Icon name="lucide:help-circle" class="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Cannot verify whether "{{ sendingStatus.address }}" is authorized to send ({{
                        sendingStatus.authorization.reason
                      }}). This is not a failure — most deployments have not set a provider account credential yet.
                    </span>
                  </div>
                </template>

                <Field class="gap-2">
                  <FieldLabel for="general-signature">Signature</FieldLabel>
                  <Textarea
                    id="general-signature"
                    v-model="generalSignature"
                    rows="5"
                    :disabled="isSavingGeneral || !canManageInbox"
                    :readonly="!canManageInbox"
                  />
                  <FieldDescription class="text-xs">Appended to outgoing replies.</FieldDescription>
                </Field>
              </FieldGroup>
              <template v-if="canManageInbox" #footer>
                <Button
                  data-testid="support-inbox-settings-save"
                  :disabled="isSavingGeneral || !generalHasChanges || !fromPickerValid"
                  @click="saveGeneral"
                >
                  <Icon v-if="isSavingGeneral" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
                  Save changes
                </Button>
              </template>
            </SettingsSection>

            <!-- Canned responses -->
            <SettingsSection
              v-show="active === 'canned-responses'"
              id="canned-responses"
              class="scroll-mt-16"
              data-testid="support-canned-responses"
              title="Canned responses"
              description="Shortcuts agents can insert from the support composer."
            >
              <div v-if="isLoadingCannedResponses" class="space-y-2 p-4">
                <Skeleton v-for="i in 2" :key="i" class="h-12 w-full" />
              </div>
              <div v-else-if="cannedResponsesError" class="p-4 text-sm">
                <p class="text-destructive mb-2">{{ cannedResponsesError }}</p>
                <Button variant="outline" size="sm" @click="loadCannedResponses()">Retry</Button>
              </div>
              <div v-else>
                <p v-if="cannedResponses.length === 0" class="px-4 py-3 text-sm text-muted-foreground">
                  No canned responses saved yet.
                </p>
                <div v-else class="divide-y">
                  <div
                    v-for="response in cannedResponses"
                    :key="response.id"
                    data-testid="support-canned-response-row"
                    class="flex items-start justify-between gap-3 px-4 py-3"
                  >
                    <div class="min-w-0 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="font-mono text-sm">/{{ response.shortcode }}</span>
                        <span class="text-sm font-medium">{{ response.title }}</span>
                      </div>
                      <p class="whitespace-pre-wrap text-[13px] text-muted-foreground">{{ response.body }}</p>
                    </div>
                    <div class="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        data-testid="support-canned-response-edit"
                        :aria-label="`Edit canned response ${response.shortcode}`"
                        :disabled="isSavingCannedResponse || deletingCannedResponseId === response.id"
                        @click="editCannedResponse(response)"
                      >
                        <Icon name="lucide:pencil" class="w-4 h-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        data-testid="support-canned-response-delete"
                        :aria-label="`Delete canned response ${response.shortcode}`"
                        :disabled="isSavingCannedResponse || deletingCannedResponseId === response.id"
                        @click="deleteCannedResponse(response)"
                      >
                        <Icon name="lucide:trash-2" class="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              <div class="grid gap-4 p-4">
                <div class="grid gap-4 sm:grid-cols-2">
                  <Field class="gap-2">
                    <FieldLabel for="canned-response-shortcode">Shortcode</FieldLabel>
                    <Input
                      id="canned-response-shortcode"
                      v-model="cannedResponseShortcode"
                      class="font-mono"
                      placeholder="greeting"
                      :disabled="isSavingCannedResponse"
                    />
                  </Field>
                  <Field class="gap-2">
                    <FieldLabel for="canned-response-title">Title</FieldLabel>
                    <Input
                      id="canned-response-title"
                      v-model="cannedResponseTitle"
                      placeholder="Friendly greeting"
                      :disabled="isSavingCannedResponse"
                    />
                  </Field>
                </div>
                <Field class="gap-2">
                  <FieldLabel for="canned-response-body">Body</FieldLabel>
                  <Textarea
                    id="canned-response-body"
                    v-model="cannedResponseBody"
                    rows="5"
                    placeholder="Hi {{contact.name}}, {{agent.name}} here."
                    :disabled="isSavingCannedResponse"
                  />
                </Field>
              </div>
              <template #footer>
                <Button
                  v-if="editingCannedResponseId"
                  variant="outline"
                  :disabled="isSavingCannedResponse"
                  @click="resetCannedResponseForm"
                >
                  Cancel
                </Button>
                <Button
                  data-testid="support-canned-response-submit"
                  :disabled="
                    isSavingCannedResponse ||
                    !cannedResponseShortcode.trim() ||
                    !cannedResponseTitle.trim() ||
                    !cannedResponseBody.trim()
                  "
                  @click="saveCannedResponse"
                >
                  <Icon v-if="isSavingCannedResponse" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
                  {{ editingCannedResponseId ? 'Save response' : 'Add response' }}
                </Button>
              </template>
            </SettingsSection>

            <SupportMacrosSettings
              v-show="active === 'macros'"
              :project-id="activeProjectId"
              :members="projectMembers"
              :select-classes="selectClasses"
            />

            <!-- Channel (SUP-03-13) -->
            <SettingsSection
              v-show="active === 'channel'"
              id="channel"
              class="scroll-mt-16"
              data-testid="support-settings-channel"
              title="Channel"
              description="How inbound mail reaches this inbox. The provider and its webhook credentials are set once per deployment as environment variables, not here — so this shows what is configured rather than editing it."
              padded
            >
              <div v-if="isLoadingChannel" class="space-y-2">
                <Skeleton v-for="i in 3" :key="i" class="h-8 w-full" />
              </div>

              <div v-else-if="channelError" class="text-sm">
                <p class="text-destructive mb-2">Could not load channel status</p>
                <Button variant="outline" size="sm" @click="loadChannelStatus">Retry</Button>
              </div>

              <div v-else-if="channel" class="space-y-4">
                <div class="flex flex-wrap items-center gap-2">
                  <Badge :variant="channelReady ? 'success' : 'warning'" data-testid="support-settings-channel-state">
                    <Icon
                      :name="channelReady ? 'lucide:check-circle-2' : 'lucide:alert-triangle'"
                      class="w-3.5 h-3.5"
                    />
                    {{ channelReady ? 'Ready to receive' : 'Not receiving mail' }}
                  </Badge>
                  <span class="text-sm text-muted-foreground"
                    >Provider: <strong>{{ channel.provider }}</strong></span
                  >
                </div>

                <p
                  v-if="!channel.driverAvailable || !channel.credentialsConfigured"
                  class="text-sm text-muted-foreground"
                  data-testid="support-settings-channel-unavailable"
                >
                  Email isn't available right now. Contact support.
                </p>

                <div class="space-y-1.5">
                  <Label>Webhook URL to register with {{ channel.provider }}</Label>
                  <div class="flex items-center gap-2">
                    <Input :model-value="webhookUrl" readonly data-testid="support-settings-channel-webhook" />
                    <Button variant="outline" size="sm" @click="copy(webhookUrl)">Copy</Button>
                  </div>
                </div>

                <div v-if="primaryAddress" class="space-y-1.5">
                  <Label>Forward mail to</Label>
                  <div class="flex items-center gap-2">
                    <Input :model-value="primaryAddress" readonly data-testid="support-settings-channel-forward" />
                    <Button variant="outline" size="sm" @click="copy(primaryAddress)">Copy</Button>
                  </div>
                  <p class="text-xs text-muted-foreground">
                    Point an MX record or a forwarding rule at this address. Create more addresses in Project settings,
                    Email, to receive mail for other addresses in this inbox.
                  </p>
                </div>
                <p v-else class="text-sm text-muted-foreground">
                  Add a receiving address below before pointing mail at this inbox.
                </p>

                <div v-if="platformAddress" class="space-y-1.5" data-testid="support-settings-platform-address">
                  <Label>Forward your support address to</Label>
                  <div class="flex items-center gap-2">
                    <Input
                      :model-value="platformAddress"
                      readonly
                      data-testid="support-settings-channel-platform-forward"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="support-settings-platform-copy"
                      @click="copy(platformAddress)"
                      >Copy</Button
                    >
                    <Button
                      v-if="canManageInbox"
                      variant="outline"
                      size="sm"
                      data-testid="support-settings-platform-regenerate"
                      :disabled="isRegeneratingPlatformAddress"
                      @click="isRegenerateDialogOpen = true"
                      >Regenerate</Button
                    >
                  </div>
                  <p class="text-xs text-muted-foreground">
                    In Google Workspace or Microsoft 365, add a forwarding rule from your support address to this
                    address. Gmail's forwarding confirmation arrives here as a ticket.
                  </p>
                </div>
                <div
                  v-else-if="canManageInbox && channel.platformForwardingEnabled"
                  class="space-y-1.5"
                  data-testid="support-settings-platform-create"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    :disabled="isCreatingPlatformAddress"
                    @click="createPlatformAddress"
                  >
                    <Icon v-if="isCreatingPlatformAddress" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
                    Create forwarding address
                  </Button>
                  <p class="text-xs text-muted-foreground">
                    Get a Veerify address to forward your own support mailbox to.
                  </p>
                </div>
              </div>
            </SettingsSection>

            <!-- Agents -->
            <SettingsSection
              v-show="active === 'agents'"
              id="agents"
              class="scroll-mt-16"
              title="Agents"
              description="People who can work this inbox. Inbox access is separate from project membership — a project member does not automatically get access to this inbox."
            >
              <div v-if="isSwitchingInbox" class="space-y-2 p-4">
                <Skeleton v-for="i in 2" :key="i" class="h-10 w-full" />
              </div>
              <div v-else>
                <p v-if="members.length === 0" class="px-4 py-3 text-sm text-muted-foreground">
                  No agents have access to this inbox yet.
                </p>
                <div v-else class="divide-y">
                  <div
                    v-for="member in members"
                    :key="member.id"
                    data-testid="support-inbox-member-row"
                    class="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div class="flex items-center gap-3 min-w-0">
                      <Avatar class="h-8 w-8 shrink-0">
                        <AvatarFallback>{{ initials(member.userName || member.userEmail) }}</AvatarFallback>
                      </Avatar>
                      <div class="min-w-0">
                        <p class="text-sm font-medium truncate">{{ member.userName || member.userEmail }}</p>
                        <p class="text-[13px] text-muted-foreground truncate">{{ member.userEmail }}</p>
                      </div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      <Badge variant="outline">{{ member.role }}</Badge>
                      <Button
                        v-if="canManageMembers"
                        data-testid="support-remove-inbox-member"
                        :aria-label="
                          'Remove inbox member ' +
                          (member.userName || member.userEmail) +
                          (member.userName && member.userEmail ? ' (' + member.userEmail + ')' : '')
                        "
                        variant="ghost"
                        size="icon"
                        :disabled="removingMemberId === member.id"
                        @click="openRemoveMemberDialog(member)"
                      >
                        <Icon name="lucide:x" class="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              <p
                v-if="!isSwitchingInbox && availableProjectMembers.length === 0"
                class="px-4 py-3 text-sm text-muted-foreground"
              >
                Every project member already has access to this inbox.
              </p>
              <div
                v-else-if="!isSwitchingInbox && canManageMembers"
                class="flex flex-col gap-3 p-4 sm:flex-row sm:items-start"
              >
                <Field class="flex-1 gap-2">
                  <FieldLabel for="new-member-select">Project member</FieldLabel>
                  <select id="new-member-select" v-model="newMemberUserId" :class="selectClasses">
                    <option value="" disabled>Select a project member</option>
                    <option v-for="tm in availableProjectMembers" :key="tm.id" :value="tm.userId">
                      {{ tm.userName || tm.userEmail }}
                    </option>
                  </select>
                </Field>
                <Field class="gap-2 sm:w-56">
                  <FieldLabel for="new-member-role">Role</FieldLabel>
                  <select id="new-member-role" v-model="newMemberRole" :class="selectClasses">
                    <option value="agent">Agent</option>
                    <option value="supervisor">Supervisor</option>
                    <option value="admin">Admin</option>
                  </select>
                  <FieldDescription class="text-xs">{{ roleDescriptions[newMemberRole] }}</FieldDescription>
                </Field>
                <Button
                  class="sm:mt-[1.375rem]"
                  data-testid="support-add-inbox-member"
                  :disabled="isAddingMember || !newMemberUserId"
                  @click="addMember"
                >
                  <Icon v-if="isAddingMember" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
                  Add inbox member
                </Button>
              </div>
            </SettingsSection>

            <!-- Receiving addresses (read-only; managed in Project settings -> Email) -->
            <SettingsSection
              v-show="active === 'addresses'"
              id="addresses"
              class="scroll-mt-16"
              data-testid="support-settings-addresses"
              title="Receiving addresses"
              description="Mail sent to any of these addresses lands in this inbox."
            >
              <template #actions>
                <Button variant="outline" size="sm" as-child>
                  <NuxtLink to="/project/settings?tab=email" data-testid="support-addresses-manage">
                    Manage addresses in Project settings → Email
                  </NuxtLink>
                </Button>
              </template>
              <div v-if="isSwitchingInbox" class="space-y-2 p-4">
                <Skeleton v-for="i in 2" :key="i" class="h-8 w-full" />
              </div>
              <p v-else-if="addresses.length === 0" class="px-4 py-3 text-sm text-muted-foreground">
                No receiving addresses configured yet.
              </p>
              <ul v-else class="divide-y">
                <li
                  v-for="address in addresses"
                  :key="address.id"
                  class="flex flex-wrap items-center gap-2 px-4 py-2.5"
                >
                  <span class="font-mono text-sm break-all">{{ address.address }}</span>
                  <Badge v-if="address.address.startsWith('*@')" variant="muted">Catch-all</Badge>
                  <Badge v-if="address.isPrimary" variant="outline">Primary</Badge>
                  <Badge v-if="address.kind === 'platform'" variant="outline">Veerify forwarding</Badge>
                  <span v-if="address.behaviour" class="text-xs text-muted-foreground">· {{ address.behaviour }}</span>
                </li>
              </ul>
            </SettingsSection>
          </template>
        </div>
      </template>
    </SettingsTabs>

    <!-- Error -->
    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <Icon name="lucide:alert-circle" class="w-6 h-6 text-destructive mx-auto mb-3" />
      <p class="text-sm font-medium mb-1">Failed to load inbox settings</p>
      <p class="text-[13px] text-muted-foreground mb-4">{{ error }}</p>
      <Button variant="outline" @click="initPage">
        <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
        Try again
      </Button>
    </div>

    <!-- Support switched off for this project -->
    <div
      v-else-if="supportDisabled"
      data-testid="support-disabled"
      class="rounded-lg border bg-card px-4 py-8 text-center space-y-3"
    >
      <Icon name="lucide:life-buoy" class="w-6 h-6 text-muted-foreground mx-auto" />
      <p class="text-sm font-medium">Inbox is switched off for this project</p>
      <template v-if="activeProject?.role === 'admin'">
        <p class="text-[13px] text-muted-foreground">Switch it on under Project settings, Tools.</p>
        <Button as-child variant="outline">
          <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
        </Button>
      </template>
      <p v-else class="text-[13px] text-muted-foreground flex items-center justify-center gap-1.5">
        <Icon name="lucide:lock" class="w-3.5 h-3.5" />
        Project admins can switch the Inbox on.
      </p>
    </div>

    <!-- No inbox yet -->
    <SettingsSection
      v-else-if="!hasInboxes && canManageProjectSupport"
      title="Create your inbox"
      description="Your project doesn't have an inbox yet. Create one to start receiving and managing customer conversations."
      padded
    >
      <div class="grid gap-4 sm:grid-cols-2">
        <Field class="gap-2">
          <FieldLabel for="new-inbox-name">Name</FieldLabel>
          <Input
            id="new-inbox-name"
            v-model="newInboxName"
            placeholder="e.g. Customer Support"
            :disabled="isCreatingInbox"
            @input="onNewInboxNameInput"
          />
        </Field>
        <Field class="gap-2">
          <FieldLabel for="new-inbox-slug">Slug</FieldLabel>
          <Input
            id="new-inbox-slug"
            v-model="newInboxSlug"
            placeholder="customer-support"
            :disabled="isCreatingInbox"
            @input="onNewInboxSlugInput"
          />
        </Field>
      </div>
      <template #footer>
        <Button :disabled="isCreatingInbox || !newInboxName.trim() || !newInboxSlug.trim()" @click="createInbox">
          <Icon v-if="isCreatingInbox" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
          Create inbox
        </Button>
      </template>
    </SettingsSection>

    <div v-else-if="!hasInboxes" data-testid="support-no-assignment" class="rounded-lg border bg-card px-4 py-6">
      <p class="text-[15px] font-semibold">No inboxes are assigned to you.</p>
      <p class="mt-0.5 text-[13px] text-muted-foreground">Ask an inbox administrator to add you to an inbox.</p>
    </div>

    <div v-else-if="!selectedInboxId" data-testid="support-no-assignment" class="rounded-lg border bg-card px-4 py-6">
      <p class="text-[15px] font-semibold">No inboxes are assigned to you.</p>
      <p class="mt-0.5 text-[13px] text-muted-foreground">Ask an inbox administrator to add you to an inbox.</p>
    </div>

    <!-- Remove member confirmation -->
    <Dialog :open="isRemoveMemberDialogOpen" @update:open="isRemoveMemberDialogOpen = $event">
      <DialogContent class="sm:max-w-[420px]" data-testid="support-remove-member-dialog">
        <DialogHeader>
          <DialogTitle>Remove agent</DialogTitle>
          <DialogDescription v-if="isSelfRemoval">
            You are removing your own access. You will lose access to this inbox immediately; a project admin can add
            you back later.
          </DialogDescription>
          <DialogDescription v-else>
            Are you sure you want to remove "{{ memberPendingRemoval?.userName || memberPendingRemoval?.userEmail }}"
            from this inbox? They will lose access to its conversations.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="isRemoveMemberDialogOpen = false">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="removingMemberId === memberPendingRemoval?.id"
            @click="confirmRemoveMember"
          >
            <Icon
              v-if="removingMemberId === memberPendingRemoval?.id"
              name="lucide:loader-2"
              class="w-4 h-4 mr-2 animate-spin"
            />
            Remove member
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Regenerate forwarding address confirmation -->
    <Dialog :open="isRegenerateDialogOpen" @update:open="onRegenerateDialogToggle">
      <DialogContent class="sm:max-w-[420px]" data-testid="support-regenerate-platform-dialog">
        <DialogHeader>
          <DialogTitle>Regenerate forwarding address</DialogTitle>
          <DialogDescription>
            This replaces "{{ platformAddress }}" with a new address. The old address stops working immediately, so any
            forwarding rule that still points at it will lose mail until you update it.
            <template v-if="selectedInbox?.emailAddress === platformAddress">
              This inbox also sends from it, so its From address moves to the new address.
            </template>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" :disabled="isRegeneratingPlatformAddress" @click="onRegenerateDialogToggle(false)">
            Cancel
          </Button>
          <Button
            variant="destructive"
            :disabled="isRegeneratingPlatformAddress"
            data-testid="support-regenerate-platform-confirm"
            @click="regeneratePlatformAddress"
          >
            <Icon v-if="isRegeneratingPlatformAddress" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Regenerate address
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Late notice: pinned to the bottom of the viewport so it never pushes content down -->
    <div
      v-if="inboxAccessError"
      data-testid="support-inbox-access-error"
      class="sticky bottom-[calc(1rem+var(--mobile-tab-bar-offset,0px))] z-20 rounded-lg border border-destructive/30 bg-background p-3 text-sm text-destructive shadow-md"
      role="alert"
    >
      {{ inboxAccessError }}
    </div>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'

const INBOX_SECTIONS = [
  { id: 'general', label: 'General', icon: 'lucide:settings' },
  { id: 'canned-responses', label: 'Canned responses', icon: 'lucide:message-square-text' },
  { id: 'macros', label: 'Macros', icon: 'lucide:square-play' },
  { id: 'channel', label: 'Channel', icon: 'lucide:radio-tower' },
  { id: 'agents', label: 'Agents', icon: 'lucide:users' },
  { id: 'addresses', label: 'Addresses', icon: 'lucide:at-sign' },
]

// Project-wide sections, for project admins.
const PROJECT_SECTIONS = [
  { id: 'project-policy', label: 'Policy', icon: 'lucide:link' },
  { id: 'sla', label: 'SLA', icon: 'lucide:timer' },
  { id: 'csat', label: 'CSAT', icon: 'lucide:smile' },
  { id: 'automation', label: 'Automation', icon: 'lucide:workflow' },
  { id: 'forms', label: 'Website forms', icon: 'lucide:file-input' },
]

const INBOX_SECTION_IDS = new Set(INBOX_SECTIONS.map((section) => section.id))

export default {
  name: 'SupportSettingsPage',

  data() {
    return {
      activeProjectId: '',
      activeProject: null,
      supportDisabled: false,
      feedbackEnabled: true,
      inboxes: [],
      selectedInboxId: '',
      members: [],
      addresses: [],
      projectMembers: [],
      projectSettings: null,
      projectSettingsCapabilities: {},
      autoLinkFeedback: false,
      slaSettings: null,
      isLoadingSla: false,
      isSavingSla: false,
      slaError: null,
      slaHolidayText: '',
      slaDraft: {
        id: null,
        name: 'Default business hours',
        timezone: 'UTC',
        weeklySchedule: {},
        holidays: [],
        isDefault: true,
      },
      slaPolicyDraft: {
        id: null,
        name: 'Default policy',
        conditions: {},
        escalation: { notifyAssignee: true, notifySupervisor: false, raisePriority: null },
        isDefault: true,
        sortOrder: 0,
        targets: [
          { metric: 'first_response', priority: null, targetMinutes: 240 },
          { metric: 'next_response', priority: null, targetMinutes: 240 },
          { metric: 'resolution', priority: null, targetMinutes: 1440 },
        ],
      },
      csatSurveys: [],
      isLoadingCsatSurveys: false,
      csatSurveysError: null,
      isSavingCsatSurvey: false,
      csatDraft: {
        id: null,
        inboxId: null,
        name: 'Default CSAT',
        scale: 'csat_5',
        question: 'How was your support experience?',
        followUpQuestion: 'What could we improve?',
        sendTrigger: 'on_resolve',
        delayMinutes: 0,
        cooldownDays: 30,
        isEnabled: false,
      },
      automationRules: [],
      isLoadingAutomationRules: false,
      automationRulesError: null,
      isSavingAutomationRule: false,
      automationDraft: {
        id: null,
        name: '',
        inboxId: null,
        trigger: 'conversation_created',
        group: 'all',
        conditions: [{ key: 'condition-initial', field: 'priority', operator: 'equals', value: 'urgent' }],
        actions: [{ key: 'action-initial', type: 'set_priority', value: 'urgent' }],
        isEnabled: true,
        sortOrder: 0,
      },
      automationRuns: [],
      automationDryRunConversationId: '',
      automationDryRunResult: null,
      automationDryRunError: null,
      isRunningAutomationDryRun: false,
      cannedResponses: [],
      currentUserId: '',
      inboxAccessError: null,
      requestToken: 0,
      isRecoveringInbox: false,
      recoveryOwnerToken: null,

      isLoading: true,
      error: null,
      isSwitchingInbox: false,
      isSavingProjectPolicy: false,

      roleDescriptions: {
        agent: 'Works conversations and applies existing tags.',
        supervisor: 'Also manages the shared tag list.',
        admin: 'Also manages inbox settings and members.',
      },

      // native <select> styling shared across the pickers on this page —
      // there is no shadcn Select component available in this worktree yet.
      selectClasses:
        'flex h-8 w-full rounded-md border border-input bg-transparent px-2.5 py-1 text-sm outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',

      // create-inbox form (empty state)
      newInboxName: '',
      newInboxSlug: '',
      slugManuallyEdited: false,
      isCreatingInbox: false,

      // general form
      generalName: '',
      generalSignature: '',
      generalEmailAddress: '',
      generalFromName: '',
      // Inbox id -> sequence number of its General save in flight. Kept per inbox, so switching
      // away frees the new inbox's form while switching back still waits for that inbox's save.
      savingGeneralInboxIds: {},
      generalSaveSeq: 0,

      // canned responses
      cannedResponseShortcode: '',
      cannedResponseTitle: '',
      cannedResponseBody: '',
      editingCannedResponseId: null,
      isLoadingCannedResponses: false,
      cannedResponsesError: null,
      isSavingCannedResponse: false,
      deletingCannedResponseId: null,

      // sending authorization (SUP-04-6)
      sendingStatus: null,
      sendingDomainsInfo: null,
      sendingDomainsLoaded: false,
      isCreatingPlatformAddress: false,
      isRegeneratingPlatformAddress: false,
      isRegenerateDialogOpen: false,
      fromPickerValid: true,
      isLoadingSendingStatus: true,
      sendingStatusError: null,

      // channel
      channel: null,
      isLoadingChannel: true,
      channelError: null,

      // agents
      newMemberUserId: '',
      newMemberRole: 'agent',
      isAddingMember: false,
      removingMemberId: null,
      memberPendingRemoval: null,
      isRemoveMemberDialogOpen: false,
    }
  },

  computed: {
    // Tabs for the selected inbox first, then the project-wide ones (admins). Ids match the old `#anchors`.
    sectionLinks() {
      if (!this.hasInboxes || !this.selectedInboxId) return []
      const links = INBOX_SECTIONS.slice()
      // The policy links feedback to contacts, so it only shows while Feedback is on.
      if (this.canManageProjectSupport) {
        links.push(...PROJECT_SECTIONS.filter((section) => section.id !== 'project-policy' || this.feedbackEnabled))
      }
      return links
    },

    showSections() {
      return !this.error && !this.supportDisabled && this.hasInboxes && Boolean(this.selectedInboxId)
    },

    sectionAliases() {
      return { 'sending-domains': 'addresses' }
    },

    hasInboxes() {
      return this.inboxes.length > 0
    },

    selectedInbox() {
      return this.inboxes.find((inbox) => inbox.id === this.selectedInboxId) || null
    },

    selectedCapabilities() {
      return this.selectedInbox?.capabilities || {}
    },

    canManageInbox() {
      return this.selectedCapabilities.canManageInbox === true
    },

    canManageMembers() {
      return this.selectedCapabilities.canManageMembers === true
    },

    canManageProjectSupport() {
      const caps = this.projectSettingsCapabilities
      return caps.canManageProjectSupport === true || caps.canManageProjectSupport === true
    },

    isSelfRemoval() {
      return this.memberPendingRemoval?.userId === this.currentUserId
    },

    availableProjectMembers() {
      const memberUserIds = new Set(this.members.map((m) => m.userId))
      return this.projectMembers.filter((tm) => !memberUserIds.has(tm.userId))
    },

    isSavingGeneral() {
      return Boolean(this.selectedInboxId && this.savingGeneralInboxIds[this.selectedInboxId])
    },

    generalHasChanges() {
      if (!this.selectedInbox) return false
      return (
        this.generalName !== (this.selectedInbox.name || '') ||
        this.generalSignature !== (this.selectedInbox.signature || '') ||
        this.generalEmailAddress !== (this.selectedInbox.emailAddress || '') ||
        this.generalFromName !== (this.selectedInbox.fromName || '')
      )
    },
    channelReady() {
      return Boolean(this.channel?.driverAvailable && this.channel?.credentialsConfigured)
    },

    webhookUrl() {
      if (!this.channel || !import.meta.client) return ''
      return `${window.location.origin}${this.channel.inboundPath}`
    },

    /**
     * The address a provider or MX record should point at. Prefers the one
     * flagged primary, since that is the inbox's canonical receiving address.
     */
    primaryAddress() {
      const list = this.addresses || []
      return (list.find((a) => a.isPrimary) || list[0])?.address || ''
    },

    senderPolicy() {
      // The server decides: SUPPORT_SENDER_POLICY=project applies even when the sending-domains feature is off.
      const policy = this.sendingDomainsInfo?.policy ?? this.sendingStatus?.policy
      return policy === 'project' ? 'project' : 'legacy'
    },

    /** The inbox's Veerify forwarding address (kind 'platform'), from channel-status or the address list. */
    platformAddress() {
      return this.channel?.platformAddress || (this.addresses || []).find((a) => a.kind === 'platform')?.address || ''
    },

    platformAddresses() {
      return this.platformAddress ? [this.platformAddress] : []
    },

    sendingUnauthorizedMessage() {
      const status = this.sendingStatus
      const address = status?.address
      if (!status || status.policy !== 'project') {
        // legacy policy keeps the provider-wide wording
        return `"${address}" is not on a domain your provider is verified to send from. Replies sent as this address may be rejected. Verify the domain with your provider, or use an address on a verified domain.`
      }
      const reason = status.authorization.reason
      if (reason === 'suspended') {
        const why = status.authorization.suspendedReason
        if (why === 'sender_rejected') {
          return `The domain for "${address}" is suspended: your email provider refused to send from it. Check that the domain is verified, then click Verify now in Project settings → Email.`
        }
        if (why === 'other') {
          return `The domain for "${address}" is suspended, so replies are blocked. Check it with Verify now in Project settings → Email.`
        }
        return `The domain for "${address}" is suspended because its DNS records were no longer found. Replies are blocked until you publish them again and verify the domain in Project settings → Email.`
      }
      if (reason === 'provider_mismatch') {
        return `"${address}" was verified with a different mail provider configuration. Register the domain again in Project settings → Email.`
      }
      const owned = status.authorization.projectDomains || status.authorization.teamDomains || []
      return owned.length
        ? `"${address}" is not on a domain your project has verified. Replies are blocked. Use an address on ${owned.join(', ')}.`
        : `"${address}" is not on a domain your project has verified. Replies are blocked. Add and verify the domain in Project settings → Email.`
    },

    slaWeekdays() {
      return ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
    },
  },

  created() {
    useHead({ title: 'Inbox settings' })
  },
  async mounted() {
    await this.initPage()
    if (import.meta.client) {
      window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
    }
  },

  beforeUnmount() {
    if (import.meta.client) {
      window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
    }
  },

  methods: {
    // The inbox switcher only applies to the per-inbox tabs.
    isInboxSection(id) {
      return INBOX_SECTION_IDS.has(id)
    },

    async handleActiveProjectChanged() {
      await this.initPage()
    },

    async initPage() {
      const token = ++this.requestToken
      this.isRecoveringInbox = false
      this.recoveryOwnerToken = null
      this.isLoading = true
      this.error = null
      this.inboxAccessError = null
      this.clearInboxScopedState()
      this.resetSendingDomainsState()

      try {
        const [activeContext, sessionResponse] = await Promise.all([loadActiveProject(), $fetch('/api/auth/session')])
        const activeProjectData = activeContext?.project
        if (token !== this.requestToken) return
        this.currentUserId = sessionResponse?.data?.user?.id || ''

        if (!activeProjectData?.id) {
          if (token === this.requestToken) {
            this.error = 'No active project found'
            this.isLoading = false
          }
          return
        }

        this.activeProjectId = activeProjectData.id
        this.activeProject = activeProjectData
        this.supportDisabled = activeContext.modules?.supportEnabled === false
        this.feedbackEnabled = activeContext.modules?.feedbackEnabled !== false
        if (this.supportDisabled) {
          this.isLoading = false
          return
        }

        const [inboxesResponse, projectMembersResponse, projectSettingsResponse] = await Promise.all([
          $fetch('/api/support/inboxes', { params: { projectId: this.activeProjectId } }),
          $fetch(`/api/projects/${encodeURIComponent(activeProjectData.slug)}/members`),
          $fetch(`/api/support/projects/${this.activeProjectId}/settings`),
        ])
        if (token !== this.requestToken) return

        this.inboxes = inboxesResponse?.data?.inboxes || []
        // Shape project members like the old member list the template reads.
        this.projectMembers = (projectMembersResponse?.data?.members || []).map((member) => ({
          id: member.userId,
          userId: member.userId,
          userName: member.name,
          userEmail: member.email,
        }))
        this.projectSettings = projectSettingsResponse?.data?.settings || null
        this.projectSettingsCapabilities = projectSettingsResponse?.data?.capabilities || {}
        this.autoLinkFeedback = this.projectSettings?.autoLinkFeedback === true
        this.loadSendingDomains(token, this.activeProjectId)
        if (this.canManageProjectSupport) {
          await Promise.all([this.loadSlaSettings(), this.loadCsatSurveys(), this.loadAutomationRules()])
        }

        if (this.inboxes.length > 0) {
          const requestedInboxId = this.$route.query.inboxId
          const requestedIsAccessible =
            typeof requestedInboxId === 'string' && this.inboxes.some((inbox) => inbox.id === requestedInboxId)
          this.selectedInboxId = requestedIsAccessible ? requestedInboxId : this.inboxes[0].id
          if (requestedInboxId && !requestedIsAccessible) {
            this.inboxAccessError = 'You do not have access to this inbox'
            await this.replaceInboxQuery(this.selectedInboxId)
          }
          this.syncGeneralForm()
          await this.loadInboxContext({ recovering: Boolean(requestedInboxId && !requestedIsAccessible) })
        } else if (this.$route.query.inboxId) {
          this.inboxAccessError = 'You do not have access to this inbox'
          await this.replaceInboxQuery(null)
        }
        if (token === this.requestToken) await this.loadCannedResponses({ token, projectId: this.activeProjectId })
      } catch (error) {
        if (token !== this.requestToken) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox()
          return
        }
        this.error = 'Something went wrong. Please try again.'
      } finally {
        if (token === this.requestToken) this.isLoading = false
      }
    },

    /** Project-scoped sending-domain state; a project switch must not leak the previous project's list into the picker. */
    resetSendingDomainsState() {
      this.sendingDomainsInfo = null
      this.sendingDomainsLoaded = false
      this.isRegenerateDialogOpen = false
      this.isCreatingPlatformAddress = false
      this.isRegeneratingPlatformAddress = false
    },

    clearInboxScopedState() {
      this.selectedInboxId = ''
      this.fromPickerValid = true
      this.members = []
      this.addresses = []
      this.sendingStatus = null
      this.sendingStatusError = null
      this.channel = null
      this.channelError = null
      this.cannedResponses = []
      this.cannedResponsesError = null
      this.resetCannedResponseForm()
      this.isSwitchingInbox = false
      this.isLoadingSendingStatus = false
      this.isLoadingChannel = false
      this.isLoadingCannedResponses = false
      // Member actions still in flight belong to the old context and skip their own resets. Pending
      // General saves stay locked per inbox (`savingGeneralInboxIds`); each save clears its own entry.
      this.isAddingMember = false
      this.removingMemberId = null
    },

    async replaceInboxQuery(inboxId) {
      if (!import.meta.client) return
      const query = { ...this.$route.query }
      if (inboxId) query.inboxId = inboxId
      else delete query.inboxId
      await this.$router.replace({ query }).catch(() => {})
    },

    async recoverFromForbiddenInbox({
      projectId = this.activeProjectId,
      sourceToken = this.requestToken,
      sourceInboxId = this.selectedInboxId,
    } = {}) {
      if (this.isRecoveringInbox) return
      if (!this.isCurrentRequest(sourceToken, projectId, sourceInboxId)) return
      this.isRecoveringInbox = true
      this.inboxAccessError = 'You do not have access to this inbox'
      this.clearInboxScopedState()
      const token = ++this.requestToken
      this.recoveryOwnerToken = token
      try {
        if (!this.isCurrentRecovery(token, projectId)) return
        const response = await $fetch('/api/support/inboxes', { params: { projectId } })
        if (!this.isCurrentRecovery(token, projectId)) return
        this.inboxes = response?.data?.inboxes || []
        try {
          if (!this.isCurrentRecovery(token, projectId)) return
          const settingsResponse = await $fetch(`/api/support/projects/${projectId}/settings`)
          if (this.isCurrentRecovery(token, projectId)) {
            this.projectSettings = settingsResponse?.data?.settings || null
            this.projectSettingsCapabilities = settingsResponse?.data?.capabilities || {}
            this.autoLinkFeedback = this.projectSettings?.autoLinkFeedback === true
          }
        } catch {
          if (this.isCurrentRecovery(token, projectId)) {
            this.projectSettings = null
            this.projectSettingsCapabilities = {}
            this.autoLinkFeedback = false
          }
        }
        if (!this.isCurrentRecovery(token, projectId)) return
        const fallback = this.inboxes[0]?.id || null
        if (!this.isCurrentRecovery(token, projectId)) return
        await this.replaceInboxQuery(fallback)
        if (!this.isCurrentRecovery(token, projectId)) return
        if (fallback) {
          this.selectedInboxId = fallback
          if (!this.isCurrentRecovery(token, projectId)) return
          this.syncGeneralForm()
          const loaded = await this.loadInboxContext({ recovering: true })
          if (loaded === false && this.isCurrentRecovery(token, projectId)) {
            this.clearInboxScopedState()
            if (!this.isCurrentRecovery(token, projectId)) return
            await this.replaceInboxQuery(null)
          }
        }
      } catch {
        if (this.isCurrentRecovery(token, projectId)) this.inboxes = []
      } finally {
        if (this.recoveryOwnerToken === token && this.isCurrentRequest(token, projectId, null)) {
          this.isRecoveringInbox = false
          this.recoveryOwnerToken = null
          this.isLoading = false
        }
      }
    },

    isCurrentRecovery(token, projectId) {
      return this.recoveryOwnerToken === token && this.isCurrentRequest(token, projectId, null)
    },

    isCurrentRequest(token, projectId = this.activeProjectId, inboxId = this.selectedInboxId) {
      return (
        token === this.requestToken &&
        projectId === this.activeProjectId &&
        (!inboxId || inboxId === this.selectedInboxId)
      )
    },

    syncGeneralForm() {
      this.generalName = this.selectedInbox?.name || ''
      this.generalSignature = this.selectedInbox?.signature || ''
      this.generalEmailAddress = this.selectedInbox?.emailAddress || ''
      this.generalFromName = this.selectedInbox?.fromName || ''
      this.fromPickerValid = true
    },

    async saveProjectPolicy(value) {
      if (!this.canManageProjectSupport) return
      const token = this.requestToken
      const projectId = this.activeProjectId
      this.isSavingProjectPolicy = true
      try {
        const response = await $fetch(`/api/support/projects/${projectId}/settings`, {
          method: 'PUT',
          body: { autoLinkFeedback: value === true },
        })
        if (!this.isCurrentRequest(token, projectId)) return
        this.projectSettings = response?.data?.settings || this.projectSettings
        this.autoLinkFeedback = this.projectSettings?.autoLinkFeedback === true
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ projectId, sourceToken: token, sourceInboxId: this.selectedInboxId })
          return
        }
        this.autoLinkFeedback = this.projectSettings?.autoLinkFeedback === true
        toast.error(this.extractErrorMessage(err, 'Failed to save project support policy'))
      } finally {
        if (this.isCurrentRequest(token, projectId)) this.isSavingProjectPolicy = false
      }
    },

    formatSlaMetric(metric) {
      return (
        { first_response: 'First response', next_response: 'Next response', resolution: 'Resolution' }[metric] || metric
      )
    },

    ensureSlaWeekdays() {
      for (const day of this.slaWeekdays) {
        const closed = day === 'saturday' || day === 'sunday'
        const fallback = closed ? { open: '00:00', close: '00:00' } : { open: '09:00', close: '17:00' }
        if (!this.slaDraft.weeklySchedule[day]) this.slaDraft.weeklySchedule[day] = [fallback]
        if (!this.slaDraft.weeklySchedule[day][0]) this.slaDraft.weeklySchedule[day][0] = fallback
      }
    },

    syncSlaDraft(settings) {
      const hours = settings?.businessHours?.find((item) => item.isDefault) || settings?.businessHours?.[0]
      if (hours) {
        this.slaDraft = {
          id: hours.id,
          name: hours.name,
          timezone: hours.timezone,
          weeklySchedule: JSON.parse(JSON.stringify(hours.weeklySchedule || {})),
          holidays: [...(hours.holidays || [])],
          isDefault: true,
        }
      }
      this.ensureSlaWeekdays()
      this.slaHolidayText = (this.slaDraft.holidays || []).join(', ')
      const policy = settings?.policies?.find((item) => item.isDefault) || settings?.policies?.[0]
      if (policy) {
        const existingTargets = new Map((policy.targets || []).map((target) => [target.metric, target]))
        this.slaPolicyDraft = {
          id: policy.id,
          name: policy.name,
          conditions: policy.conditions || {},
          escalation: {
            notifyAssignee: true,
            notifySupervisor: false,
            raisePriority: null,
            ...(policy.escalation || {}),
          },
          isDefault: true,
          sortOrder: policy.sortOrder || 0,
          targets: ['first_response', 'next_response', 'resolution'].map((metric) => ({
            id: existingTargets.get(metric)?.id,
            metric,
            priority: null,
            targetMinutes: existingTargets.get(metric)?.targetMinutes || (metric === 'resolution' ? 1440 : 240),
          })),
        }
      }
    },

    async loadSlaSettings() {
      if (!this.activeProjectId || !this.canManageProjectSupport) return
      this.isLoadingSla = true
      this.slaError = null
      try {
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/sla`)
        this.slaSettings = response?.data || null
        this.syncSlaDraft(this.slaSettings)
      } catch {
        this.slaError = 'Failed to load SLA settings.'
      } finally {
        this.isLoadingSla = false
      }
    },

    async saveSlaSettings() {
      if (!this.activeProjectId || !this.canManageProjectSupport) return
      this.isSavingSla = true
      try {
        const holidays = this.slaHolidayText
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/sla`, {
          method: 'PUT',
          body: {
            businessHours: {
              name: this.slaDraft.name,
              timezone: this.slaDraft.timezone,
              weeklySchedule: this.slaDraft.weeklySchedule,
              isDefault: true,
              ...(this.slaDraft.id ? { id: this.slaDraft.id } : {}),
              holidays,
            },
            policies: [
              {
                name: this.slaPolicyDraft.name,
                conditions: this.slaPolicyDraft.conditions,
                escalation: this.slaPolicyDraft.escalation,
                isDefault: true,
                sortOrder: this.slaPolicyDraft.sortOrder,
                ...(this.slaPolicyDraft.id ? { id: this.slaPolicyDraft.id } : {}),
                businessHoursId: this.slaDraft.id || null,
                targets: this.slaPolicyDraft.targets,
              },
            ],
          },
        })
        this.slaSettings = response?.data || this.slaSettings
        this.syncSlaDraft(this.slaSettings)
        toast.success('SLA settings saved')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to save SLA settings'))
      } finally {
        this.isSavingSla = false
      }
    },

    resetCsatDraft() {
      this.csatDraft = {
        id: null,
        inboxId: null,
        name: 'Default CSAT',
        scale: 'csat_5',
        question: 'How was your support experience?',
        followUpQuestion: 'What could we improve?',
        sendTrigger: 'on_resolve',
        delayMinutes: 0,
        cooldownDays: 30,
        isEnabled: false,
      }
    },

    async loadCsatSurveys() {
      if (!this.activeProjectId || !this.canManageProjectSupport) return
      this.isLoadingCsatSurveys = true
      this.csatSurveysError = null
      try {
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/csat-surveys`)
        this.csatSurveys = response?.data?.surveys || []
      } catch (error) {
        this.csatSurveys = []
        this.csatSurveysError = this.extractErrorMessage(error, 'Failed to load CSAT surveys')
      } finally {
        this.isLoadingCsatSurveys = false
      }
    },

    editCsatSurvey(survey) {
      this.csatDraft = {
        id: survey.id,
        inboxId: survey.inboxId || null,
        name: survey.name,
        scale: survey.scale,
        question: survey.question,
        followUpQuestion: survey.followUpQuestion || '',
        sendTrigger: survey.sendTrigger,
        delayMinutes: survey.delayMinutes || 0,
        cooldownDays: Math.round((survey.contactCooldownMinutes || 0) / 1440),
        isEnabled: survey.isEnabled,
      }
    },

    async saveCsatSurvey() {
      if (!this.activeProjectId || !this.canManageProjectSupport) return
      if (!this.csatDraft.name.trim() || !this.csatDraft.question.trim()) {
        toast.error('Add a survey name and question')
        return
      }
      this.isSavingCsatSurvey = true
      try {
        const body = {
          inboxId: this.csatDraft.inboxId || null,
          name: this.csatDraft.name.trim(),
          scale: this.csatDraft.scale,
          question: this.csatDraft.question.trim(),
          followUpQuestion: this.csatDraft.followUpQuestion.trim() || null,
          sendTrigger: this.csatDraft.sendTrigger,
          delayMinutes: Math.max(0, Number(this.csatDraft.delayMinutes) || 0),
          contactCooldownMinutes: Math.max(0, Number(this.csatDraft.cooldownDays) || 0) * 1440,
          isEnabled: this.csatDraft.isEnabled === true,
        }
        const endpoint = this.csatDraft.id
          ? `/api/support/projects/${this.activeProjectId}/csat-surveys/${this.csatDraft.id}`
          : `/api/support/projects/${this.activeProjectId}/csat-surveys`
        await $fetch(endpoint, { method: this.csatDraft.id ? 'PUT' : 'POST', body })
        await this.loadCsatSurveys()
        this.resetCsatDraft()
        toast.success('CSAT survey saved')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to save CSAT survey'))
      } finally {
        this.isSavingCsatSurvey = false
      }
    },

    async toggleCsatSurvey(survey, value) {
      try {
        await $fetch(`/api/support/projects/${this.activeProjectId}/csat-surveys/${survey.id}`, {
          method: 'PUT',
          body: { isEnabled: value === true },
        })
        survey.isEnabled = value === true
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to update CSAT survey'))
      }
    },

    async deleteCsatSurvey(survey) {
      if (!confirm(`Delete CSAT survey “${survey.name}”?`)) return
      try {
        await $fetch(`/api/support/projects/${this.activeProjectId}/csat-surveys/${survey.id}`, { method: 'DELETE' })
        this.csatSurveys = this.csatSurveys.filter((item) => item.id !== survey.id)
        if (this.csatDraft.id === survey.id) this.resetCsatDraft()
        toast.success('CSAT survey deleted')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to delete CSAT survey'))
      }
    },

    resetAutomationDraft() {
      this.automationDraft = {
        id: null,
        name: '',
        inboxId: null,
        trigger: 'conversation_created',
        group: 'all',
        conditions: [{ key: `condition-${Date.now()}`, field: 'priority', operator: 'equals', value: 'urgent' }],
        actions: [{ key: `action-${Date.now()}`, type: 'set_priority', value: 'urgent' }],
        isEnabled: true,
        sortOrder: this.automationRules.length,
      }
      this.automationRuns = []
    },

    async loadAutomationRules() {
      if (!this.activeProjectId || !this.canManageProjectSupport) return
      this.isLoadingAutomationRules = true
      this.automationRulesError = null
      try {
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/automation-rules`)
        this.automationRules = response?.data?.rules || []
      } catch (error) {
        this.automationRules = []
        this.automationRulesError = this.extractErrorMessage(error, 'Failed to load automation rules')
      } finally {
        this.isLoadingAutomationRules = false
      }
    },

    editAutomationRule(rule) {
      const group = Array.isArray(rule.conditions?.any) ? 'any' : 'all'
      const sourceConditions = rule.conditions?.[group] || []
      this.automationDraft = {
        id: rule.id,
        name: rule.name,
        inboxId: rule.inboxId || null,
        trigger: rule.trigger,
        group,
        conditions: sourceConditions.map((condition, index) => ({
          key: `${rule.id}-condition-${index}`,
          field: condition.field || 'priority',
          operator: condition.operator || 'equals',
          value: condition.value ?? '',
        })),
        actions: (rule.actions || []).map((action, index) => ({
          key: `${rule.id}-action-${index}`,
          type: action.type,
          value: action.value ?? action.priority ?? action.status ?? action.tagId ?? action.body ?? action.url ?? '',
        })),
        isEnabled: rule.isEnabled,
        sortOrder: rule.sortOrder || 0,
      }
      if (this.automationDraft.conditions.length === 0) this.addAutomationCondition()
      if (this.automationDraft.actions.length === 0) this.addAutomationAction()
    },

    addAutomationCondition() {
      this.automationDraft.conditions.push({
        key: `condition-${Date.now()}-${this.automationDraft.conditions.length}`,
        field: 'priority',
        operator: 'equals',
        value: 'urgent',
      })
    },

    removeAutomationCondition(index) {
      if (this.automationDraft.conditions.length > 1) this.automationDraft.conditions.splice(index, 1)
    },

    addAutomationAction() {
      this.automationDraft.actions.push({
        key: `action-${Date.now()}-${this.automationDraft.actions.length}`,
        type: 'set_priority',
        value: 'urgent',
      })
    },

    removeAutomationAction(index) {
      if (this.automationDraft.actions.length > 1) this.automationDraft.actions.splice(index, 1)
    },

    automationActionPayload(action) {
      const payload = { type: action.type, value: action.value }
      if (action.type === 'set_priority') payload.priority = action.value
      if (action.type === 'set_status') payload.status = action.value
      if (action.type === 'assign_to_agent') payload.userId = action.value
      if (action.type === 'add_tag' || action.type === 'remove_tag') payload.tagId = action.value
      if (action.type === 'add_private_note') payload.body = action.value
      if (action.type === 'call_webhook') payload.url = action.value
      return payload
    },

    async saveAutomationRule() {
      if (!this.activeProjectId || !this.canManageProjectSupport || !this.automationDraft.name.trim()) {
        toast.error('Add a name for this automation rule')
        return
      }
      this.isSavingAutomationRule = true
      try {
        const body = {
          name: this.automationDraft.name.trim(),
          inboxId: this.automationDraft.inboxId || null,
          trigger: this.automationDraft.trigger,
          conditions: {
            [this.automationDraft.group]: this.automationDraft.conditions.map(({ field, operator, value }) => ({
              field,
              operator,
              value,
            })),
          },
          actions: this.automationDraft.actions.map((action) => this.automationActionPayload(action)),
          isEnabled: this.automationDraft.isEnabled,
          sortOrder: this.automationDraft.sortOrder,
        }
        const endpoint = this.automationDraft.id
          ? `/api/support/projects/${this.activeProjectId}/automation-rules/${this.automationDraft.id}`
          : `/api/support/projects/${this.activeProjectId}/automation-rules`
        await $fetch(endpoint, { method: this.automationDraft.id ? 'PUT' : 'POST', body })
        await this.loadAutomationRules()
        this.resetAutomationDraft()
        toast.success('Automation rule saved')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to save automation rule'))
      } finally {
        this.isSavingAutomationRule = false
      }
    },

    async toggleAutomationRule(rule, value) {
      try {
        await $fetch(`/api/support/projects/${this.activeProjectId}/automation-rules/${rule.id}`, {
          method: 'PUT',
          body: { isEnabled: value === true },
        })
        rule.isEnabled = value === true
        toast.success(value ? 'Automation rule enabled' : 'Automation rule paused')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to update automation rule'))
      }
    },

    async deleteAutomationRule(rule) {
      if (!confirm(`Delete automation rule “${rule.name}”?`)) return
      try {
        await $fetch(`/api/support/projects/${this.activeProjectId}/automation-rules/${rule.id}`, { method: 'DELETE' })
        this.automationRules = this.automationRules.filter((item) => item.id !== rule.id)
        if (this.automationDraft.id === rule.id) this.resetAutomationDraft()
        toast.success('Automation rule deleted')
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to delete automation rule'))
      }
    },

    async loadAutomationRuns(rule) {
      try {
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/automation-rules/${rule.id}/runs`)
        this.automationRuns = response?.data?.runs || []
      } catch (error) {
        toast.error(this.extractErrorMessage(error, 'Failed to load run history'))
      }
    },

    async runAutomationDryRun() {
      if (!this.activeProjectId || !this.automationDryRunConversationId.trim()) {
        this.automationDryRunError = 'Enter a conversation id first.'
        return
      }
      this.isRunningAutomationDryRun = true
      this.automationDryRunError = null
      this.automationDryRunResult = null
      try {
        const response = await $fetch(`/api/support/projects/${this.activeProjectId}/automation-rules/dry-run`, {
          method: 'POST',
          body: { conversationId: this.automationDryRunConversationId.trim(), trigger: 'conversation_updated' },
        })
        this.automationDryRunResult = response?.data || null
      } catch (error) {
        this.automationDryRunError = this.extractErrorMessage(error, 'Dry run failed')
      } finally {
        this.isRunningAutomationDryRun = false
      }
    },

    async loadInboxContext({ recovering = false } = {}) {
      if (!this.selectedInboxId) return false
      const token = this.requestToken
      const projectId = this.activeProjectId
      const inboxId = this.selectedInboxId
      this.isSwitchingInbox = true
      this.members = []
      this.addresses = []
      this.sendingStatus = null
      this.channel = null

      try {
        const [membersResponse, addressesResponse] = await Promise.all([
          $fetch(`/api/support/inboxes/${inboxId}/members`),
          $fetch(`/api/support/inboxes/${inboxId}/addresses`),
        ])
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        this.members = membersResponse?.data?.members || []
        this.addresses = addressesResponse?.data?.addresses || []
      } catch (err) {
        if (this.isForbiddenError(err)) {
          if (!this.isCurrentRequest(token, projectId, inboxId)) return false
          if (!recovering) {
            await this.recoverFromForbiddenInbox({ projectId, sourceToken: token, sourceInboxId: inboxId })
            return false
          }
          if (this.isCurrentRequest(token, projectId, inboxId)) {
            this.clearInboxScopedState()
            await this.replaceInboxQuery(null)
          }
          return false
        }
        if (!recovering) toast.error('Failed to load inbox details')
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.isSwitchingInbox = false
      }

      if (this.isCurrentRequest(token, projectId, inboxId)) {
        const statuses = await Promise.all([
          this.loadSendingStatus({ recovering, token, projectId, inboxId }),
          this.loadChannelStatus({ recovering, token, projectId, inboxId }),
        ])
        if (statuses.some((loaded) => loaded === false) && this.isCurrentRequest(token, projectId, inboxId)) {
          this.clearInboxScopedState()
          await this.replaceInboxQuery(null)
          return false
        }
      }
      return this.isCurrentRequest(token, projectId, inboxId)
    },

    async loadCannedResponses({ token = this.requestToken, projectId = this.activeProjectId } = {}) {
      if (!projectId || token !== this.requestToken) return false
      this.isLoadingCannedResponses = true
      this.cannedResponsesError = null
      try {
        const response = await $fetch('/api/support/canned-responses', { params: { projectId } })
        if (token !== this.requestToken || projectId !== this.activeProjectId) return false
        this.cannedResponses = response?.data?.cannedResponses || []
        return true
      } catch (err) {
        if (token !== this.requestToken || projectId !== this.activeProjectId) return false
        this.cannedResponses = []
        this.cannedResponsesError = this.extractErrorMessage(err, 'Failed to load canned responses')
        return false
      } finally {
        if (token === this.requestToken && projectId === this.activeProjectId) this.isLoadingCannedResponses = false
      }
    },

    async loadSendingStatus({
      recovering = false,
      token = this.requestToken,
      projectId = this.activeProjectId,
      inboxId = this.selectedInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentRequest(token, projectId, inboxId)) return false
      this.isLoadingSendingStatus = true
      this.sendingStatusError = null

      try {
        const response = await $fetch(`/api/support/inboxes/${inboxId}/sending-status`)
        if (this.isCurrentRequest(token, projectId, inboxId)) this.sendingStatus = response?.data || null
      } catch (err) {
        if (this.isForbiddenError(err)) {
          if (!this.isCurrentRequest(token, projectId, inboxId)) return false
          if (!recovering) {
            await this.recoverFromForbiddenInbox({ projectId, sourceToken: token, sourceInboxId: inboxId })
          }
          return false
        }
        if (this.isCurrentRequest(token, projectId, inboxId))
          this.sendingStatusError = this.extractErrorMessage(err, 'Failed to check sending authorization')
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.isLoadingSendingStatus = false
      }
      return this.isCurrentRequest(token, projectId, inboxId)
    },

    async handleInboxSwitch() {
      this.requestToken += 1
      // The old inbox's member actions are now stale and skip their own resets in `finally`.
      this.isAddingMember = false
      this.removingMemberId = null
      this.isRecoveringInbox = false
      this.recoveryOwnerToken = null
      await this.replaceInboxQuery(this.selectedInboxId)
      this.syncGeneralForm()
      await this.loadInboxContext()
    },

    isForbiddenError(err) {
      return err?.statusCode === 403 || err?.status === 403 || err?.response?.status === 403
    },

    extractErrorMessage(err, fallback) {
      return err?.data?.data?.error?.message || fallback
    },

    deriveSlug(value) {
      return (value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
    },

    onNewInboxNameInput() {
      if (!this.slugManuallyEdited) {
        this.newInboxSlug = this.deriveSlug(this.newInboxName)
      }
    },

    onNewInboxSlugInput() {
      this.slugManuallyEdited = true
      this.newInboxSlug = this.deriveSlug(this.newInboxSlug)
    },

    async createInbox() {
      if (!this.newInboxName.trim() || !this.newInboxSlug.trim()) {
        toast.error('Name and slug are required')
        return
      }

      this.isCreatingInbox = true
      const token = this.requestToken
      const projectId = this.activeProjectId

      try {
        const response = await $fetch('/api/support/inboxes', {
          method: 'POST',
          body: {
            projectId,
            name: this.newInboxName.trim(),
            slug: this.newInboxSlug.trim(),
          },
        })
        const created = response?.data?.inbox
        if (!this.isCurrentRequest(token, projectId, null)) return

        toast.success('Inbox created')
        this.newInboxName = ''
        this.newInboxSlug = ''
        this.slugManuallyEdited = false

        const inboxesResponse = await $fetch('/api/support/inboxes', { params: { projectId } })
        if (!this.isCurrentRequest(token, projectId, null)) return
        this.inboxes = inboxesResponse?.data?.inboxes || []
        this.selectedInboxId = created?.id || this.inboxes[0]?.id || ''

        if (this.selectedInboxId) {
          this.syncGeneralForm()
          await this.loadInboxContext()
        }
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, null)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ projectId, sourceToken: token, sourceInboxId: null })
          return
        }
        toast.error(this.extractErrorMessage(err, 'Failed to create inbox'))
      } finally {
        if (this.isCurrentRequest(token, projectId, null)) this.isCreatingInbox = false
      }
    },

    async saveGeneral() {
      if (!this.selectedInbox) return
      const token = this.requestToken
      const projectId = this.activeProjectId
      const inboxId = this.selectedInboxId
      const saveSeq = ++this.generalSaveSeq
      this.savingGeneralInboxIds = { ...this.savingGeneralInboxIds, [inboxId]: saveSeq }
      let saved = false

      try {
        const saveResponse = await $fetch(`/api/support/inboxes/${inboxId}`, {
          method: 'PUT',
          body: {
            name: this.generalName.trim(),
            signature: this.generalSignature,
            emailAddress: this.generalEmailAddress.trim() || null,
            fromName: this.generalFromName.trim() || null,
          },
        })

        saved = true
        // The cached inbox predates this save. Patch it now, so a visit after switching away
        // doesn't show (and later re-save) the old values.
        if (projectId === this.activeProjectId) this.applySavedGeneral(inboxId, saveResponse?.data?.inbox)
        const inboxesResponse = await $fetch('/api/support/inboxes', { params: { projectId } })
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        this.inboxes = inboxesResponse?.data?.inboxes || []
        this.syncGeneralForm()
        toast.success('Inbox settings saved')
        await this.loadSendingStatus({ token, projectId, inboxId })
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ projectId })
          return
        }
        toast.error(this.extractErrorMessage(err, 'Failed to save inbox settings'))
      } finally {
        if (this.savingGeneralInboxIds[inboxId] === saveSeq) {
          this.savingGeneralInboxIds = Object.fromEntries(
            Object.entries(this.savingGeneralInboxIds).filter(([id]) => id !== inboxId)
          )
          // Switched away and back (or recovered onto this inbox) while it saved: its form stayed
          // locked and was filled from the pre-save cache, so show what was saved before unlocking.
          const reselected =
            projectId === this.activeProjectId &&
            inboxId === this.selectedInboxId &&
            !this.isCurrentRequest(token, projectId, inboxId)
          if (saved && reselected) {
            this.syncGeneralForm()
            void this.loadSendingStatus({ projectId, inboxId, token: this.requestToken })
          }
        }
      }
    },

    applySavedGeneral(inboxId, saved) {
      if (!saved) return
      const { name, signature, emailAddress, fromName } = saved
      this.inboxes = this.inboxes.map((inbox) =>
        inbox.id === inboxId ? { ...inbox, name, signature, emailAddress, fromName } : inbox
      )
    },

    editCannedResponse(response) {
      this.editingCannedResponseId = response.id
      this.cannedResponseShortcode = response.shortcode || ''
      this.cannedResponseTitle = response.title || ''
      this.cannedResponseBody = response.body || ''
    },

    resetCannedResponseForm() {
      this.cannedResponseShortcode = ''
      this.cannedResponseTitle = ''
      this.cannedResponseBody = ''
      this.editingCannedResponseId = null
      this.isSavingCannedResponse = false
      this.deletingCannedResponseId = null
    },

    async saveCannedResponse() {
      if (!this.activeProjectId) return
      if (!this.cannedResponseShortcode.trim() || !this.cannedResponseTitle.trim() || !this.cannedResponseBody.trim()) {
        toast.error('Shortcode, title, and body are required')
        return
      }

      this.isSavingCannedResponse = true
      const token = this.requestToken
      const projectId = this.activeProjectId
      const editingId = this.editingCannedResponseId
      const payload = {
        shortcode: this.cannedResponseShortcode.trim(),
        title: this.cannedResponseTitle.trim(),
        body: this.cannedResponseBody.trim(),
      }

      try {
        if (editingId) {
          await $fetch(`/api/support/canned-responses/${editingId}`, { method: 'PUT', body: payload })
        } else {
          await $fetch('/api/support/canned-responses', { method: 'POST', body: { projectId, ...payload } })
        }

        if (token !== this.requestToken || projectId !== this.activeProjectId) return
        toast.success(editingId ? 'Canned response saved' : 'Canned response added')
        this.resetCannedResponseForm()
        await this.loadCannedResponses({ token, projectId })
      } catch (err) {
        if (token !== this.requestToken || projectId !== this.activeProjectId) return
        toast.error(this.extractErrorMessage(err, 'Failed to save canned response'))
      } finally {
        if (token === this.requestToken && projectId === this.activeProjectId) this.isSavingCannedResponse = false
      }
    },

    async deleteCannedResponse(response) {
      if (!response?.id || !this.activeProjectId) return
      this.deletingCannedResponseId = response.id
      const token = this.requestToken
      const projectId = this.activeProjectId
      try {
        await $fetch(`/api/support/canned-responses/${response.id}`, { method: 'DELETE' })
        if (token !== this.requestToken || projectId !== this.activeProjectId) return
        toast.success('Canned response deleted')
        if (this.editingCannedResponseId === response.id) this.resetCannedResponseForm()
        await this.loadCannedResponses({ token, projectId })
      } catch (err) {
        if (token !== this.requestToken || projectId !== this.activeProjectId) return
        toast.error(this.extractErrorMessage(err, 'Failed to delete canned response'))
      } finally {
        if (token === this.requestToken && projectId === this.activeProjectId) this.deletingCannedResponseId = null
      }
    },

    async reloadMembers({
      token = this.requestToken,
      projectId = this.activeProjectId,
      inboxId = this.selectedInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentRequest(token, projectId, inboxId)) return false
      try {
        const membersResponse = await $fetch(`/api/support/inboxes/${inboxId}/members`)
        if (!this.isCurrentRequest(token, projectId, inboxId)) return false
        this.members = membersResponse?.data?.members || []
        return true
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return false
        if (this.isForbiddenError(err)) return this.recoverFromForbiddenInbox({ projectId })
        throw err
      }
    },

    async addMember() {
      if (!this.newMemberUserId) {
        toast.error('Select a project member to add')
        return
      }

      this.isAddingMember = true
      const token = this.requestToken
      const projectId = this.activeProjectId
      const inboxId = this.selectedInboxId

      try {
        await $fetch(`/api/support/inboxes/${inboxId}/members`, {
          method: 'POST',
          body: { userId: this.newMemberUserId, role: this.newMemberRole },
        })

        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        toast.success('Agent added')
        this.newMemberUserId = ''
        this.newMemberRole = 'agent'
        await this.reloadMembers({ token, projectId, inboxId })
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ projectId })
          return
        }
        toast.error(this.extractErrorMessage(err, 'Failed to add agent'))
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.isAddingMember = false
      }
    },

    openRemoveMemberDialog(member) {
      this.memberPendingRemoval = member
      this.isRemoveMemberDialogOpen = true
    },

    async confirmRemoveMember() {
      if (!this.memberPendingRemoval) return
      const memberId = this.memberPendingRemoval.id
      this.removingMemberId = memberId
      const token = this.requestToken
      const projectId = this.activeProjectId
      const inboxId = this.selectedInboxId

      try {
        await $fetch(`/api/support/inboxes/${inboxId}/members/${memberId}`, { method: 'DELETE' })
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        toast.success('Agent removed')
        this.isRemoveMemberDialogOpen = false
        this.memberPendingRemoval = null
        await this.reloadMembers({ token, projectId, inboxId })
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ projectId })
          return
        }
        toast.error(this.extractErrorMessage(err, 'Failed to remove agent'))
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.removingMemberId = null
      }
    },

    async loadChannelStatus({
      recovering = false,
      token = this.requestToken,
      projectId = this.activeProjectId,
      inboxId = this.selectedInboxId,
    } = {}) {
      if (!inboxId) {
        this.channel = null
        this.isLoadingChannel = false
        return false
      }
      if (!this.isCurrentRequest(token, projectId, inboxId)) return false
      this.isLoadingChannel = true
      this.channelError = null
      try {
        const response = await $fetch('/api/support/channel-status', { params: { inboxId } })
        if (this.isCurrentRequest(token, projectId, inboxId)) this.channel = response?.data || null
      } catch (err) {
        if (this.isForbiddenError(err)) {
          if (!this.isCurrentRequest(token, projectId, inboxId)) return false
          if (!recovering) {
            await this.recoverFromForbiddenInbox({ projectId, sourceToken: token, sourceInboxId: inboxId })
          }
          return false
        }
        if (this.isCurrentRequest(token, projectId, inboxId))
          this.channelError = err?.data?.error?.message || 'Failed to load channel status'
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.isLoadingChannel = false
      }
      return this.isCurrentRequest(token, projectId, inboxId)
    },

    /** The From address picker needs the project's domains; they are managed in Project settings -> Email. */
    async loadSendingDomains(token, projectId) {
      let info = null
      try {
        const response = await $fetch(`/api/support/projects/${encodeURIComponent(projectId)}/sending-domains`)
        info = response?.data || null
      } catch {
        // The picker falls back to platform addresses only.
      }
      if (token !== this.requestToken) return
      this.onSendingDomainsLoaded(info, projectId)
    },

    onSendingDomainsLoaded(info, loadedProjectId) {
      // Ignore a response that belongs to a project we have already switched away from.
      if (loadedProjectId && loadedProjectId !== this.activeProjectId) return
      const signature = (value) => (value?.domains || []).map((row) => `${row.id}:${row.status}`).join('|')
      const changed = this.sendingDomainsLoaded && signature(info) !== signature(this.sendingDomainsInfo)
      this.sendingDomainsInfo = info
      this.sendingDomainsLoaded = true
      // A domain changing state changes the verdict for the current From address.
      if (changed && this.selectedInboxId && !this.isLoadingSendingStatus) this.loadSendingStatus()
    },

    async createPlatformAddress() {
      const inboxId = this.selectedInboxId
      if (!inboxId || this.isCreatingPlatformAddress) return
      this.isCreatingPlatformAddress = true
      try {
        await $fetch(`/api/support/inboxes/${inboxId}/addresses/platform`, { method: 'POST' })
        await Promise.all([this.loadChannelStatus(), this.reloadAddresses()])
        toast.success('Forwarding address created')
      } catch (err) {
        toast.error(this.extractErrorMessage(err, 'Failed to create forwarding address'))
      } finally {
        this.isCreatingPlatformAddress = false
      }
    },

    onRegenerateDialogToggle(open) {
      if (!open && this.isRegeneratingPlatformAddress) return
      this.isRegenerateDialogOpen = open
    },

    async regeneratePlatformAddress() {
      const inboxId = this.selectedInboxId
      const token = this.requestToken
      const projectId = this.activeProjectId
      if (!inboxId || this.isRegeneratingPlatformAddress) return
      this.isRegeneratingPlatformAddress = true
      try {
        await $fetch(`/api/support/inboxes/${inboxId}/addresses/platform`, {
          method: 'POST',
          body: { regenerate: true },
        })
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        this.isRegenerateDialogOpen = false
        await Promise.all([
          this.loadChannelStatus({ token, projectId, inboxId }),
          this.reloadAddresses({ token, projectId, inboxId }),
          this.loadSendingStatus({ token, projectId, inboxId }),
        ])
        toast.success('Forwarding address regenerated. The previous address no longer receives mail.')
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return
        toast.error(this.extractErrorMessage(err, 'Failed to regenerate forwarding address'))
      } finally {
        if (this.isCurrentRequest(token, projectId, inboxId)) this.isRegeneratingPlatformAddress = false
      }
    },

    async copy(value) {
      if (!import.meta.client || !value) return
      try {
        await navigator.clipboard.writeText(value)
        toast.success('Copied')
      } catch {
        toast.error('Could not copy to clipboard')
      }
    },

    async reloadAddresses({
      token = this.requestToken,
      projectId = this.activeProjectId,
      inboxId = this.selectedInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentRequest(token, projectId, inboxId)) return false
      try {
        const addressesResponse = await $fetch(`/api/support/inboxes/${inboxId}/addresses`)
        if (!this.isCurrentRequest(token, projectId, inboxId)) return false
        this.addresses = addressesResponse?.data?.addresses || []
        return true
      } catch (err) {
        if (!this.isCurrentRequest(token, projectId, inboxId)) return false
        if (this.isForbiddenError(err)) return this.recoverFromForbiddenInbox({ projectId })
        throw err
      }
    },

    initials(value) {
      if (!value) return '?'
      const parts = value.trim().split(/\s+/)
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
    },
  },
}
</script>
