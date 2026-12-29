// visor-github: una sola pantalla (grilla de miniaturas del atlas) y el reproductor.
// Los assets viven en el repo `35C4_H3R0` (config.json → assetBase); la UI y la
// fuente son locales porque no cambian. Cada escena se baja al hacer clic y se
// libera al salir: nada queda guardado.

import { CANVAS, FONT } from './config.js';
import { loadConfig, loadFont, assetBase, assetUrl, clearAssetCache } from './assets.js';
import { loadUi } from './ui.js';
import { Player } from './engine.js';
import { SceneRuntime } from './runtime.js';
import { loadAtlas, drawAtlas, itemIndexAt, pageCount, atlas } from './atlas.js';

const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d');

const app = {
  mode: 'boot',
  hover: -1,
  page: 0,
  busy: null,
  player: null,
  runtime: null,
  error: '',
};

window.__app = app; // introspección para QA

function resize() {
  canvas.style.width = `${CANVAS.w}px`;
  canvas.style.height = `${CANVAS.h}px`;
}
window.addEventListener('resize', resize);

function toCanvas(ev) {
  const r = canvas.getBoundingClientRect();
  return {
    x: (ev.clientX - r.left) * (CANVAS.w / r.width),
    y: (ev.clientY - r.top) * (CANVAS.h / r.height),
  };
}

function clear() {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CANVAS.w, CANVAS.h);
}

function text(str, x, y, size, color = '#fff', align = 'left') {
  ctx.font = `${size}px ${FONT}, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function frame(now) {
  if (app.mode === 'atlas') drawAtlas(ctx, { page: app.page, hover: app.hover });
  else if (app.mode === 'boot') {
    clear();
    text('loading…', 640, 360, 22, 'rgba(255,255,255,0.6)', 'center');
  }
  if (app.busy) drawBusy(now);
  if (app.mode !== 'player') requestAnimationFrame(frame);
}

function drawBusy(now) {
  ctx.fillStyle = 'rgba(0,0,0,0.75)';
  ctx.fillRect(0, 0, CANVAS.w, CANVAS.h);
  const dots = '.'.repeat(1 + (Math.floor(now / 350) % 3));
  text(app.busy.title, 640, 330, 26, '#fff', 'center');
  text('bajando assets' + dots, 640, 368, 18, 'rgba(255,226,170,0.9)', 'center');
  const secs = ((now - app.busy.t0) / 1000).toFixed(1);
  text(`${app.busy.id}  ·  ${secs}s`, 640, 400, 14, 'rgba(255,255,255,0.45)', 'center');
}

// ------------------------------------------------------------------ escena

let loadSeq = 0;

async function openScene(item) {
  const token = ++loadSeq;
  const t0 = performance.now();
  app.busy = { id: item.id, title: item.title || item.id, t0 };
  frame(performance.now());
  try {
    const pack = await app.runtime.load(item.id, { bundle: item.bundle });
    if (token !== loadSeq) return;
    pack.title = item.title || item.id;

    const player = new Player(canvas, pack, {});
    await player.load();
    if (token !== loadSeq) return;

    // las imágenes ya están decodificadas: los PNG se pueden soltar
    window.__released = app.runtime.releaseBlobs(pack.id);

    app.busy = null;
    app.player = player;
    app.mode = 'player';
    player.onEnd = () => exitPlayer();
    player.onExit = () => exitPlayer();
    window.__timings = { id: item.id, ms: Math.round(performance.now() - t0),
      bundles: app.runtime.stats.fetched, mb: +(app.runtime.stats.bytes / 1048576).toFixed(1) };
    player.start();
    window.__ready = true;
  } catch (err) {
    app.busy = null;
    app.error = String(err.message || err);
    window.__lastError = String(err.stack || err);
    app.mode = 'atlas';
    requestAnimationFrame(frame);
  }
}

function exitPlayer() {
  if (app.player) { app.player.dispose(); app.player = null; }
  app.runtime.dispose();
  clearAssetCache();
  app.mode = 'atlas';
  app.hover = -1;
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ entrada

canvas.addEventListener('pointermove', (ev) => {
  const { x, y } = toCanvas(ev);
  if (app.mode === 'atlas') {
    app.hover = itemIndexAt(x, y, app.page);
  } else if (app.mode === 'player' && app.player) {
    app.player.handleMove(x, y);
  }
});

canvas.addEventListener('pointerdown', (ev) => {
  const { x, y } = toCanvas(ev);
  if (app.mode === 'atlas') {
    const n = pageCount();
    // primero la miniatura: con el umbral anterior (x < 120) un clic sobre la
    // primera columna (x 95..120) cambiaba de página en vez de abrir la escena
    const idx = itemIndexAt(x, y, app.page);
    if (idx >= 0) {
      const item = atlas().items[idx];
      if (item) openScene(item);
      return;
    }
    if (n > 1 && x < 70) { app.page = (app.page - 1 + n) % n; return; }
    if (n > 1 && x > 1210) { app.page = (app.page + 1) % n; return; }
    return;
  }
  if (app.mode === 'player' && app.player) {
    if (app.player.handleClick(x, y)) return;
    app.player.onPointer();
  }
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && app.mode === 'player') { exitPlayer(); ev.preventDefault(); }
  if (ev.key === 'ArrowLeft' && app.mode === 'atlas') {
    const n = pageCount();
    if (n > 1) app.page = (app.page - 1 + n) % n;
  }
  if (ev.key === 'ArrowRight' && app.mode === 'atlas') {
    const n = pageCount();
    if (n > 1) app.page = (app.page + 1) % n;
  }
});

// ------------------------------------------------------------------ arranque

async function boot() {
  resize();
  const cfg = await loadConfig();
  await loadFont();
  // la UI y la fuente son del visor; el resto (catálogos, atlas, bundles) del repo
  await loadUi(new URL('./assets/', location.href).href);

  // los bundles viven en <repo>/bundles/, los catálogos en <repo>/data/
  app.runtime = new SceneRuntime({ baseUrl: new URL('bundles/', cfg.assetBase || assetBase()).href });
  app.runtime.setCgIndexLoader(async () => {
    const r = await fetch(assetUrl('data/ccg_catalog.json'), { cache: 'no-store' });
    if (!r.ok) return {};
    const j = await r.json();
    // el índice grupo->bundle no viene en ccg_catalog; se arma con los groups
    const idx = {};
    for (const it of j.items || []) {
      for (const g of it.groups || []) {
        const parts = g.replace('bundle_eventimage_', '').split('_');
        if (parts.length >= 2) idx[(parts[0].slice(-8) + '_' + parts[1]).toLowerCase()] = g;
      }
    }
    return idx;
  });

  try {
    await loadAtlas();
  } catch (err) {
    app.error = String(err.message || err);
    console.error(err);
  }

  app.mode = 'atlas';
  requestAnimationFrame(frame);

  const q = new URLSearchParams(location.search);
  if (q.has('page')) app.page = Number(q.get('page')) || 0;
  if (q.get('play')) {
    const id = q.get('play');
    const item = (atlas()?.items || []).find((i) => i.id === id);
    if (item) openScene(item);
  }
}

boot();