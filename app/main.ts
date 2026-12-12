/**
 * River typesetting desk (front end).
 *
 * Loads the acceptance corpus, renders with real glyph outlines, and exposes:
 *  - one-click reversal of a river's vertex order (Ctrl/⌘-click or button),
 *  - the native glyph query for the selected label (segments, arcs, anchors,
 *    print height, blocked name),
 *  - a legend listing verified-visible vs legend-only names,
 *  - drag-to-river with a compatibility probe before a cached placement is
 *    reused.
 */
import glyphAssetJson from '../src/generated/glyphs.json?raw';
import fixturesJson from '../src/generated/fixtures.json?raw';
import { GlyphSet } from '../src/engine/glyph-set.ts';
import { RiverLine } from '../src/engine/polyline.ts';
import { buildScene, type LabelSpec } from '../src/engine/placement.ts';
import { evaluateScene, nativeQuery } from '../src/engine/evaluate.ts';
import { readingStart, readingEnd } from '../src/engine/reading.ts';
import { drawScene, pickLabel } from './render.ts';
import './style.css';

const glyphs = GlyphSet.parse(glyphAssetJson);

interface FixtureScene {
  id: string;
  title: string;
  kind: 'river' | 'tributary' | 'confluence' | 'crossing';
  viewport: { width: number; height: number };
  rivers: Array<{ id: string; name: string; points: number[] }>;
  labels: Array<LabelSpec & { id: string }>;
  expected: Record<string, { sign: 1 | -1; printHeightPx: number; glyphs: unknown[] }>;
  reversed: Record<string, number[]>;
  notes?: string[];
}

const fixtures = JSON.parse(fixturesJson) as { scenes: FixtureScene[] };

interface AppState {
  sceneIndex: number;
  /** River id -> whether its vertex order is currently reversed. */
  flipped: Map<string, boolean>;
  selectedLabelId: string | null;
  hoverLabelId: string | null;
  showQuads: boolean;
  showGhosts: boolean;
  drag: null | { labelId: string; fromRiverId: string; x: number; y: number };
}

const state: AppState = {
  sceneIndex: 0,
  flipped: new Map(),
  selectedLabelId: null,
  hoverLabelId: null,
  showQuads: true,
  showGhosts: true,
  drag: null,
};

const app = document.getElementById('app')!;
app.innerHTML = `
  <header class="bar">
    <div class="brand">沿河排字台 <span>River Typesetting Desk</span></div>
    <div class="tabs" id="tabs"></div>
  </header>
  <main class="layout">
    <aside class="side" id="side"></aside>
    <section class="stage">
      <canvas id="canvas"></canvas>
      <div class="hint" id="hint"></div>
    </section>
    <aside class="inspector" id="inspector"></aside>
  </main>
`;

const tabsEl = document.getElementById('tabs')!;
const sideEl = document.getElementById('side')!;
const inspectorEl = document.getElementById('inspector')!;
const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const hintEl = document.getElementById('hint')!;
const ctx = canvas.getContext('2d')!;

const GROUPS: Array<{ label: string; match: (s: FixtureScene) => boolean }> = [
  { label: '40 段样本', match: (s) => s.kind === 'river' },
  { label: '支流', match: (s) => s.kind === 'tributary' },
  { label: '汇流口', match: (s) => s.kind === 'confluence' },
  { label: '跨线', match: (s) => s.kind === 'crossing' },
];

function currentScene(): FixtureScene {
  return fixtures.scenes[state.sceneIndex];
}

function activeRivers(scene: FixtureScene) {
  return scene.rivers.map((r) => {
    const isFlipped = state.flipped.get(r.id) ?? false;
    return { id: r.id, name: r.name, points: isFlipped ? scene.reversed[r.id] : r.points };
  });
}

function layout() {
  const scene = currentScene();
  const rivers = activeRivers(scene).map((r) => ({
    id: r.id,
    name: r.name,
    points: r.points,
  }));
  const built = buildScene(rivers, scene.labels);
  return evaluateScene(built, glyphs);
}

function resize() {
  const scene = currentScene();
  const stage = canvas.parentElement!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.min(scene.viewport.width, stage.clientWidth - 24);
  const h = Math.max(360, Math.min(scene.viewport.height, window.innerHeight - 140));
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  return { w, h, dpr };
}

function draw() {
  const { w, h, dpr } = resize();
  const result = layout();
  const scaleX = w / currentScene().viewport.width;
  const view = {
    width: currentScene().viewport.width,
    height: currentScene().viewport.height,
    dpr,
  };
  // Fit the authored viewport into the stage, keeping world coordinates intact
  // for hit-testing: we simply scale the whole context.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  const s = Math.min(w / view.width, h / view.height);
  ctx.scale(s, s);
  drawScene(ctx, result, glyphs, view, {
    showQuads: state.showQuads,
    showGhosts: state.showGhosts,
    selectedLabelId: state.selectedLabelId,
    hoverLabelId: state.hoverLabelId,
  });
  ctx.restore();
  void scaleX;
  renderSide(result);
  renderInspector(result);
}

