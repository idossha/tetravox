import { existsSync, readFileSync } from 'node:fs';
import type { DefaultTheme } from 'vitepress';

// scripts/sync.mjs splits the contract into one page per chapter and lists them here; before the first
// sync there are no chapter pages either, so an empty list is the truth.
const chaptersFile = new URL('../src/developers/architecture-chapters.json', import.meta.url);
const chapters: DefaultTheme.SidebarItem[] = existsSync(chaptersFile)
  ? JSON.parse(readFileSync(chaptersFile, 'utf8'))
  : [];

/**
 * The developer pages' own sidebar, in the order a contributor needs them: get it running and send a
 * change, then the ways to build on it, then the references, deepest last.
 */
export const developersSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Start',
    items: [
      { text: 'Overview', link: '/developers/' },
      { text: 'Build from source', link: '/developers/building' },
      { text: 'Contributing', link: '/developers/contributing' },
      { text: 'Testing', link: '/developers/testing' },
    ],
  },
  {
    text: 'Build on it',
    items: [
      { text: 'Write an extension', link: '/developers/extensions' },
      { text: 'Job file & Python client', link: '/developers/job-file' },
      { text: 'Automation internals', link: '/developers/automation-internals' },
      { text: 'Managed mode', link: '/developers/managed-mode' },
    ],
  },
  {
    text: 'Reference',
    items: [
      {
        text: 'Architecture',
        link: '/developers/architecture',
        collapsed: true,
        items: chapters,
      },
      { text: 'Benchmarks', link: '/developers/benchmarks' },
      { text: 'Roadmap', link: '/developers/roadmap' },
      { text: 'Releasing', link: '/developers/releasing' },
      { text: 'Decisions', link: '/developers/decisions' },
    ],
  },
];
