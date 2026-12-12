/**
 * The Annotate menu's arrow, pen and lasso (2026-12-12), end to end in the hidden window.
 *
 * Against the **real** engine on the synthetic `vol_u8.nii.gz`, because the tools are drags and only
 * the real engine has a pointer layer: each tool is armed through its menu row and through its key,
 * a stroke is drawn in a 2D pane with real mouse events, and the result is read back from the store
 * (the engine's `marks` event) and the Marks panel. The arrow's label field, its charset filter and
 * its Enter / Esc, and "Clear all…" with its confirm, are driven the same way. The pixels are the
 * engine's analytic gate (`packages/engine/test/e2e/marks.spec.ts`); this is §8's shell.
 */

/* eslint-disable no-empty-pattern */

import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const VOLUME = join(resolve(APP_ROOT, '..', '..', 'testdata'), 'vol_u8.nii.gz');

type Kind = 'arrow' | 'pen' | 'lasso';

const marks = (page: Page): Promise<{ id: string; kind: string; text?: string }[]> =>
  page.evaluate(() =>
    (window.__tetravox?.store.getState().marks ?? []).map((m) => ({
      id: m.id,
      kind: m.kind,
      ...(m.text !== undefined ? { text: m.text } : {}),
    }))
  );

const pickRow = async (page: Page, kind: Kind): Promise<void> => {
  await page.locator('[data-testid="annotate-menu"]').click();
  await page.locator(`[data-testid="annotate-menu-${kind}"]`).click();
};

/** A drag through `path`, given as fractions of the top-left (2D) pane of the 2×2 grid. */
async function drag(page: Page, path: [number, number][]): Promise<void> {
  const box = (await page.locator('[data-testid="engine-canvas"]').boundingBox())!;
  const at = ([fx, fy]: [number, number]): [number, number] => [
    box.x + (box.width / 2) * fx,
    box.y + (box.height / 2) * fy,
  ];
  const [first, ...rest] = path.map(at);
  await page.mouse.move(first![0], first![1]);
  await page.mouse.down();
  for (const p of rest) await page.mouse.move(p[0], p[1], { steps: 12 });
  await page.mouse.up();
}

const SQUARE: [number, number][] = [
  [0.3, 0.3],
  [0.7, 0.3],
  [0.7, 0.7],
  [0.3, 0.7],
  [0.3, 0.32],
];

