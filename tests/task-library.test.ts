import { describe, expect, it } from 'vitest'
import {
  blueprintsMatchingTitles,
  blueprintVariables,
  descriptionWithLinks,
  fillVariables,
  linksFromLines,
  linksToLines,
  missingVariables,
  splitFilledLinks,
  variablesIn,
  variablesOf,
} from '../lib/task-library'
import { describeTaskActivity } from '../lib/task-activity'
import { addFromLibrarySchema, createBlueprintSchema, updateKitSchema } from '../server/utils/task-library-input'
import { fillBlueprint } from '../server/services/tasks/library-add'
import { STARTER_KIT } from '../server/services/tasks/library-starter'

describe('task library variables', () => {
  it('finds the three variables and ignores other braces', () => {
    expect([...variablesIn('BOM for {product} rev {rev} in {folder} and {other}')]).toEqual([
      'product',
      'rev',
      'folder',
    ])
    expect([...variablesIn('{Product} { rev }')]).toEqual([])
  })

  it('lists what a blueprint uses, in a fixed order, across all its texts', () => {
    expect(
      blueprintVariables({
        title: 'Upload rev {rev}',
        description: '',
        checklist: ['Name it {product}'],
        links: [{ url: '{folder}/x', title: null }],
      })
    ).toEqual(['product', 'rev', 'folder'])
    expect(variablesOf([{ variables: ['rev'] }, { variables: ['product', 'rev'] }])).toEqual(['product', 'rev'])
  })

  it('fills values and leaves a placeholder without a value', () => {
    expect(fillVariables('{product} rev {rev}', { product: ' Acme ', rev: 'B' })).toBe('Acme rev B')
    expect(fillVariables('{product} rev {rev}', { product: 'Acme' })).toBe('Acme rev {rev}')
    expect(missingVariables(['product', 'rev', 'folder'], { product: 'Acme', rev: '  ' })).toEqual(['rev', 'folder'])
  })
})

describe('task library links', () => {
  it('keeps web URLs as links and lists paths in the description', () => {
    const { taskLinks, descriptionLines } = splitFilledLinks([
      { url: 'https://drive.example.com/acme', title: 'Folder' },
      { url: 'Products/Acme/production/', title: null },
      { url: 'ftp://example.com/x', title: 'Old' },
    ])
    expect(taskLinks).toEqual([{ url: 'https://drive.example.com/acme', title: 'Folder' }])
    expect(descriptionLines).toEqual(['- `Products/Acme/production/`', '- Old: `ftp://example.com/x`'])
    expect(descriptionWithLinks('', descriptionLines.slice(0, 1))).toBe('**Links**\n\n- `Products/Acme/production/`')
    expect(descriptionWithLinks('Do it.\n', ['- `x`'])).toBe('Do it.\n\n**Links**\n\n- `x`')
    expect(descriptionWithLinks('Do it.', [])).toBe('Do it.')
  })

  it('reads and writes the editor lines', () => {
    const links = linksFromLines('https://a.example\n\n {folder}/b  Production files \n')
    expect(links).toEqual([
      { url: 'https://a.example', title: null },
      { url: '{folder}/b', title: 'Production files' },
    ])
    expect(linksToLines(links)).toBe('https://a.example\n{folder}/b Production files')
  })

  it('fills a whole blueprint', () => {
    const filled = fillBlueprint(
      {
        title: 'BOM for {product} rev {rev}',
        description: 'Check the {product} parts.',
        checklist: ['Prices for {product}'],
        links: [
          { url: '{folder}/bom.xlsx', title: 'BOM' },
          { url: 'https://example.com/{rev}', title: null },
        ],
      },
      { product: 'Acme', rev: 'B', folder: 'Products/Acme' }
    )
    expect(filled).toEqual({
      title: 'BOM for Acme rev B',
      description: 'Check the Acme parts.\n\n**Links**\n\n- BOM: `Products/Acme/bom.xlsx`',
      checklist: ['Prices for Acme'],
      links: [{ url: 'https://example.com/B', title: null }],
    })
  })
})

describe('task library input', () => {
  it('normalizes checklist items and link titles', () => {
    const parsed = createBlueprintSchema.parse({
      title: ' Upload ',
      checklist: ['  Files   in place '],
      links: [{ url: '{folder}/x', title: '' }],
    })
    expect(parsed).toMatchObject({
      title: 'Upload',
      checklist: ['Files in place'],
      links: [{ url: '{folder}/x', title: null }],
    })
    expect(createBlueprintSchema.safeParse({ title: 'x', links: [{ url: 'a b' }] }).success).toBe(false)
    expect(createBlueprintSchema.safeParse({ title: 'x', checklist: ['   '] }).success).toBe(false)
  })

  it('needs a kit or blueprints to add, and refuses unknown variables', () => {
    expect(addFromLibrarySchema.safeParse({}).success).toBe(false)
    expect(addFromLibrarySchema.safeParse({ kitId: 'k' }).success).toBe(true)
    expect(addFromLibrarySchema.safeParse({ blueprintIds: ['a', 'a'] }).success).toBe(false)
    expect(addFromLibrarySchema.safeParse({ kitId: 'k', variables: { color: 'red' } }).success).toBe(false)
    expect(updateKitSchema.safeParse({ organizationId: 'o' }).success).toBe(false)
  })
})

describe('task library starter kit', () => {
  it('is valid input and uses the variables', () => {
    for (const blueprint of STARTER_KIT) expect(createBlueprintSchema.safeParse(blueprint).success).toBe(true)
    const used = variablesOf(
      STARTER_KIT.map((blueprint) => ({
        variables: blueprintVariables({
          title: blueprint.title,
          description: blueprint.description ?? '',
          checklist: blueprint.checklist ?? [],
          links: (blueprint.links ?? []).map((link) => ({ url: link.url, title: link.title ?? null })),
        }),
      }))
    )
    expect(used).toEqual(['product', 'rev', 'folder'])
  })
})

describe('task activity for the library', () => {
  it('says the task came from the library', () => {
    const entry = (data: Record<string, unknown>) =>
      describeTaskActivity({ kind: 'created', data } as never, () => 'Alex')
    expect(entry({ source: 'library', kit: 'Board revision' })).toBe('added it from the task library (Board revision)')
    expect(entry({ source: 'library' })).toBe('added it from the task library')
  })
})

describe('blueprintsMatchingTitles', () => {
  const blueprints = [
    { id: 'a', title: 'Order boards for {rev}' },
    { id: 'b', title: 'Bring-up test' },
    { id: 'c', title: 'Release notes' },
  ]

  it('matches ignoring case and punctuation, in library order', () => {
    expect(blueprintsMatchingTitles(blueprints, ['release notes', 'Bring up test'])).toEqual(['b', 'c'])
  })

  it('lets a variable match any words or the placeholder itself', () => {
    expect(blueprintsMatchingTitles(blueprints, ['Order boards for rev B'])).toEqual(['a'])
    expect(blueprintsMatchingTitles(blueprints, ['Order boards for {rev}'])).toEqual(['a'])
    expect(blueprintsMatchingTitles(blueprints, ['Order boards'])).toEqual([])
  })

  it('matches nothing for no titles or other titles', () => {
    expect(blueprintsMatchingTitles(blueprints, [])).toEqual([])
    expect(blueprintsMatchingTitles(blueprints, ['Write the manual'])).toEqual([])
  })
})
