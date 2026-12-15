/**
 * Which download to offer. The Releases page always works, so it is what the server renders and what
 * every link falls back to; the exact file is looked up once, after the page is idle, and only
 * replaces a link when GitHub answers.
 */
import { reactive } from 'vue';

export const LATEST = 'https://github.com/idossha/tetravox/releases/latest';
const API = 'https://api.github.com/repos/idossha/tetravox/releases/latest';

export type FileKey = 'macArm' | 'macIntel' | 'win' | 'appImage' | 'deb' | 'tar';

/** File-name endings, from `website/install.md`. */
const ENDINGS: Record<FileKey, string> = {
  macArm: '-mac-arm64.dmg',
  macIntel: '-mac-x64.dmg',
  win: '-win-x64.exe',
  appImage: '-linux-x86_64.AppImage',
  deb: '-linux-amd64.deb',
  tar: '-linux-x64.tar.gz',
};

export const files = reactive<Record<FileKey, string>>({
  macArm: LATEST,
  macIntel: LATEST,
  win: LATEST,
  appImage: LATEST,
  deb: LATEST,
  tar: LATEST,
});

export type Platform = 'mac' | 'win' | 'linux' | undefined;

export function detectPlatform(): Platform {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = (nav.userAgentData?.platform || nav.platform || nav.userAgent).toLowerCase();
  if (p.includes('mac')) return 'mac';
  if (p.includes('win')) return 'win';
  // Android reports Linux; a phone gets the neutral button.
  if (p.includes('linux') && !/android/i.test(nav.userAgent)) return 'linux';
  return undefined;
}

let asked = false;

export function resolveFiles(): void {
  if (asked) return;
  asked = true;
  const go = () =>
    fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
      .then((r) => (r.ok ? r.json() : undefined))
      .then(
        (release: { assets?: { name: string; browser_download_url: string }[] } | undefined) => {
          for (const asset of release?.assets ?? [])
            for (const key of Object.keys(ENDINGS) as FileKey[])
              if (asset.name.endsWith(ENDINGS[key])) files[key] = asset.browser_download_url;
        }
      )
      .catch(() => undefined); // offline or rate-limited: the Releases page stays
  if ('requestIdleCallback' in window) window.requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}

/** The one button: this visitor's platform, or the Releases page when it cannot be told. */
export function primaryFor(p: Platform): { label: string; href: string } {
  if (p === 'mac') return { label: 'Download for Mac (Apple silicon)', href: files.macArm };
  if (p === 'win') return { label: 'Download for Windows', href: files.win };
  if (p === 'linux') return { label: 'Download for Linux', href: files.appImage };
  return { label: 'Download Tetravox', href: LATEST };
}
