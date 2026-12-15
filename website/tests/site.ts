/**
 * What every site check shares: where the built site is, which pages it has, and a page that records
 * every way it can fail without failing a step (an uncaught error, a console error, a hydration
 * mismatch, a request that 404s or never completes, a request that leaves the machine).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

export const BASE = process.env.TETRAVOX_DOCS_BASE || '/tetravox/';
export const DIST =
  process.env.TETRAVOX_SITE_DIST || fileURLToPath(new URL('../.vitepress/dist', import.meta.url));

export function walk(dir: string, keep: (p: string) => boolean): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, keep) : keep(p) ? [p] : [];
  });
}

/** Every built page as a route relative to the base ('' is the home page), and its HTML. */
export function pages(): { route: string; html: string }[] {
  return walk(DIST, (p) => p.endsWith('.html'))
    .map((p) => ({
      route: relative(DIST, p)
        .replace(/(^|\/)index\.html$/, '$1')
        .replace(/\.html$/, ''),
      html: readFileSync(p, 'utf8'),
    }))
    .filter((p) => p.route !== '404')
    .sort((a, b) => a.route.localeCompare(b.route));
}

/** A page left at an old address only forwards the reader (theme/Moved.vue marks it noindex). */
export const isForwarder = (html: string) => /<meta name="robots" content="noindex"/.test(html);

const LOCAL = (url: string) => new URL(url).hostname === '127.0.0.1';

/**
 * Record what goes wrong on `page`. The home page asks GitHub for the latest release; it is answered
 * here with an empty release (the links then keep the Releases page) so the checks stay offline.
 * Any other request off this machine is a fault: the site must not depend on a third party.
 *
 * Interception (`page.route`) turns the browser's cache off, so a check that counts bytes passes
 * `cache: true` and the lookup is answered inside the page instead.
 */
export async function watch(page: Page, { cache = false } = {}): Promise<string[]> {
  const problems: string[] = [];
  if (cache) {
    await page.addInitScript(() => {
      const own = window.fetch;
      window.fetch = (input, init) =>
        String(input).startsWith('https://api.github.com/repos/')
          ? Promise.resolve(Response.json({}))
          : own(input, init);
    });
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && !LOCAL(r.url())) {
        problems.push(`request off this machine: ${r.url()}`);
      }
    });
  } else {
    await page.route(
      (url) => !LOCAL(url.href),
      (route) => {
        const url = route.request().url();
        if (url.startsWith('https://api.github.com/repos/')) {
          return route.fulfill({ json: {} });
        }
        problems.push(`request off this machine: ${url}`);
        return route.abort();
      }
    );
  }
  page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || /hydrat/i.test(m.text())) {
      problems.push(`console ${m.type()}: ${m.text()}`);
    }
  });
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    // Cancelled on purpose: a video seeking, a page left, a scene's worker terminated (§5).
    if (r.failure()?.errorText === 'net::ERR_ABORTED') return;
    if (LOCAL(r.url())) problems.push(`failed ${r.failure()?.errorText} ${r.url()}`);
  });
  return problems;
}

/** Open the site in `theme` (it ignores the OS setting and opens dark). */
export async function useTheme(page: Page, theme: 'dark' | 'light') {
  await page.addInitScript((t) => localStorage.setItem('vitepress-theme-appearance', t), theme);
}
