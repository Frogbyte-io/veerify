import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('~/lib/auth-client', () => ({ authClient: {} }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

let finishUpload: (image: string) => void = () => {}
let finishRemove: (image: null) => void = () => {}
vi.mock('~/lib/user-avatar', () => ({
  announceUserImage: vi.fn(),
  avatarFileProblem: () => null,
  uploadUserAvatar: () => new Promise((resolve) => (finishUpload = resolve)),
  deleteUserAvatar: () => new Promise((resolve) => (finishRemove = resolve)),
}))

const { default: SettingsProfile } = await import('~/components/settings/SettingsProfile.vue')

type Instance = Record<string, unknown>
const component = SettingsProfile as unknown as {
  data: () => Instance
  computed: Record<string, (this: Instance) => unknown>
  methods: Record<string, (this: Instance, ...args: unknown[]) => Promise<void> | void>
}

/** A plain instance whose computed values are recalculated on read, like Vue's. */
function makeInstance(): Instance {
  const instance: Instance = { ...component.data() }
  for (const [name, fn] of Object.entries(component.computed)) {
    Object.defineProperty(instance, name, { get: () => fn.call(instance) })
  }
  for (const [name, fn] of Object.entries(component.methods)) instance[name] = fn.bind(instance)
  return instance
}

describe('Settings → Profile avatar buttons (#297)', () => {
  it('are enabled when nothing is running', () => {
    const instance = makeInstance()
    expect(instance.avatarControlsDisabled).toBe(false)
  })

  it('are disabled while uploading and enabled again afterwards', async () => {
    const instance = makeInstance()
    const done = component.methods.onAvatarFile.call(instance, {
      target: { files: [{ type: 'image/png', size: 10 }], value: 'x' },
    })
    expect(instance.avatarBusy).toBe('upload')
    expect(instance.avatarControlsDisabled).toBe(true)
    finishUpload('/api/avatar.png')
    await done
    expect(instance.avatarControlsDisabled).toBe(false)
  })

  it('are disabled while removing and enabled again afterwards', async () => {
    const instance = makeInstance()
    const done = component.methods.removeAvatar.call(instance)
    expect(instance.avatarControlsDisabled).toBe(true)
    finishRemove(null)
    await done
    expect(instance.avatarControlsDisabled).toBe(false)
  })

  it('all three buttons bind the boolean, not the busy string', () => {
    const source = readFileSync(new URL('../components/settings/SettingsProfile.vue', import.meta.url), 'utf8')
    expect(source).not.toContain(':disabled="avatarBusy"')
    expect(source.match(/:disabled="avatarControlsDisabled"/g)).toHaveLength(3)
  })
})
