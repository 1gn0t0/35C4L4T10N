// Decodificador Crunch (Unity) sobre WASM. Carga diferida: el módulo sólo se
// instancia cuando aparece una textura con formato 29/65.
//
// Artefactos: visor/vendor/crunch/ucrn.{mjs,wasm} (37 KB), generados por
// tools/build_crunch_wasm.cmd. Probado Δ0 contra UnityPy en 3 CG.

let modulePromise = null;

/** Carga e inicializa el módulo (idempotente). */
export function loadCrn() {
  if (!modulePromise) {
    modulePromise = import('../vendor/crunch/ucrn.mjs')
      .then((m) => m.default())
      .catch((e) => {
        modulePromise = null; // permite reintentar si fue un 404 transitorio
        throw e;
      });
  }
  return modulePromise;
}

const CRN_DXT1 = 0;
const CRN_DXT5 = 2;

/**
 * Decodifica un stream CRN a bloques DXT.
 * @param {Uint8Array} bytes
 * @returns {Promise<{dxt: Uint8Array, width: number, height: number, format: number, ms: number}>}
 */
export async function decodeCrn(bytes) {
  const t0 = performance.now();
  const mod = await loadCrn();
  const src = mod._malloc(bytes.length);
  let dst = 0;
  try {
    mod.HEAPU8.set(bytes, src);
    const width = mod._ucrn_get_width(src, bytes.length);
    const height = mod._ucrn_get_height(src, bytes.length);
    const format = mod._ucrn_get_format(src, bytes.length);
    if (!width || !height) throw new Error('CRN inválido');
    const size = mod._ucrn_uncompressed_size(src, bytes.length, 0);
    dst = mod._malloc(size);
    if (!mod._ucrn_decompress(src, bytes.length, dst, size, 0)) {
      throw new Error('CRN: falló la descompresión');
    }
    const dxt = mod.HEAPU8.slice(dst, dst + size);
    return {
      dxt,
      width,
      height,
      format: format === CRN_DXT1 ? 10 : format === CRN_DXT5 ? 12 : 0,
      ms: performance.now() - t0,
    };
  } finally {
    mod._free(src);
    if (dst) mod._free(dst);
  }
}

/** ¿Este formato de Unity viene comprimido con Crunch? */
export function isCrunched(format) {
  return format === 29 || format === 31 || format === 65 || format === 66;
  // 29 DXT5Crunched · 31 DXT1Crunched · 65 ETC2_RGBA8Crunched · 66 ETC2_RGB4Crunched
}