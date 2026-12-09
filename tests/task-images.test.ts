import { describe, expect, it } from 'vitest'
import {
  hasTaskImages,
  insertOnOwnLine,
  splitTaskImages,
  taskImageMarkdown,
  taskImageProblem,
  TASK_IMAGE_MAX_BYTES,
} from '~/lib/task-images'

const ID = '0f6c8a2e-1111-4222-8333-944455556666'

describe('task description images', () => {
  it('writes and reads back image links', () => {
    const markdown = taskImageMarkdown(ID, 'screen [1].png')
    expect(markdown).toBe(`![screen 1 .png](/api/tasks/images/${ID})`)
    expect(splitTaskImages(`Before\n${markdown}\nafter`)).toEqual([
      { type: 'text', text: 'Before\n' },
      { type: 'image', id: ID, alt: 'screen 1 .png', url: `/api/tasks/images/${ID}` },
      { type: 'text', text: '\nafter' },
    ])
    expect(hasTaskImages(markdown)).toBe(true)
  })

  it('never turns other image links into images', () => {
    for (const text of [
      '![x](https://evil.example/a.png)',
      '![x](/api/feedback-attachments/abc/file)',
      `![x](/api/tasks/images/${ID}?x=1)`,
      `![x](//api/tasks/images/${ID})`,
      '![x](/api/tasks/images/../../secret)',
    ]) {
      expect(hasTaskImages(text)).toBe(false)
    }
  })

  it('checks type and size before uploading', () => {
    expect(taskImageProblem({ type: 'image/png', size: 10 })).toBe('')
    expect(taskImageProblem({ type: 'image/svg+xml', size: 10 })).toMatch(/Only/)
    expect(taskImageProblem({ type: 'image/png', size: TASK_IMAGE_MAX_BYTES + 1 })).toMatch(/10 MB/)
    expect(taskImageProblem({ type: 'image/png', size: 0 })).toMatch(/empty/)
  })

  it('inserts on its own line at the caret', () => {
    expect(insertOnOwnLine('ab', 1, 1, 'X')).toEqual({ text: 'a\nX\nb', caret: 4 })
    expect(insertOnOwnLine('', 0, 0, 'X')).toEqual({ text: 'X\n', caret: 2 })
    expect(insertOnOwnLine('a\n', 2, 2, 'X')).toEqual({ text: 'a\nX\n', caret: 4 })
  })
})

describe('upload placeholders', async () => {
  const { imageUploadPlaceholder, replacePlaceholder } = await import('~/lib/task-images')
  it('are replaced in place, removed on failure, and never come back once deleted', () => {
    const placeholder = imageUploadPlaceholder('a.png')
    expect(hasTaskImages(placeholder)).toBe(false)
    const text = `typed before\n${placeholder}\ntyped after`
    expect(replacePlaceholder(text, placeholder, '![a](/api/tasks/images/abcdefgh)')).toBe(
      'typed before\n![a](/api/tasks/images/abcdefgh)\ntyped after'
    )
    expect(replacePlaceholder(text, placeholder, '')).toBe('typed before\ntyped after')
    expect(replacePlaceholder('all rewritten', placeholder, 'x')).toBe('all rewritten')
    expect(imageUploadPlaceholder('b.png')).not.toBe(imageUploadPlaceholder('b.png'))
  })
})

describe('placeholders are never saved', async () => {
  const { appendLine, imageUploadPlaceholder, stripUploadPlaceholders } = await import('~/lib/task-images')
  it('strips them and appends late links on their own line', () => {
    const placeholder = imageUploadPlaceholder('x.png')
    expect(stripUploadPlaceholders(`a\n${placeholder}\nb`)).toBe('a\nb')
    expect(stripUploadPlaceholders('plain')).toBe('plain')
    expect(appendLine('a', 'L')).toBe('a\nL')
    expect(appendLine('a\n', 'L')).toBe('a\nL')
    expect(appendLine('', 'L')).toBe('L')
  })
})
