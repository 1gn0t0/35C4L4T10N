// UI del ADV reconstruida con los sprites y los rects del prefab original.

import { FONT } from './config.js';

const SPRITES = {};
// da_keywait: 21 frames a 30 fps, la parte sube y baja ±5 px (Position.y de la TableValue)
const KEYWAIT_FRAMES = 21;
const KEYWAIT_Y = [5.0, 4.26, 3.28, 2.19, 1.13, -0.03, -1.13, -2.19, -3.28, -4.26, -5.0,
  -1.13, 0.03, 1.13, 5.0];
// glifo inline `<sprite=N>`: 33x33 según el TMP_SpriteAsset del diálogo
const SPRITE_GLYPH = 33;
let UI = null;
let BASE = null;

function loadSprite(name, rel) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { SPRITES[name] = img; resolve(img); };
    img.onerror = () => resolve(null);
    img.src = new URL(rel, BASE).href;
  });
}

export async function loadUi(baseUrl) {
  const url = new URL('ui/ui.json', baseUrl).href;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`ui.json: HTTP ${r.status}`);
  UI = await r.json();
  BASE = baseUrl;
  // los 4 wipes (1280x720, ~230 KB c/u) se cargan recién cuando una escena los usa
  const loads = Object.entries(UI.sprites)
    .filter(([name]) => !name.startsWith('wipe_'))
    .map(([name, rel]) => loadSprite(name, rel));
  await Promise.all(loads);
  return UI;
}

export const ui = () => UI;
export const sprite = (name) => SPRITES[name];
export async function ensureSprite(name) {
  if (SPRITES[name]) return SPRITES[name];
  const rel = UI && UI.sprites[name];
  return rel ? loadSprite(name, rel) : null;
}

function rect(path) {
  const parts = path.split('.');
  let cur = UI.nodes;
  let n = null;
  for (const p of parts) {
    n = cur ? cur[p] : null;
    if (!n) return null;
    cur = n.children || {};
  }
  return n.rect;
}

function draw(ctx, name, r, alpha = 1) {
  const img = SPRITES[name];
  if (!img || !r) return;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, r[0], r[1], r[2], r[3]);
  ctx.globalAlpha = 1;
}

// ------------------------------------------------------------------ mensaje

