// The colour bar's CSS gradient, sampled from the engine's own colour map, for live/scenes.ts:
//   node website/scripts/demo/gradient.mjs inferno 11
import { sampleColormap } from '../../../packages/engine/src/color/colormaps.ts';

const [name = 'inferno', n = '11'] = process.argv.slice(2);
const stops = Array.from({ length: +n }, (_, i) => {
  const t = i / (+n - 1);
  const [r, g, b] = sampleColormap(name, t);
  const hex = [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
  return `#${hex} ${Math.round(t * 100)}%`;
});
console.log(`linear-gradient(to right, ${stops.join(', ')})`);