test.describe('the Annotate menu’s mark tools (real engine)', () => {
  let app: ElectronApplication;
  let page: Page;

  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({}, workerInfo) => {
    test.setTimeout(120_000);
    const target = workerInfo.project.name as LaunchTarget;
    const blocked = target === 'packaged' ? packagedUnavailable() : null;
    test.skip(blocked !== null, blocked ?? '');
    app = await launchApp(target, { search: 'engine=real', args: [VOLUME] });
    page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900);
    });
    await page.waitForSelector('[data-testid="shell"][data-ready="true"]', { timeout: 60_000 });
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers ?? []).some((l) => l.kind === 'volume'),
      undefined,
      { timeout: 60_000 }
    );
    await page.evaluate(() => window.__tetravox?.controller?.setLayout('2x2'));
  });

  test.afterAll(async () => {
    await app?.close();
  });

  test('each row arms its tool and names it on the trigger; the key toggles it too', async () => {
    const trigger = page.locator('[data-testid="annotate-menu"]');
    for (const [kind, name, key] of [
      ['arrow', 'Arrow', 'w'],
      ['pen', 'Pen', 'b'],
      ['lasso', 'Lasso', 'l'],
    ] as const) {
      await pickRow(page, kind);
      await expect(trigger).toHaveText(`${name} ▾`);
      await expect(trigger).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => window.__tetravox?.engine?.markTool())).toBe(kind);
      await pickRow(page, kind);
      await expect(trigger).toHaveText('Annotate ▾');

      await page.locator('[data-testid="shell"]').click({ position: { x: 5, y: 400 } });
      await page.keyboard.press(key);
      await expect(trigger).toHaveText(`${name} ▾`);
      await page.keyboard.press(key);
      await expect(trigger).toHaveText('Annotate ▾');
    }
    // One armed tool: `m` after `b` is measure alone.
    await page.keyboard.press('b');
    await page.keyboard.press('m');
    await expect(trigger).toHaveText('Measure ▾');
    expect(await page.evaluate(() => window.__tetravox?.engine?.markTool())).toBeNull();
    await page.keyboard.press('m');
    await expect(trigger).toHaveText('Annotate ▾');
  });

  test('pen and lasso strokes become rows in the Marks panel, with the lasso’s area', async () => {
    await pickRow(page, 'pen');
    await expect(page.locator('[data-testid="marks-empty"]')).toBeVisible();
    await drag(page, [
      [0.25, 0.4],
      [0.5, 0.45],
      [0.6, 0.6],
    ]);
    await expect.poll(async () => (await marks(page)).map((m) => m.kind)).toEqual(['pen']);
    // The tool stays armed after a stroke.
    await expect(page.locator('[data-testid="annotate-menu"]')).toHaveText('Pen ▾');

    await page.keyboard.press('l');
    await drag(page, SQUARE);
    await expect.poll(async () => (await marks(page)).map((m) => m.kind)).toEqual(['pen', 'lasso']);
    const lasso = (await marks(page))[1]!;
    await expect(page.locator(`[data-testid="mark-detail-${lasso.id}"]`)).toHaveText(
      /^\d+\.\d mm²$/
    );
    // The row's ✕ deletes that mark only.
    const pen = (await marks(page))[0]!;
    await page.click(`[data-testid="mark-delete-${pen.id}"]`);
    expect((await marks(page)).map((m) => m.id)).toEqual([lasso.id]);
    // Saved with the scene (§4.6).
    const spec = await page.evaluate(
      () =>
        JSON.parse(JSON.stringify(window.__tetravox?.engine?.serialize())) as {
          marks?: { kind: string }[];
        }
    );
    expect(spec.marks?.map((m) => m.kind)).toEqual(['lasso']);
    await page.keyboard.press('l');
  });

  test('an arrow asks for its label, refuses what the font cannot draw, and Esc drops it', async () => {
    await page.keyboard.press('w');
    await drag(page, [
      [0.3, 0.75],
      [0.6, 0.5],
    ]);
    const input = page.locator('[data-testid="arrow-label-input"]');
    await expect(input).toBeFocused();
    await input.pressSequentially('Tumour é?');
    await expect(input).toHaveValue('Tumour ?');
    await expect(page.locator('[data-testid="arrow-label-refused"]')).toContainText('é');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect
      .poll(async () => (await marks(page)).filter((m) => m.kind === 'arrow'))
      .toEqual([expect.objectContaining({ kind: 'arrow', text: 'Tumour ?' })]);

    // Esc in the field: the whole arrow goes.
    const before = (await marks(page)).length;
    await drag(page, [
      [0.2, 0.2],
      [0.4, 0.3],
    ]);
    await expect(input).toBeFocused();
    await input.pressSequentially('nope');
    await input.press('Escape');
    await expect(input).toHaveCount(0);
    expect(await marks(page)).toHaveLength(before);
    // …and the tool is still armed.
    await expect(page.locator('[data-testid="annotate-menu"]')).toHaveText('Arrow ▾');
    await page.keyboard.press('w');
  });

  test('Clear all… asks first, and deletes every mark and measurement only on yes', async () => {
    await page.evaluate(() =>
      window.__tetravox?.engine?.addMeasurement({
        kind: 'distance',
        points: [
          [0, 0, 0],
          [3, 4, 0],
        ],
      })
    );
    const count = (await marks(page)).length;
    expect(count).toBeGreaterThan(0);

    await page.locator('[data-testid="annotate-menu"]').click();
    await page.locator('[data-testid="annotate-menu-clear"]').click();
    await expect(page.locator('[data-testid="confirm-body"]')).toContainText(`${count} mark`);
    await page.locator('[data-testid="confirm-button-1"]').click();
    expect(await marks(page)).toHaveLength(count);

    await page.locator('[data-testid="annotate-menu"]').click();
    await page.locator('[data-testid="annotate-menu-clear"]').click();
    await page.locator('[data-testid="confirm-button-0"]').click();
    await expect.poll(async () => (await marks(page)).length).toBe(0);
    expect(await page.evaluate(() => window.__tetravox?.store.getState().measurements.length)).toBe(
      0
    );
    await page.locator('[data-testid="annotate-menu"]').click();
    await expect(page.locator('[data-testid="annotate-menu-clear"]')).toBeDisabled();
    await page.keyboard.press('Escape');
  });

  test('a mark tool armed does not grow the toolbar', async () => {
    const rows = (): Promise<number> =>
      page.evaluate(() => {
        const controls = document.querySelector('[data-testid="toolbar-controls"]')!;
        return new Set(
          Array.from(controls.children, (e) => Math.round(e.getBoundingClientRect().top))
        ).size;
      });
    for (const [width, height, expected] of [
      [1440, 900, 1],
      [960, 600, 2],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(size[0], size[1]),
        [width, height] as const
      );
      await expect.poll(rows, `${width}×${height}`).toBe(expected);
      await pickRow(page, 'lasso');
      expect(await rows(), `${width}×${height}, lasso armed`).toBe(expected);
      await pickRow(page, 'lasso');
    }
  });
});
