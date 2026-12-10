import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project, projectMember } from '../../server/database/schema/feedback'
import { task, taskImage } from '../../server/database/schema/tasks'
import {
  readableTaskImage,
  runTaskImageCleanup,
  storeTaskImage,
  withTypeExtension,
} from '../../server/services/tasks/images'
import { personalSpace, projectSpace } from '../../server/services/tasks/space'
import { createPersonalTask, createTask, getTask, softDeleteTask, updateTask } from '../../server/services/tasks/tasks'
import { getStorageProvider } from '../../server/utils/storage'
import { TASK_DESCRIPTION_MAX } from '../../lib/tasks'
import { taskFixture } from './task-fixtures'

// Local storage in a temp folder, as the server uses it with STORAGE_DRIVER=local.
vi.stubGlobal('useRuntimeConfig', () => ({ storageDriver: 'local', storageLocalDir: '.data/test-task-images' }))
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const f = taskFixture('task_images')

async function png() {
  return sharp({ create: { width: 4, height: 3, channels: 3, background: '#336699' } })
    .png()
    .toBuffer()
}

async function statusOf(promise: Promise<unknown>) {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

describe('task description images (real Postgres, local storage)', () => {
  beforeAll(f.setup)
  afterAll(async () => {
    await f.teardown()
    await rm('.data/test-task-images', { recursive: true, force: true })
  })

  it('stores a checked image and serves it to people who can open the task, nobody else', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'With a picture' })
    const image = await storeTaskImage({
      taskId: t.id,
      userId: f.ownerId,
      buffer: await png(),
      fileName: 'paste',
      declaredType: 'image/png',
    })
    expect(image).toMatchObject({ fileName: 'paste.png', contentType: 'image/png', width: 4, height: 3 })
    expect(image.markdown).toBe(`![paste.png](/api/tasks/images/${image.id})`)
    const [row] = await db.select().from(taskImage).where(eq(taskImage.id, image.id))
    expect(row!.storageKey).toBe(`task-images/${t.id}/${image.id}.png`)
    const bytes = await getStorageProvider().getObject(row!.storageKey)
    expect((await sharp(bytes).metadata()).format).toBe('png')

    expect((await readableTaskImage(image.id, f.memberId))?.id).toBe(image.id)
    expect(await readableTaskImage(image.id, f.outsiderId)).toBeNull()
    expect(await readableTaskImage('missing-image-id', f.ownerId)).toBeNull()
  })

  it('follows the task: a restricted project hides it; a deleted task or Tasks off hides it', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Moving picture' })
    const image = await storeTaskImage({
      taskId: t.id,
      userId: f.ownerId,
      buffer: await png(),
      fileName: 'a.png',
      declaredType: 'image/png',
    })
    const restricted = `task_images_restricted_${randomUUID()}`
    await db.insert(project).values({
      id: restricted,
      organizationId: f.orgId,
      name: 'Secret',
      slug: `task-images-r-${randomUUID()}`,
      settings: { tasksEnabled: true },
      accessMode: 'restricted',
    })
    await db.update(task).set({ projectId: restricted }).where(eq(task.id, t.id))
    expect(await readableTaskImage(image.id, f.memberId)).toBeNull()
    expect((await readableTaskImage(image.id, f.ownerId))?.id).toBe(image.id)
    await db
      .insert(projectMember)
      .values({ id: randomUUID(), projectId: restricted, userId: f.memberId, role: 'member' })
    expect((await readableTaskImage(image.id, f.memberId))?.id).toBe(image.id)
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, restricted))
    expect(await readableTaskImage(image.id, f.ownerId)).toBeNull()
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true } })
      .where(eq(project.id, restricted))
    await softDeleteTask(projectSpace(restricted), t.id, f.ownerId)
    expect(await readableTaskImage(image.id, f.ownerId)).toBeNull()
  })

  it('a personal task image is its owner alone', async () => {
    const t = await createPersonalTask(f.memberId, { title: 'Mine' })
    const image = await storeTaskImage({
      taskId: t.id,
      userId: f.memberId,
      buffer: await png(),
      fileName: 'mine.png',
      declaredType: 'image/png',
    })
    expect((await readableTaskImage(image.id, f.memberId))?.id).toBe(image.id)
    expect(await readableTaskImage(image.id, f.ownerId)).toBeNull()
    expect(personalSpace(f.memberId)).toBeTruthy()
  })

  it('refuses bytes that do not match the type, and anything that is not an image', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Bad uploads' })
    const base = { taskId: t.id, userId: f.ownerId }
    expect(
      await statusOf(storeTaskImage({ ...base, buffer: await png(), fileName: 'x.jpg', declaredType: 'image/jpeg' }))
    ).toBe(400)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    expect(await statusOf(storeTaskImage({ ...base, buffer: svg, fileName: 'x.png', declaredType: 'image/png' }))).toBe(
      400
    )
    const pdf = Buffer.from('%PDF-1.4\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
    expect(await statusOf(storeTaskImage({ ...base, buffer: pdf, fileName: 'x.pdf', declaredType: 'image/png' }))).toBe(
      400
    )
    expect(await db.select().from(taskImage).where(eq(taskImage.taskId, t.id))).toEqual([])
  })

  it('a task deleted for good leaves its image to the cleanup, which removes bytes and row', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Purged' })
    const image = await storeTaskImage({
      taskId: t.id,
      userId: f.ownerId,
      buffer: await png(),
      fileName: 'gone.png',
      declaredType: 'image/png',
    })
    const [row] = await db.select().from(taskImage).where(eq(taskImage.id, image.id))
    await db.delete(task).where(eq(task.id, t.id))
    const [orphan] = await db.select().from(taskImage).where(eq(taskImage.id, image.id))
    expect(orphan?.taskId).toBeNull()
    expect(await readableTaskImage(image.id, f.ownerId)).toBeNull()
    const result = await runTaskImageCleanup()
    expect(result.deleted).toBeGreaterThanOrEqual(1)
    expect(await db.select().from(taskImage).where(eq(taskImage.id, image.id))).toEqual([])
    await expect(getStorageProvider().getObject(row!.storageKey)).rejects.toBeTruthy()
  })

  it("a recurring task's next occurrence links images of its own, which outlive the completed one", async () => {
    const t = await createTask(f.proj, f.ownerId, {
      title: 'Weekly',
      dueDate: '2031-01-06',
      recurrence: { freq: 'weekly', interval: 1 } as never,
    })
    const image = await storeTaskImage({
      taskId: t.id,
      userId: f.ownerId,
      buffer: await png(),
      fileName: 'chart.png',
      declaredType: 'image/png',
    })
    const space = projectSpace(f.proj.id)
    await updateTask(space, t.id, f.ownerId, { description: `See ${image.markdown}` })
    await updateTask(space, t.id, f.ownerId, { status: 'done' })
    const [next] = await db.select().from(task).where(eq(task.previousTaskId, t.id))
    expect(next).toBeTruthy()
    const copiedId = next!.description.match(/\/api\/tasks\/images\/([A-Za-z0-9-]+)\)/)?.[1]
    expect(copiedId).toBeTruthy()
    expect(copiedId).not.toBe(image.id)
    await softDeleteTask(space, t.id, f.ownerId)
    expect(await readableTaskImage(image.id, f.ownerId)).toBeNull()
    expect((await readableTaskImage(copiedId!, f.memberId))?.id).toBe(copiedId)
    // The completed task purged: its row goes, the shared bytes stay for the next occurrence.
    await db.delete(task).where(eq(task.id, t.id))
    await runTaskImageCleanup()
    const [copied] = await db.select().from(taskImage).where(eq(taskImage.id, copiedId!))
    expect((await getStorageProvider().getObject(copied!.storageKey)).length).toBeGreaterThan(0)
    expect(await getTask(space, next!.id)).toBeTruthy()
  })

  it('two cleanup passes over two orphan rows of the same bytes delete the bytes', async () => {
    const storageKey = `task-images/orphan/${randomUUID()}.png`
    await getStorageProvider().putObject({ key: storageKey, buffer: await png(), contentType: 'image/png' })
    const base = { taskId: null, storageKey, fileName: 'o.png', contentType: 'image/png', sizeBytes: 10 }
    const [a, b] = [randomUUID(), randomUUID()]
    await db.insert(taskImage).values([
      { ...base, id: a },
      { ...base, id: b },
    ])
    await Promise.all([runTaskImageCleanup(), runTaskImageCleanup()])
    expect(await db.select().from(taskImage).where(eq(taskImage.storageKey, storageKey))).toEqual([])
    await expect(getStorageProvider().getObject(storageKey)).rejects.toBeTruthy()
  })

  it('appendToDescription adds a line to the description as it is when the write runs', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Late image', description: 'Mine' })
    const space = projectSpace(f.proj.id)
    // Someone else edits after the page that uploads left the task.
    await updateTask(space, t.id, f.memberId, { description: 'Edited meanwhile' })
    await updateTask(space, t.id, f.ownerId, { appendToDescription: '![a](/api/tasks/images/abcdefgh)' } as never)
    expect((await getTask(space, t.id))?.description).toBe('Edited meanwhile\n![a](/api/tasks/images/abcdefgh)')
  })

  it('appendToDescription cannot grow a description past the limit a full edit has', async () => {
    const space = projectSpace(f.proj.id)
    const t = await createTask(f.proj, f.ownerId, { title: 'Long', description: 'x'.repeat(TASK_DESCRIPTION_MAX - 5) })
    // 'abcd' plus the joining newline is exactly the limit.
    await updateTask(space, t.id, f.ownerId, { appendToDescription: 'abcd' } as never)
    expect((await getTask(space, t.id))?.description).toHaveLength(TASK_DESCRIPTION_MAX)
    await expect(updateTask(space, t.id, f.ownerId, { appendToDescription: 'e' } as never)).rejects.toMatchObject({
      statusCode: 400,
    })
    expect((await getTask(space, t.id))?.description).toHaveLength(TASK_DESCRIPTION_MAX)
  })

  it('names a pasted image after its type', () => {
    expect(withTypeExtension('blob', 'image/png')).toBe('blob.png')
    expect(withTypeExtension('photo.JPG', 'image/jpeg')).toBe('photo.JPG')
    expect(withTypeExtension('shot.png', 'image/webp')).toBe('shot.webp')
  })
})
