// Carga de assets: config, manifiesto, imágenes y audio con caché.

const DEFAULT_CONFIG = { assetBase: './assets/' };

let cfg = DEFAULT_CONFIG;
let base = new URL(DEFAULT_CONFIG.assetBase, document.baseURI);
const images = new Map();
const audios = new Map();

export async function loadConfig() {
  try {
    const r = await fetch('config.json', { cache: 'no-store' });
    if (r.ok) cfg = { ...DEFAULT_CONFIG, ...(await r.json()) };
  } catch (_) { /* config opcional */ }
  base = new URL(cfg.assetBase, document.baseURI);
  if (!base.pathname.endsWith('/')) base = new URL(base.pathname + '/', base);
  return cfg;
}

export function assetUrl(rel) {
  if (/^(blob:|data:|https?:)/.test(rel)) return rel; // assets armados en memoria
  return new URL(rel, base).href;
}

export function packUrl(rel) {
  return new URL(rel, base).href;
}

export function assetBase() {
  return base.href;
}

export function loadImage(rel) {
  if (!rel) return Promise.resolve(null);
  if (images.has(rel)) return images.get(rel);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`imagen no encontrada: ${rel}`));
    img.src = assetUrl(rel);
  });
  images.set(rel, p);
  return p;
}

// Precarga un grupo de rutas sin bloquear si alguna falla.
export async function preload(rels) {
  await Promise.allSettled([...new Set(rels.filter(Boolean))].map(loadImage));
}

export function audio(rel) {
  if (!rel) return null;
  if (audios.has(rel)) return audios.get(rel);
  const a = new Audio();
  a.src = assetUrl(rel);
  a.preload = 'auto';
  audios.set(rel, a);
  return a;
}

// Elemento nuevo por reproducción: permite solapar SE sin cortar el anterior.
export function playOneShot(rel, volume = 1) {
  if (!rel) return null;
  const a = new Audio(assetUrl(rel));
  a.volume = volume;
  a.play().catch(() => {});
  return a;
}

/**
 * Vacía las cachés del módulo (imágenes y audio). Necesario al salir de una
 * escena: las entradas apuntan a blob URLs que ya se revocaron y, si quedan,
 * retienen los bitmaps decodificados de escenas viejas.
 */
export function clearAssetCache() {
  images.clear();
  audios.clear();
}

export async function loadFont() {
  if (!document.fonts) return;
  try {
    await document.fonts.load(`30px ${'DFUD'}`);
    await document.fonts.ready;
  } catch (_) { /* si falla, se usa la de sistema */ }
}