function renderTabs() {
  tabsEl.innerHTML = GROUPS.map((g, gi) => {
    const first = fixtures.scenes.findIndex(g.match);
    const scenes = fixtures.scenes.filter(g.match);
    const active = g.match(currentScene());
    return `<button class="tab ${active ? 'active' : ''}" data-jump="${first}" data-group="${gi}">
      ${g.label}<b>${scenes.length}</b>
    </button>`;
  }).join('');
}

function renderSide(result: ReturnType<typeof layout>) {
  const scene = currentScene();
  const riverRows = scene.rivers
    .map((r) => {
      const flipped = state.flipped.get(r.id) ?? false;
      const line = new RiverLine(r.id, r.name, activeRivers(scene).find((x) => x.id === r.id)!.points);
      const start = readingStart(line);
      const end = readingEnd(line);
      return `<div class="river-row">
        <div class="river-name">${r.name}</div>
        <div class="river-meta">${line.pointCount} 点 · ${line.length.toFixed(0)}px ·
          阅读 →( ${start.x.toFixed(0)},${start.y.toFixed(0)} )</div>
        <button class="flip ${flipped ? 'on' : ''}" data-flip="${r.id}">
          ${flipped ? '已反序（点击还原）' : '一键翻转录入顺序'}
        </button>
      </div>`;
    })
    .join('');

  const legend = result.labels
    .map((p) => {
      const q = nativeQuery(result, p.labelId)!;
      const kind = p.visible ? (p.blockedBy ? 'warn' : 'ok') : 'off';
      return `<div class="legend-row ${kind}" data-label="${p.labelId}">
        <span class="dot"></span>
        <span class="name">${p.text}</span>
        <span class="tag">${p.visible ? (p.blockedBy ? '必显·压线' : '已排') : '仅图例'}</span>
        <span class="size">${q.printHeightPx.toFixed(1)}px</span>
      </div>`;
    })
    .join('');

  sideEl.innerHTML = `
    <div class="panel">
      <div class="panel-title">河线</div>
      ${riverRows}
    </div>
    <div class="panel">
      <div class="panel-title">图例</div>
      ${legend}
    </div>
    <div class="panel">
      <div class="panel-title">显示</div>
      <label><input type="checkbox" id="tq" ${state.showQuads ? 'checked' : ''}> 字框与锚点</label>
      <label><input type="checkbox" id="tg" ${state.showGhosts ? 'checked' : ''}> 被挡名位置</label>
    </div>
    ${scene.notes ? `<div class="note">${scene.notes.join(' · ')}</div>` : ''}
  `;
}

