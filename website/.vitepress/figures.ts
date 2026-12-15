import { closeSync, openSync, readSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MarkdownOptions } from 'vitepress';

type MarkdownIt = Parameters<NonNullable<MarkdownOptions['config']>>[0];

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));

/** Width and height from a picture's header, so the page keeps its space before it loads. */
function pictureSize(src: string): [number, number] | undefined {
  if (!/^\/.*\.(webp|gif)$/.test(src)) return undefined;
  const head = Buffer.alloc(30);
  try {
    const file = openSync(PUBLIC + src, 'r');
    readSync(file, head, 0, 30, 0);
    closeSync(file);
  } catch {
    return undefined; // check-images.mjs reports a missing picture by name.
  }
  if (src.endsWith('.gif')) return [head.readUInt16LE(6), head.readUInt16LE(8)];
  switch (head.toString('latin1', 12, 16)) {
    case 'VP8X':
      return [head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1];
    case 'VP8 ':
      return [head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff];
    case 'VP8L': {
      const bits = head.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
    }
    default:
      return undefined;
  }
}

/** The same for an `<img>` written as HTML, such as a pair of pictures in one `<figure>`. */
const withSizes = (html: string) =>
  html.replace(/<img\b[^>]*>/g, (tag) => {
    if (/\sheight=/.test(tag)) return tag;
    const size = pictureSize(/\ssrc="([^"]+)"/.exec(tag)?.[1] ?? '');
    if (!size) return tag;
    const width = Number(/\swidth="(\d+)"/.exec(tag)?.[1]);
    return width
      ? tag.replace('<img', `<img height="${Math.round((width * size[1]) / size[0])}"`)
      : tag.replace('<img', `<img width="${size[0]}" height="${size[1]}"`);
  });

/** The prose column. A picture is never shown above half its pixels, so it is sharp on a 2x screen. */
const COLUMN_PX = 688;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Every `![alt](src)` becomes a captioned figure: the alt text is the caption, so a page never shows a
 * bare screenshot, and the docs (which GitHub renders as plain images) stay untouched.
 */
export function figures(md: MarkdownIt): void {
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = token.attrGet('src') ?? '';
    const alt = esc(self.renderInlineAsText(token.children ?? [], options, env));
    const size = pictureSize(src);
    const most = size && size[0] / 2 < COLUMN_PX ? ` style="max-width:${size[0] / 2}px"` : '';
    const room = size ? ` width="${size[0]}" height="${size[1]}"${most}` : '';
    return `<figure class="shot"><img src="${esc(src)}" alt="${alt}"${room} loading="lazy"><figcaption>${alt}</figcaption></figure>`;
  };

  for (const rule of ['html_block', 'html_inline'] as const) {
    const render = md.renderer.rules[rule];
    md.renderer.rules[rule] = (tokens, idx, options, env, self) =>
      withSizes(render ? render(tokens, idx, options, env, self) : tokens[idx].content);
  }

  // markdown-it wraps an image in a paragraph, and a figure inside a paragraph is invalid HTML: the
  // browser closes the paragraph early, so the page Vue hydrates is not the page it rendered.
  md.core.ruler.push('figure-without-paragraph', (state) => {
    state.tokens.forEach((token, i) => {
      if (token.type !== 'inline' || state.tokens[i - 1]?.type !== 'paragraph_open') return;
      if (token.children?.length !== 1 || token.children[0].type !== 'image') return;
      state.tokens[i - 1].hidden = true;
      state.tokens[i + 1].hidden = true;
    });
  });
}
