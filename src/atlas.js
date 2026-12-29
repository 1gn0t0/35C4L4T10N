// Pantalla de miniaturas: un atlas (2 páginas de 4096) + coordenadas en thumbs.json.
// Todo sale del repo de assets, así que el visor no guarda nada que cambie.

import { FONT } from './config.js';
import { assetUrl } from './assets.js';

const COLS = 4;
// 3 filas, no 4: con 4 la última fila caía en y=678..822 sobre un canvas de 720
// (102 px fuera) y su título se superponía con la paginación de y=706.
const ROWS = 3;
const PER_PAGE = COLS * ROWS;
const CELL = { w: 256, h: 144, gapX: 22, gapY: 22 };
const TOP = 132;

let data = null;
const pages = []; // imágenes del atlas ya cargadas

export async function loadAtlas() {
  const r = await fetch(assetUrl('data/thumbs.json'), { cache: 'no-store' });
  if (!r.ok) throw new Error(`thumbs.json: HTTP ${r.status}`);
  data = await r.json();

  const n = data.pages || 1;
  const imgs = await Promise.all(
    Array.from({ length: n }, (_, i) => new Promise((resolve) => {
      const im = new Image();
      im.crossOrigin = 'anonymous'; // raw.githubusercontent manda CORS: evita canvas tainted
      im.onload = () => resolve(im);
      im.onerror = () => resolve(null);
      im.src = assetUrl(`data/atlas-${i}.webp`);
    })),
  );
  pages.length = 0;
  pages.push(...imgs);
  const ok = pages.filter(Boolean).length;
  console.log(`atlas: ${ok}/${n} páginas, ${data.count} miniaturas`);
  return data;
}

export const atlas = () => data;
export const atlasPages = () => pages;

export function gridRect(i, page) {
  const idx = i % PER_PAGE;
  const col = idx % COLS;
  const row = Math.floor(idx / COLS);
  const totalW = COLS * CELL.w + (COLS - 1) * CELL.gapX;
  const x = (1280 - totalW) / 2 + col * (CELL.w + CELL.gapX);
  const y = TOP + row * (CELL.h + CELL.gapY + 16);
  return [x, y, CELL.w, CELL.h];
}

export function itemIndexAt(x, y, page) {
  if (!data) return -1;
  for (let i = 0; i < PER_PAGE; i++) {
    const [rx, ry, rw, rh] = gridRect(i, page);
    if (x >= rx && x <= rx + rw && y >= ry && y <= ry + rh + 16) {
      const g = page * PER_PAGE + i;
      return g < data.items.length ? g : -1;
    }
  }
  return -1;
}

export const pageCount = () => (data ? Math.ceil(data.items.length / PER_PAGE) : 0);

export function drawAtlas(ctx, st) {
  ctx.fillStyle = '#0b070d';
  ctx.fillRect(0, 0, 1280, 720);

  ctx.font = `34px ${FONT}, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('カスタマー CG', 120, 84);
  ctx.font = `16px ${FONT}, sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillText(
    data ? `${data.count} シーン · char_*_4 / char_*_5` : 'cargando…',
    120, 110,
  );

  if (!data) return;

  const page = st.page || 0;
  for (let i = page * PER_PAGE; i < Math.min((page + 1) * PER_PAGE, data.items.length); i++) {
    const it = data.items[i];
    const [x, y, w, h] = gridRect(i, page);
    const hover = st.hover === i;

    ctx.fillStyle = hover ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.04)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = hover ? 'rgba(255,226,170,0.95)' : 'rgba(255,255,255,0.30)';
    ctx.lineWidth = hover ? 2 : 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    const img = pages[it.atlas];
    if (img) ctx.drawImage(img, it.x, it.y, it.w, it.h, x + 2, y + 2, w - 4, h - 4);

    ctx.font = `16px ${FONT}, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillStyle = hover ? '#ffe2aa' : '#ffffff';
    ctx.fillText(it.title, x + 2, y + h + 15);
  }

  // paginación
  const n = pageCount();
  if (n > 1) {
    ctx.font = `18px ${FONT}, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillText(`${page + 1} / ${n}`, 640, 706);
    // fuera de la grilla (x 95..1185): si no, el glifo roza la primera columna
    ctx.font = `22px ${FONT}, sans-serif`;
    ctx.fillText('◀', 48, 386);
    ctx.fillText('▶', 1232, 386);
  }
}