function renderInspector(result: ReturnType<typeof layout>) {
  const labelId = state.selectedLabelId ?? result.labels[0]?.labelId;
  if (!labelId) {
    inspectorEl.innerHTML = '<div class="panel"><div class="panel-title">原生查询</div><p class="muted">点击任一文字查看逐字弧段与锚点</p></div>';
    return;
  }
  const q = nativeQuery(result, labelId);
  if (!q) return;
  const glyphRows = q.glyphs
    .map(
      (g) => `<tr class="${g.visible ? '' : 'off'}">
        <td>${g.index}</td><td class="ch">${g.char}</td>
        <td>${g.stationFrom.toFixed(2)}–${g.stationTo.toFixed(2)}</td>
        <td>${g.arcFrom.toFixed(2)}–${g.arcTo.toFixed(2)}</td>
        <td>${g.anchor.x.toFixed(2)}, ${g.anchor.y.toFixed(2)}</td>
        <td>${g.rotationDeg.toFixed(1)}°</td>
        <td>${g.baselineDeviationPx.toFixed(3)}</td>
        <td>${g.spans.map((s) => `#${s.segment}`).join(' ')}</td>
      </tr>`,
    )
    .join('');
  inspectorEl.innerHTML = `
    <div class="panel">
      <div class="panel-title">原生排字查询</div>
      <div class="kv"><span>标签</span><b>${q.text}</b></div>
      <div class="kv"><span>状态</span><b class="${q.visible ? 'ok' : 'bad'}">${q.visible ? '可印' : '被挡'}</b></div>
      <div class="kv"><span>可印字高</span><b>${q.printHeightPx.toFixed(2)}px</b></div>
      <div class="kv"><span>请求字高</span><b>${q.requestedSizePx}px</b></div>
      <div class="kv"><span>阅读符号</span><b>${q.sign > 0 ? '正向' : '反序录入·阅读不变'}</b></div>
      ${q.blockedBy ? `<div class="kv"><span>被谁挡</span><b class="bad">${q.blockedBy}</b></div>` : ''}
      <table class="glyph-table">
        <thead><tr><th>#</th><th>字</th><th>字位(弧段)</th><th>几何弧</th><th>锚点</th><th>转角</th><th>基线偏差</th><th>覆盖段</th></tr></thead>
        <tbody>${glyphRows}</tbody>
      </table>
    </div>
    <div class="panel">
      <div class="panel-title">被挡名位置</div>
      ${result.labels
        .filter((p) => !p.visible)
        .map((p) => `<div class="kv"><span>${p.text}</span><b>(${p.center.x.toFixed(0)}, ${p.center.y.toFixed(0)}) · ${p.blockedReason}</b></div>`)
        .join('') || '<p class="muted">当前场景无被挡名</p>'}
    </div>
  `;
}

/* ---------------- interaction ---------------- */

function worldFromEvent(ev: PointerEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const scene = currentScene();
  const s = Math.min(rect.width / scene.viewport.width, rect.height / scene.viewport.height);
  return { x: (ev.clientX - rect.left) / s, y: (ev.clientY - rect.top) / s };
}

canvas.addEventListener('pointermove', (ev) => {
  const result = layout();
  const { x, y } = worldFromEvent(ev);
  const hit = pickLabel(result, x, y, 18);
  const nextHover = hit?.labelId ?? null;
  if (nextHover !== state.hoverLabelId) {
    state.hoverLabelId = nextHover;
    draw();
  }
  if (state.drag) {
    state.drag.x = x;
    state.drag.y = y;
    showDragHint(result, x, y);
  }
});

canvas.addEventListener('pointerdown', (ev) => {
  const result = layout();
  const { x, y } = worldFromEvent(ev);
  const hit = pickLabel(result, x, y, 18);
  if (!hit) return;
  if (ev.ctrlKey || ev.metaKey) {
    toggleFlip(hit.riverId);
    return;
  }
  state.selectedLabelId = hit.labelId;
  state.drag = { labelId: hit.labelId, fromRiverId: hit.riverId, x, y };
  canvas.setPointerCapture(ev.pointerId);
  draw();
});

canvas.addEventListener('pointerup', (ev) => {
  if (!state.drag) return;
  const result = layout();
  const { x, y } = worldFromEvent(ev);
  // Find the river under the drop point and probe placement reuse.
  let best: { id: string; d: number } | null = null;
  for (const river of result.scene.rivers) {
    const near = river.line.nearest(x, y);
    if (!best || near.dist < best.d) best = { id: river.id, d: near.dist };
  }
  if (best && best.d < 30 && best.id !== state.drag.fromRiverId) {
    showReuseHint(state.drag.labelId, best.id, best.d);
  } else {
    hintEl.textContent = '';
  }
  state.drag = null;
  draw();
  void ev;
});

function toggleFlip(riverId: string) {
  state.flipped.set(riverId, !(state.flipped.get(riverId) ?? false));
  draw();
}

function showDragHint(result: ReturnType<typeof layout>, x: number, y: number) {
  const near = result.scene.rivers
    .map((r) => ({ id: r.id, d: r.line.nearest(x, y).dist }))
    .sort((a, b) => a.d - b.d)[0];
  hintEl.textContent = near ? `拖至 ${near.id}（${near.d.toFixed(0)}px）` : '';
}

function showReuseHint(labelId: string, targetRiverId: string, dist: number) {
  const scene = currentScene();
  const label = scene.labels.find((l) => l.id === labelId);
  if (!label) return;
  const target = activeRivers(scene).find((r) => r.id === targetRiverId);
  if (!target) return;
  const line = new RiverLine(target.id, target.name, target.points);
  const total = Array.from(label.text).reduce((a, ch) => a + glyphs.get(ch).advance * label.sizePx, 0);
  const fits = total <= line.length && label.startStation + total <= line.length;
  hintEl.textContent = fits
    ? `落至 ${targetRiverId}：摆位相容，可复用（${total.toFixed(0)}px 文字）`
    : `落至 ${targetRiverId}：河线过短，须重新排字`;
  void dist;
}

tabsEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest('button[data-jump]');
  if (!btn) return;
  state.sceneIndex = Number((btn as HTMLElement).dataset.jump);
  state.flipped.clear();
  state.selectedLabelId = null;
  renderTabs();
  draw();
});

sideEl.addEventListener('click', (ev) => {
  const flip = (ev.target as HTMLElement).closest('button[data-flip]');
  if (flip) {
    toggleFlip((flip as HTMLElement).dataset.flip!);
    return;
  }
  const row = (ev.target as HTMLElement).closest('[data-label]');
  if (row) {
    state.selectedLabelId = (row as HTMLElement).dataset.label!;
    draw();
  }
});

sideEl.addEventListener('change', (ev) => {
  const t = ev.target as HTMLInputElement;
  if (t.id === 'tq') state.showQuads = t.checked;
  if (t.id === 'tg') state.showGhosts = t.checked;
  draw();
});

window.addEventListener('resize', draw);
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowRight') {
    state.sceneIndex = Math.min(fixtures.scenes.length - 1, state.sceneIndex + 1);
    state.flipped.clear();
    renderTabs();
    draw();
  } else if (ev.key === 'ArrowLeft') {
    state.sceneIndex = Math.max(0, state.sceneIndex - 1);
    state.flipped.clear();
    renderTabs();
    draw();
  } else if (ev.key === 'r' || ev.key === 'R') {
    const id = state.selectedLabelId
      ? layout().byId.get(state.selectedLabelId)?.riverId
      : currentScene().rivers[0].id;
    if (id) toggleFlip(id);
  }
});

renderTabs();
draw();
