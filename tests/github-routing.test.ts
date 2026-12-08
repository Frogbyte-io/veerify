import { describe, expect, it } from 'vitest'

import { routeIssue, type RoutableConnection } from '../server/services/github/routing'

function connection(id: string, labelFilter: string | null, isDefault = false): RoutableConnection {
  return { id, projectId: `project-${id}`, labelFilter, isDefault }
}

describe('routeIssue', () => {
  const web = connection('web', 'area: web')
  const api = connection('api', 'API')
  const fallback = connection('main', null, true)

  it('sends an issue to the connection whose label filter matches, ignoring case and spaces', () => {
    expect(routeIssue([fallback, web, api], ['bug', '  api '])).toEqual({
      connection: api,
      reason: 'label',
      alsoMatched: [],
    })
    expect(routeIssue([fallback, web, api], ['AREA: WEB']).connection).toBe(web)
  })

  it('lets the first matching connection win and reports the others', () => {
    const alsoApi = connection('api2', 'api')
    expect(routeIssue([api, fallback, alsoApi], ['api'])).toEqual({
      connection: api,
      reason: 'label',
      alsoMatched: [alsoApi],
    })
  })

  it('gives an issue without a matching label to the default', () => {
    expect(routeIssue([web, fallback, api], ['bug'])).toEqual({
      connection: fallback,
      reason: 'default',
      alsoMatched: [],
    })
    expect(routeIssue([web, fallback], []).connection).toBe(fallback)
  })

  it('a default connection with a label filter still takes unmatched issues', () => {
    const labelledDefault = connection('main', 'core', true)
    expect(routeIssue([web, labelledDefault], ['other']).connection).toBe(labelledDefault)
    expect(routeIssue([web, labelledDefault], ['core']).reason).toBe('label')
  })

  it('routes nowhere without a match and without a default (unrouted issues go nowhere)', () => {
    expect(routeIssue([web, api], ['bug'])).toEqual({ connection: null, reason: null, alsoMatched: [] })
    expect(routeIssue([], ['api'])).toEqual({ connection: null, reason: null, alsoMatched: [] })
  })

  it('ignores empty labels and empty filters', () => {
    const blank = connection('blank', '   ')
    expect(routeIssue([blank, web], ['', '  ']).connection).toBeNull()
  })
})
