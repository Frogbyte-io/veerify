import { afterEach, describe, expect, it } from 'vitest'
import { canaryTargets, MonitorTargetError, resolveTarget, withTimeout } from '~/server/services/status/net'

describe('monitor targets', () => {
  afterEach(() => {
    delete process.env.STATUS_MONITOR_ALLOW_PRIVATE
  })

  it('refuses private and local addresses by default, as a configuration error', async () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '192.168.1.10', '[::1]', '169.254.169.254']) {
      const error = await resolveTarget(host).catch((e) => e)
      expect(error, host).toBeInstanceOf(MonitorTargetError)
      expect((error as MonitorTargetError).network, host).toBe(false)
    }
  })

  it('allows them when the server opts in', async () => {
    process.env.STATUS_MONITOR_ALLOW_PRIVATE = 'true'
    await expect(resolveTarget('127.0.0.1')).resolves.toEqual({
      hostname: '127.0.0.1',
      address: '127.0.0.1',
      family: 4,
    })
  })

  it('passes public literal addresses through without a lookup', async () => {
    await expect(resolveTarget('1.1.1.1')).resolves.toMatchObject({ address: '1.1.1.1', family: 4 })
  })
})

describe('withTimeout', () => {
  it('passes a result through and rejects a promise that never settles', async () => {
    await expect(withTimeout(Promise.resolve(7), 50)).resolves.toBe(7)
    const never = new Promise<never>(() => {})
    const error = await withTimeout(never, 10, () => new MonitorTargetError('slow', true)).catch((e) => e)
    expect(error).toBeInstanceOf(MonitorTargetError)
    expect((error as MonitorTargetError).network).toBe(true)
  })
})

describe('network canaries', () => {
  it('defaults to two public resolvers, can be replaced or switched off', () => {
    // An empty value means the defaults (passing it avoids reading the environment).
    expect(canaryTargets('')).toEqual([
      { host: '1.1.1.1', port: 443 },
      { host: '8.8.8.8', port: 443 },
    ])
    expect(canaryTargets(' proxy.internal:3128 , [2606:4700::1111]:443, bad ')).toEqual([
      { host: 'proxy.internal', port: 3128 },
      { host: '2606:4700::1111', port: 443 },
    ])
    expect(canaryTargets('off')).toEqual([])
  })
})
