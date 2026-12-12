/**
 * The example kit `POST /api/tasks/library/starter-kit` adds on request (never automatically): the usual steps of a
 * new circuit board revision, in order, using the library variables.
 */
import type { CreateBlueprintInput } from '~/server/utils/task-library-input'

type StarterBlueprint = Omit<CreateBlueprintInput, 'organizationId' | 'kitIds'>

export const STARTER_KIT: StarterBlueprint[] = [
  {
    title: 'Review the schematic of {product} rev {rev}',
    description: 'Review the schematic before layout starts.',
    checklist: [
      'Power budget checked',
      'Protection on external connectors',
      'Test points on supply rails and debug pins',
      'Footprints match the datasheets',
    ],
    links: [{ url: '{folder}/design/rev-{rev}/', title: 'Design files' }],
  },
  {
    title: 'Lay out the board for rev {rev}',
    description: 'Board layout with a manufacturability check.',
    checklist: [
      "Manufacturer's design rules loaded",
      'Fiducials and panel tabs placed',
      'Silkscreen shows name, revision and date',
      'Fit checked against the enclosure',
    ],
    links: [{ url: '{folder}/design/rev-{rev}/', title: 'Design files' }],
  },
  {
    title: 'Create the BOM for {product} rev {rev}',
    checklist: [
      'Manufacturer part number on every line',
      'Second source for single-source parts',
      'No parts at end of life',
      'Prices at 100 and 1000 pieces',
      'Long lead-time parts flagged',
    ],
    links: [{ url: '{folder}/production/rev-{rev}/', title: 'BOM' }],
  },
  {
    title: 'Order prototype boards for rev {rev}',
    checklist: ['Assembled prototypes ordered', 'Order number and delivery date noted on the task'],
  },
  {
    title: 'Bring up the rev {rev} prototypes',
    checklist: [
      'Power-on current as expected',
      'All supply rails measured',
      'Every peripheral tested',
      'Problems filed as tasks',
    ],
    links: [{ url: '{folder}/test/rev-{rev}/', title: 'Test notes' }],
  },
  {
    title: 'Create production files for rev {rev}',
    checklist: [
      'Gerber and drill files',
      'Pick-and-place file',
      'Assembly drawing',
      'Fabrication notes (stack-up, finish)',
      '3D model of the board',
    ],
    links: [{ url: '{folder}/production/rev-{rev}/', title: 'Production files' }],
  },
  {
    title: 'Upload production files to the product folder',
    checklist: [
      'Files in {folder}/production/rev-{rev}/',
      'README with revision and date',
      'Previous revision archived',
    ],
    links: [{ url: '{folder}/production/rev-{rev}/', title: 'Production folder' }],
  },
  {
    title: 'EMC pre-compliance scan of {product} rev {rev}',
    checklist: ['Near-field scan in the worst-case mode', 'ESD test on connectors and buttons', 'Results saved'],
    links: [{ url: '{folder}/compliance/', title: 'Compliance' }],
  },
]
