import type { ColourBar, SceneInfo, ThresholdControl } from './contract';

const ERNIE = 'SimNIBS example head “ernie”, GPL-3.0';

// TI_max on ernie's central surface: lo is about its median, hi its 99.9th percentile, so the
// faintest colour above the threshold is already a visible purple.
// Gradient: `node website/scripts/demo/gradient.mjs inferno 11`.
export const FIELD_BAR: ColourBar = {
  label: 'TI_max',
  unit: 'V/m',
  lo: 0.035,
  hi: 0.117,
  gradient:
    'linear-gradient(to right, #000004 0%, #12092e 10%, #300a55 20%, #520f6a 30%, #721a6d 40%, #932667 50%, #b43458 60%, #d04744 70%, #e6612d 80%, #f59335 90%, #fcffa4 100%)',
};

// Coverage: website/scripts/demo/build.py → public/demo/stats.json, both full-resolution hemispheres.
export const FIELD_THRESHOLD: ThresholdControl = {
  label: 'Threshold',
  unit: 'V/m',
  min: 0.035,
  max: 0.117,
  step: 0.001,
  initial: 0.065,
  coverage: [
    [0.035, 1034.4],
    [0.0375, 893.5],
    [0.04, 767.5],
    [0.0425, 661.2],
    [0.045, 575.5],
    [0.0475, 505.8],
    [0.05, 439.0],
    [0.0525, 382.2],
    [0.055, 335.6],
    [0.0575, 296.3],
    [0.06, 263.2],
    [0.0625, 233.0],
    [0.065, 205.2],
    [0.0675, 177.2],
    [0.07, 152.4],
    [0.0725, 130.7],
    [0.075, 111.0],
    [0.0775, 94.0],
    [0.08, 78.7],
    [0.0825, 66.3],
    [0.085, 54.6],
    [0.0875, 44.6],
    [0.09, 36.7],
    [0.0925, 29.9],
    [0.095, 24.6],
    [0.0975, 20.2],
    [0.1, 16.6],
    [0.1025, 13.2],
    [0.105, 10.4],
    [0.1075, 7.9],
    [0.11, 5.6],
    [0.1125, 3.9],
    [0.115, 2.6],
    [0.1175, 1.8],
  ],
};

/** The same field in the slices, where white matter carries more of it than the cortex does. */
export const VOLUME_BAR: ColourBar = { ...FIELD_BAR, hi: 0.13 };

/** Fibres that pass this close to the crosshair are drawn and counted (FIBRE_MM in demo/build.py). */
export const FIBRE_MM = 5;

/** T1, atlas labels, their names and the cortex: what every linked scene draws on. */
const LINKED_BYTES = 1950459 + 350481 + 4939 + 1134627;

/** The engine itself (runtime, WebAssembly, worker), downloaded once by the first scene started. */
export const ENGINE_BYTES = 1_561_000;

export const SCENES: Record<SceneInfo['id'], SceneInfo> = {
  field: {
    id: 'field',
    name: 'Field',
    caption: 'A simulated temporal-interference field on the cortex it was computed for.',
    poster: '/shots/home/live-field.webp',
    posterAlt:
      'A grey cortex seen from the front left, with the strongest part of a field glowing on it.',
    credit: ERNIE,
    bytes: 1134627 + 94973,
    bar: FIELD_BAR,
    threshold: FIELD_THRESHOLD,
  },
  atlas: {
    id: 'atlas',
    name: 'Atlas',
    caption: 'The same cortex, coloured by region of the Desikan-Killiany atlas.',
    poster: '/shots/home/live-atlas.webp',
    posterAlt: 'The cortex with every atlas region in its own colour.',
    credit: ERNIE,
    bytes: 1134627 + 94973,
  },
  tracts: {
    id: 'tracts',
    name: 'Tracts',
    caption:
      'A whole-brain tractogram, 3,500 of its 200,000 streamlines, coloured by the direction each one runs.',
    poster: '/shots/home/live-tracts.webp',
    posterAlt: 'A whole-brain tractogram coloured by direction.',
    credit: 'OpenNeuro diffusion MRI, tracked with MRtrix3',
    bytes: 634056,
  },
  head: {
    id: 'head',
    name: 'Head',
    caption:
      'The head the field was computed in, cut open: skin, skull, CSF, the cortex with its field, white matter and the four electrodes.',
    poster: '/shots/home/live-head.webp',
    posterAlt:
      'A head seen from the front left with its crown cut away, showing skin, skull, CSF and the cortex with the field on it, and two pairs of electrodes on the scalp.',
    credit: ERNIE,
    bytes: 1134627 + 94973 + 1257188,
  },
  linked: {
    id: 'linked',
    name: 'Atlas',
    caption:
      'Every region of the Desikan-Killiany atlas in its own colour, in the slices and on the cortex.',
    poster: '/shots/home/live-linked.webp',
    posterAlt:
      'Axial, coronal and sagittal slices of a head with the brain’s regions coloured, beside the cortex in 3D, all at the left insula.',
    credit: ERNIE,
    bytes: LINKED_BYTES,
  },
  'linked-field': {
    id: 'linked-field',
    name: 'Field',
    caption: 'A simulated temporal-interference field, from a montage aimed at the left insula.',
    poster: '/shots/home/live-linked-field.webp',
    posterAlt:
      'The same slices and cortex with the strongest part of a simulated field glowing over them, all at the left insula.',
    credit: ERNIE,
    bytes: LINKED_BYTES + 649120,
    bar: VOLUME_BAR,
  },
  'linked-tracts': {
    id: 'linked-tracts',
    name: 'Tracts',
    caption:
      'The fibres that pass the crosshair, out of a tractogram made from this head’s own diffusion MRI.',
    poster: '/shots/home/live-linked-tracts.webp',
    posterAlt:
      'The same slices with the fibres near the left insula drawn over them, and those fibres in 3D inside a faint cortex, coloured by direction.',
    credit: ERNIE,
    bytes: LINKED_BYTES + 766265,
  },
};
