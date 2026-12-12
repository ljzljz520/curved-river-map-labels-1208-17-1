import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const outDir = resolve(process.cwd(), 'artifacts');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 900 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await page.screenshot({ path: resolve(outDir, 'desk-river.png'), fullPage: true });

const checks: Record<string, unknown> = {};

checks.title = await page.title();
checks.riverRows = await page.locator('.river-row').count();
checks.legendRows = await page.locator('.legend-row').count();
checks.glyphRows = await page.locator('.glyph-table tbody tr').count();
checks.canvasBox = await page.locator('#canvas').boundingBox();
checks.firstInspector = await page.locator('.inspector').innerText();

// Flip via the side button and verify the panel reports reversed insertion
// while the printed glyph stations and anchors stay identical. Arc positions
// and segment indices do flip (they are measured from the stored vertex
// order), which is the correct, expected behaviour.
await page.waitForTimeout(200);
const parseRows = async () => {
  const rows = await page.locator('.glyph-table tbody tr').allInnerTexts();
  return rows.map((r) => {
    const cells = r.split('\t');
    return { char: cells[1], station: cells[2], anchor: cells[4] };
  });
};
const before = await parseRows();
await page.locator('button[data-flip]').first().click();
await page.waitForTimeout(400);
const after = await parseRows();
checks.flipKeepsStations = JSON.stringify(before) === JSON.stringify(after);
checks.beforeRows = before;
checks.afterRows = after;
checks.flipButtonText = await page.locator('button[data-flip]').first().innerText();
await page.screenshot({ path: resolve(outDir, 'desk-flipped.png'), fullPage: true });

// Jump to tributary scene.
await page.locator('.tab', { hasText: '支流' }).click();
await page.waitForTimeout(300);
checks.tributaryLegend = await page.locator('.legend-row').allInnerTexts();
await page.screenshot({ path: resolve(outDir, 'desk-tributary.png'), fullPage: true });

// Confluence scene: visible + legend-only.
await page.locator('.tab', { hasText: '汇流口' }).click();
await page.waitForTimeout(300);
checks.confluenceLegend = await page.locator('.legend-row').allInnerTexts();
checks.confluenceInspector = await page.locator('.inspector').innerText();
await page.screenshot({ path: resolve(outDir, 'desk-confluence.png'), fullPage: true });

// Crossing scene.
await page.locator('.tab', { hasText: '跨线' }).click();
await page.waitForTimeout(300);
checks.crossingInspector = await page.locator('.inspector').innerText();
await page.screenshot({ path: resolve(outDir, 'desk-crossing.png'), fullPage: true });

checks.consoleErrors = errors;
console.log(JSON.stringify(checks, null, 2));

await browser.close();
if (errors.length) process.exit(1);