export function drawMessage(ctx, st) {
  const talk = st.type !== 'Message';
  const base = talk ? rect('MessageWindow') : rect('DoWritingWindow');
  if (!base) return;
  const dx = st.shift || 0;
  const win = rect(talk ? 'MessageWindow.window' : 'DoWritingWindow.window');
  const bgName = talk ? 'message_01' : 'message_00';
  const bg = SPRITES[bgName];
  if (!bg) return;

  const a = st.alpha * (st.opacity ?? 1);
  ctx.globalAlpha = a;
  if (talk) {
    ctx.drawImage(bg, win[0] + dx, win[1], win[2], win[3]);
    draw(ctx, 'message_decoration_L', shiftRect(rect('MessageWindow.window.decorationL'), dx), a);
    draw(ctx, 'message_decoration_R', shiftRect(rect('MessageWindow.window.decorationR'), dx), a);
  } else {
    // variante de narración: sprite más chato, apoyado en el borde inferior
    const h = Math.round(bg.height * (win[2] / bg.width));
    ctx.drawImage(bg, win[0] + dx, win[1] + win[3] - h, win[2], h);
  }
  ctx.globalAlpha = 1;

  // nombre
  if (talk && st.name) {
    const nr = rect('MessageWindow.TextName');
    ctx.font = `24px ${FONT}, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = a;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(st.name, nr[0] + dx + 6, nr[1] + nr[3] / 2 + 1);
  }

  // texto
  const tr = rect('MessageWindow.TextMessage');
  ctx.font = `27px ${FONT}, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.globalAlpha = a;
  ctx.fillStyle = talk ? '#2b1b2b' : '#ffffff';
  const lines = st.lines || [];
  // El TMP del diálogo tiene asignado `message_mark_white` (texto oscuro) y el
  // de narración `message_mark_black` (texto blanco). Se sigue ese mapeo.
  const markPrefix = talk ? 'message_mark_white_' : 'message_mark_black_';
  // La fuente del juego trae métricas verticales raras (asc 7,8 / desc 33,2 a
  // 27 px): la tinta del kana ocupa 26 px desde el top del renglón. Se alinea el
  // glifo a esa línea de base en vez de usar fontBoundingBoxAscent.
  const inkBottom = 26;
  lines.forEach((line, i) => {
    const top = tr[1] - 1 + i * 35;
    let x = tr[0] + dx + 4;
    let run = '';
    const flush = () => {
      if (!run) return;
      ctx.fillText(run, x, top);
      x += ctx.measureText(run).width;
      run = '';
    };
    for (const seg of (typeof line === 'string' ? [{ ch: line }] : line)) {
      if (seg.sprite === undefined) {
        run += seg.ch;
        continue;
      }
      flush();
      const img = SPRITES[`${markPrefix}${seg.sprite & 1}`];
      if (img) {
        const y = top + inkBottom - SPRITE_GLYPH;
        ctx.drawImage(img, x, y, SPRITE_GLYPH, SPRITE_GLYPH);
      }
      x += SPRITE_GLYPH;
    }
    flush();
  });

  // indicador de avance: da_keywait (SS6, 21 frames @30 fps, bob de ±5 px)
  if (st.waiting) {
    const kr = rect('MessageWindow.KeyWait');
    const img = SPRITES.keywait;
    if (img) {
      const f = Math.floor(performance.now() / (1000 / 30)) % KEYWAIT_FRAMES;
      const y = KEYWAIT_Y[Math.min(f, KEYWAIT_Y.length - 1)];
      ctx.globalAlpha = a;
      ctx.drawImage(img, kr[0] + dx + (kr[2] - img.width) / 2,
        kr[1] + y + (kr[3] - img.height) / 2, img.width, img.height);
      ctx.globalAlpha = 1;
    }
  }
}

function shiftRect(r, dx) {
  return r ? [r[0] + dx, r[1], r[2], r[3]] : r;
}

// ------------------------------------------------------------------ cartel de lugar

export function drawPlace(ctx, text, alpha) {
  if (!text || alpha <= 0) return;
  const r = rect('Place');
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `34px ${FONT}, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.75)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, r[0] + r[2] / 2, r[1] + r[3] / 2 + 2);
  ctx.restore();
}

// ------------------------------------------------------------------ menú lateral

export const MENU_ITEMS = [
  { id: 'option', icon: 'icon_option' },
  { id: 'sceneskip', icon: 'icon_sceneskip' },
  { id: 'skip', icon: 'icon_skip' },
  { id: 'auto', icon: 'icon_auto' },
  { id: 'erase', icon: 'icon_erase' },
  { id: 'log', icon: 'icon_log' },
];

export function menuItemRect(index, openX) {
  const base = rect('ADVMenu.MainMenuItemManager.Option');
  if (!base) return null;
  return [openX + 14, base[1] + index * 66, base[2], base[3]];
}

export function hamburgerRect(open = 0) {
  const r = rect('ADVMenu.MainMenuButton');
  // el botón es hijo de la franja (MainMenuControl mueve el panel): viaja con ella
  return r ? [r[0] - 179 * open, r[1], r[2], r[3]] : r;
}

export function drawMenu(ctx, st) {
  const openX = 1280 - 179 * st.open;
  const strip = SPRITES.menu_base;
  if (strip && st.open > 0) {
    ctx.globalAlpha = 0.98;
    ctx.drawImage(strip, openX, 0, 179, 720);
    ctx.globalAlpha = 1;
  }
  MENU_ITEMS.forEach((item, i) => {
    const r = menuItemRect(i, openX);
    const active = (item.id === 'auto' && st.auto) || (item.id === 'skip' && st.skip);
    const hover = st.hover === item.id;
    const frame = hover ? 'button_menu_small_select' : (active ? 'button_menu_small_on' : 'button_menu_small_default');
    draw(ctx, frame, r, Math.min(1, st.open * 2));
    const icon = SPRITES[item.icon];
    if (icon) {
      ctx.globalAlpha = Math.min(1, st.open * 2);
      ctx.drawImage(icon, r[0] + (r[2] - icon.width) / 2, r[1] + (r[3] - icon.height) / 2);
      ctx.globalAlpha = 1;
    }
  });
  // botón hamburguesa
  const hb = hamburgerRect(st.open);
  draw(ctx, st.hover === 'menu' ? 'button_menu_on' : 'button_menu_default', hb, 0.92);
}

// ------------------------------------------------------------------ marcas de modo
// AdvPlayer.AutoMark / SkipMark: se activan con SetAutoMode / SetSkipMode.
// `ima_auto` (64x128) trae dos fotogramas: arriba el play rosa (auto) y abajo
// el doble triángulo azul (skip). En la captura 0024 el círculo mide 53 px y su
// esquina está en (1105, 635).
const MARK_RECT = [1104, 634, 54, 54];

export function drawMarks(ctx, st) {
  const name = st.skip ? 'skip_mark' : (st.auto ? 'auto_mark' : null);
  if (!name) return;
  const img = SPRITES[name];
  if (!img) return;
  ctx.globalAlpha = 0.95;
  ctx.drawImage(img, MARK_RECT[0], MARK_RECT[1], MARK_RECT[2], MARK_RECT[3]);
  ctx.globalAlpha = 1;
  if (st.auto) drawAutoDots(ctx);
}

// Tres bolitas girando sobre el triángulo. En el original es una animación SS6
// de da_auto (loop); sin el runtime de SpriteStudio se reproduce el ciclo con
// la geometría medida en la captura 0024: bolitas de 5/4/3 px y órbita de 15 px.
const DOT_COLOR = '#ff3b78';
const DOT_LOOP_MS = 1200;
const DOT_ORBIT = 12;

function drawAutoDots(ctx) {
  const t = (performance.now() % DOT_LOOP_MS) / DOT_LOOP_MS;
  const cx = MARK_RECT[0] + MARK_RECT[2] / 2;
  const cy = MARK_RECT[1] + MARK_RECT[3] / 2;
  for (let i = 0; i < 3; i++) {
    const ang = -Math.PI * 0.6 + (t + i / 3) * Math.PI * 2;
    const r = 2.4 - i * 0.55;
    ctx.globalAlpha = 0.92 - i * 0.16;
    ctx.fillStyle = DOT_COLOR;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ang) * DOT_ORBIT, cy + Math.sin(ang) * DOT_ORBIT, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ------------------------------------------------------------------ backlog

export function drawLog(ctx, st) {
  const bg = SPRITES.log_background;
  if (bg) ctx.drawImage(bg, 0, 0, 1280, 720);
  ctx.fillStyle = 'rgba(30,20,35,0.55)';
  ctx.fillRect(0, 0, 1280, 720);

  ctx.font = `22px ${FONT}, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const x = 120;
  let y = 96 - st.scroll;
  for (const entry of st.entries) {
    if (y > -40 && y < 700) {
      if (entry.name) {
        ctx.fillStyle = '#f7b8d8';
        ctx.fillText(entry.name, x, y);
        y += 26;
      }
      ctx.fillStyle = '#ffffff';
      for (const line of entry.lines) {
        if (y > -40 && y < 700) ctx.fillText(line, x, y);
        y += 30;
      }
      y += 14;
    } else {
      y += (entry.name ? 26 : 0) + entry.lines.length * 30 + 14;
    }
  }

  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = `18px ${FONT}, sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText('クリックで閉じる', 1200, 690);
}