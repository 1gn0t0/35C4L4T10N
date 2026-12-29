// Decodificadores DXT/BC → RGBA8. Solo lo que usan los bundles del juego:
//   DXT1 (BC1) — fondos 1280x720 sin alfa
//   DXT5 (BC3) — stands con alfa
// Layout DXT: bloques de 4x4 px, en orden de filas de bloque, sin padding.
// Ojo: los índices son de 32/48 bits; en JS los shifts binarios truncan a 32,
// por eso se arman con multiplicaciones y se dividen por potencias de 2.

const B32 = [1, 256, 65536, 16777216];
const A8 = [1, 256, 65536, 16777216, 4294967296, 1099511627776];

function rgb565(c) {
  const r = (c >> 11) & 0x1f, g = (c >> 5) & 0x3f, b = c & 0x1f;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

/** DXT1 (BC1). `src` = bytes, `w`/`h` en píxeles. Devuelve Uint8Array RGBA. */
export function decodeDXT1(src, w, h) {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const c0 = src[p] | (src[p + 1] << 8);
      const c1 = src[p + 2] | (src[p + 3] << 8);
      const bits = src[p + 4] * B32[0] + src[p + 5] * B32[1] + src[p + 6] * B32[2] + src[p + 7] * B32[3];
      p += 8;

      const a = rgb565(c0);
      const b = rgb565(c1);
      const pal = new Uint8Array(16);
      pal[0] = a[0]; pal[1] = a[1]; pal[2] = a[2]; pal[3] = 255;
      pal[4] = b[0]; pal[5] = b[1]; pal[6] = b[2]; pal[7] = 255;
      if (c0 > c1) {
        pal[8] = (2 * a[0] + b[0]) / 3 | 0; pal[9] = (2 * a[1] + b[1]) / 3 | 0; pal[10] = (2 * a[2] + b[2]) / 3 | 0; pal[11] = 255;
        pal[12] = (a[0] + 2 * b[0]) / 3 | 0; pal[13] = (a[1] + 2 * b[1]) / 3 | 0; pal[14] = (a[2] + 2 * b[2]) / 3 | 0; pal[15] = 255;
      } else {
        pal[8] = (a[0] + b[0]) / 2 | 0; pal[9] = (a[1] + b[1]) / 2 | 0; pal[10] = (a[2] + b[2]) / 2 | 0; pal[11] = 255;
        pal[12] = 0; pal[13] = 0; pal[14] = 0; pal[15] = 0;
      }
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= h) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= w) continue;
          const k = py * 4 + px;
          const idx = Math.floor(bits / Math.pow(4, k)) & 3;
          const o = (y * w + x) * 4;
          out[o] = pal[idx * 4]; out[o + 1] = pal[idx * 4 + 1];
          out[o + 2] = pal[idx * 4 + 2]; out[o + 3] = pal[idx * 4 + 3];
        }
      }
    }
  }
  return out;
}

/** DXT5 (BC3): bloque alfa de 8 bytes + bloque color DXT1 de 8 bytes. */
export function decodeDXT5(src, w, h) {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  let p = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const a0 = src[p], a1 = src[p + 1];
      let abits = 0;
      for (let i = 0; i < 6; i++) abits += src[p + 2 + i] * A8[i];
      p += 8;
      const c0 = src[p] | (src[p + 1] << 8);
      const c1 = src[p + 2] | (src[p + 3] << 8);
      const bits = src[p + 4] * B32[0] + src[p + 5] * B32[1] + src[p + 6] * B32[2] + src[p + 7] * B32[3];
      p += 8;

      const alpha = new Uint8Array(8);
      alpha[0] = a0; alpha[1] = a1;
      if (a0 > a1) {
        for (let i = 0; i < 6; i++) alpha[2 + i] = ((6 - i) * a0 + (1 + i) * a1) / 7 | 0;
      } else {
        for (let i = 0; i < 4; i++) alpha[2 + i] = ((4 - i) * a0 + (1 + i) * a1) / 5 | 0;
        alpha[6] = 0; alpha[7] = 255;
      }

      const ca = rgb565(c0), cb = rgb565(c1);
      const pal = new Uint8Array(12);
      pal[0] = ca[0]; pal[1] = ca[1]; pal[2] = ca[2];
      pal[3] = cb[0]; pal[4] = cb[1]; pal[5] = cb[2];
      pal[6] = (2 * ca[0] + cb[0]) / 3 | 0; pal[7] = (2 * ca[1] + cb[1]) / 3 | 0; pal[8] = (2 * ca[2] + cb[2]) / 3 | 0;
      pal[9] = (ca[0] + 2 * cb[0]) / 3 | 0; pal[10] = (ca[1] + 2 * cb[1]) / 3 | 0; pal[11] = (ca[2] + 2 * cb[2]) / 3 | 0;

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= h) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= w) continue;
          const k = py * 4 + px;
          const ci = Math.floor(bits / Math.pow(4, k)) & 3;
          const ai = Math.floor(abits / Math.pow(2, 3 * k)) % 8;
          const o = (y * w + x) * 4;
          out[o] = pal[ci * 3]; out[o + 1] = pal[ci * 3 + 1]; out[o + 2] = pal[ci * 3 + 2];
          out[o + 3] = alpha[ai];
        }
      }
    }
  }
  return out;
}

/** Formatos de Unity que sabemos decodificar sin Crunch. */
export function decodeTexture(format, src, w, h) {
  switch (format) {
    case 10: return decodeDXT1(src, w, h); // DXT1
    case 12: return decodeDXT5(src, w, h); // DXT5
    default: throw new Error(`textura con formato ${format} (necesita Crunch u otro decoder)`);
  }
}