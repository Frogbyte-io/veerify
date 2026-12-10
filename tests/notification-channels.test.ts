import { describe, expect, it } from 'vitest'

import {
  anyEmailChosen,
  channelPreferenceDefaults,
  channelPreferenceKey,
  channelsOf,
  prefersChannelFor,
} from '~/lib/notification-channels'
import { notificationDigestTemplate } from '~/lib/email-templates'
import { prefersNotificationChannel } from '~/server/utils/notifications'

describe('notification channels', () => {
  it('names stored keys after the row and channel', () => {
    expect(channelPreferenceKey('taskAssigned', 'email')).toBe('taskAssignedEmail')
    expect(channelPreferenceDefaults()).toMatchObject({
      taskAssignedEmail: true,
      taskAssignedPush: true,
      taskDueRemindersEmail: true,
      newFeedbackPush: true,
    })
    expect(channelPreferenceDefaults()).not.toHaveProperty('newFeedbackEmail')
  })

  it('offers email only where it is sent', () => {
    expect(channelsOf('taskAssigned')).toEqual(['push', 'email'])
    expect(channelsOf('newComments')).toEqual(['push'])
    expect(prefersChannelFor({}, 'newComments', 'email')).toBe(false)
  })

  it('uses defaults until a choice is stored', () => {
    expect(prefersChannelFor(null, 'taskAssigned', 'email')).toBe(true)
    expect(prefersChannelFor({ taskAssignedEmail: false }, 'taskAssigned', 'email')).toBe(false)
  })

  it('shows the address field only while some row sends email', () => {
    expect(anyEmailChosen({})).toBe(true)
    expect(anyEmailChosen({ taskAssignedEmail: false, taskDueRemindersEmail: false })).toBe(false)
    // A row that is off does not count.
    expect(anyEmailChosen({ taskAssignedEmail: false, taskDueReminders: false })).toBe(false)
  })

  it('combines the row switch, the master switch and the channel choice', () => {
    const prefs = (notificationPreferences: Record<string, unknown>) => ({ notificationPreferences })
    expect(prefersNotificationChannel(null, 'task_assigned', 'email')).toBe(true)
    expect(prefersNotificationChannel(prefs({ taskAssigned: false }), 'task_assigned', 'email')).toBe(false)
    expect(prefersNotificationChannel(prefs({ emailNotifications: false }), 'task_assigned', 'email')).toBe(false)
    expect(prefersNotificationChannel(prefs({ taskAssignedPush: false }), 'task_assigned', 'push')).toBe(false)
    expect(prefersNotificationChannel(prefs({ taskAssignedPush: false }), 'task_assigned', 'email')).toBe(true)
    // Types without a row: pushed while push is on, never emailed.
    expect(prefersNotificationChannel(null, 'sla_breach', 'push')).toBe(true)
    expect(prefersNotificationChannel(prefs({ pushNotifications: false }), 'sla_breach', 'push')).toBe(false)
    expect(prefersNotificationChannel(null, 'sla_breach', 'email')).toBe(false)
  })
})

describe('notification digest email', () => {
  const item = (kind: 'due' | 'assigned', key: string, title: string) => ({
    kind,
    key,
    title,
    projectName: 'Web',
    actorName: kind === 'assigned' ? 'Ada' : null,
    url: `https://app.test/tasks/${key}`,
  })

  it('names a single item in the subject', () => {
    const due = notificationDigestTemplate({ name: 'Bo', items: [item('due', 'WEB-1', 'Ship')], settingsUrl: 'x' })
    expect(due.subject).toBe('WEB-1 is due today: Ship')
    const assigned = notificationDigestTemplate({
      name: 'Bo',
      items: [item('assigned', 'WEB-2', 'Docs')],
      settingsUrl: 'x',
    })
    expect(assigned.subject).toBe('Ada assigned you WEB-2: Docs')
  })

  it('groups several items and escapes titles', () => {
    const mail = notificationDigestTemplate({
      name: 'Bo',
      items: [item('assigned', 'WEB-2', '<b>Docs</b>'), item('due', 'WEB-1', 'Ship'), item('due', 'WEB-3', 'Test')],
      settingsUrl: 'https://app.test/settings?tab=notifications',
    })
    expect(mail.subject).toBe('3 task updates: 2 due today, 1 assigned to you')
    expect(mail.html).toContain('&lt;b&gt;Docs&lt;/b&gt;')
    expect(mail.html.indexOf('Due today')).toBeLessThan(mail.html.indexOf('Assigned to you'))
    expect(mail.text).toContain('- WEB-2 <b>Docs</b> (Web · assigned by Ada)')
  })
})
