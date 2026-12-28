import { sendMarketingReports } from '~/server/services/marketing/reports/send'
import { defineScheduledTask } from '../registry'

export const MARKETING_REPORTS_TASK_NAME = 'marketing:reports'

export const marketingReportsTask = defineScheduledTask(MARKETING_REPORTS_TASK_NAME, '10 * * * *', () =>
  sendMarketingReports()
)
