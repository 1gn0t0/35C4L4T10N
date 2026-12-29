// Runtime de escenas: baja los AssetBundles del CDN, los decodifica en el navegador
// y arma en memoria el mismo pack que consume el player. Sin archivos estáticos.
//
// Medido contra UnityPy: unityfs.js + dxt.js dan Δ=0 en stands (DXT5) y fondos (DXT1).

import { openBundle, readObject } from './unityfs.js';
import { decodeTexture } from './dxt.js';
import { decodeCrn, isCrunched } from './crn.js';
import { compileSteps, collectResources, splitStand } from './advcompile.js';

export const CDN = 'https://cdn.e-heroines.net/choukou/AssetBundles/';

const DEFAULTS = { baseUrl: CDN, concurrency: 6 };

/** Convierte bytes RGBA en una URL usable por <img>/<audio>. Navegador: blob URL. */
function browserUrl(bytes, mime) {
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function canvasToBytes(rgba, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob falló'))), 'image/png');
  });
}

/** Limita cuántas promesas corren a la vez (la red es el costo real). */
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export class SceneRuntime {
  /**
   * @param {object} opts
   * @param {string} [opts.baseUrl]  base del CDN (o repo propio)
   * @param {function} [opts.toUrl]  (bytes, mime) => url; en Node se usa un passthrough
   * @param {function} [opts.fetchImpl]
   */
  constructor(opts = {}) {
    this.baseUrl = opts.baseUrl || DEFAULTS.baseUrl;
    this.concurrency = opts.concurrency || DEFAULTS.concurrency;
    this.fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
    this.toUrl = opts.toUrl || browserUrl;
    this.encodePng = opts.encodePng || canvasToBytes;
    this.bundles = new Map(); // nombre -> Promise<{bundle, bytes}>
    this.active = null; // { id, urls:Set, released } — una sola escena viva, sin caché
    this.stats = { fetched: 0, bytes: 0, decoded: 0, crn: 0, crnMs: 0, pngBytes: 0, pngByKind: {}, pngRetained: 0 };
    this.blobSizes = new Map(); // blob URL -> bytes, para contabilizar lo que se libera
    this.blobKind = new Map(); // blob URL -> 'image' | 'audio'
    this.seq = 0; // contador para el cache-busting
  }

  // ---------------------------------------------------------------- bundles

  async bundle(name) {
    if (this.bundles.has(name)) return this.bundles.get(name);
    const p = (async () => {
      // `no-store` solo no alcanza: Chrome puede servir de la caché en memoria.
      // El parámetro único garantiza que cada carga vuelva a bajar el archivo.
      const url = `${this.baseUrl}${name}?_=${Date.now().toString(36)}${(this.seq++).toString(36)}`;
      const res = await this.fetchImpl(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      this.stats.fetched++;
      this.stats.bytes += bytes.length;
      return { bundle: openBundle(bytes), bytes };
    })();
    this.bundles.set(name, p);
    p.catch(() => this.bundles.delete(name));
    return p;
  }

  /** Prueba varios nombres y devuelve el primero que exista. */
  async firstBundle(names) {
    let lastErr = null;
    for (const n of names) {
      try {
        return { name: n, ...(await this.bundle(n)) };
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('sin bundle');
  }

  // ---------------------------------------------------------------- objetos

  static textAsset(entry, name) {
    for (const f of entry.bundle.files) {
      if (!f.sf) continue;
      for (const o of f.sf.objects) {
        if (o.classId !== 49) continue; // TextAsset
        const v = readObject(f.sf, f.bytes, o).value;
        if (!name || v.m_Name === name) return { name: v.m_Name, text: v.m_Script };
      }
    }
    return null;
  }

  static textures(entry) {
    const map = new Map();
    for (const f of entry.bundle.files) {
      if (!f.sf) continue;
      for (const o of f.sf.objects) {
        if (o.classId !== 28) continue; // Texture2D
        map.set(o.pathId, { obj: o, file: f });
      }
    }
    return map;
  }

  /**
   * Decodifica una Texture2D a RGBA con el flip vertical ya aplicado.
   * @returns {Promise<{rgba: Uint8Array, w: number, h: number, name: string}>}
   */
  async rgba(entry, objRef) {
    const { obj, file } = objRef;
    const v = readObject(file.sf, file.bytes, obj).value;
    const format = v.m_TextureFormat;
    let w = v.m_Width, h = v.m_Height;
    let raw;
    const inline = v['image data'];
    if (inline && inline.length) raw = inline;
    else {
      const sd = v.m_StreamData;
      if (!sd || !sd.size) throw new Error(`${v.m_Name}: sin datos`);
      const key = String(sd.path || '').split('/').pop();
      const stream = entry.bundle.streams.get(key);
      if (!stream) throw new Error(`${v.m_Name}: falta ${key}`);
      raw = stream.subarray(sd.offset, sd.offset + sd.size);
    }
    let px;
    if (isCrunched(format)) {
      // CRN -> bloques DXT -> RGBA (Unity usa su propia variante de crn_decomp).
      const t0 = performance.now();
      const crn = await decodeCrn(raw);
      this.stats.crn++;
      this.stats.crnMs += performance.now() - t0;
      if (crn.format !== 10 && crn.format !== 12) {
        throw new Error(`${v.m_Name}: CRN formato ${crn.format} no soportado`);
      }
      w = crn.width;
      h = crn.height;
      px = decodeTexture(crn.format, crn.dxt, w, h);
    } else {
      px = decodeTexture(format, raw, w, h);
    }
    // Las texturas vienen de abajo hacia arriba (medido contra UnityPy).
    const flipped = new Uint8Array(px.length);
    const row = w * 4;
    for (let y = 0; y < h; y++) flipped.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    this.stats.decoded++;
    return { rgba: flipped, w, h, name: v.m_Name };
  }

  /** Decodifica una Texture2D a PNG y la publica como blob URL. */
  async texture(entry, objRef, kind = 'otro') {
    const { rgba, w, h } = await this.rgba(entry, objRef);
    const bytes = await this.encodePng(rgba, w, h);
    const n = (bytes && bytes.size) || (bytes && bytes.length) || 0;
    this.stats.pngBytes += n;
    this.stats.pngByKind[kind] = (this.stats.pngByKind[kind] || 0) + n;
    const url = this.toUrl(bytes, 'image/png');
    this.blobSizes.set(url, n);
    this.blobKind.set(url, 'image');
    this.stats.pngRetained += n;
    return { url, w, h };
  }

  static audioBytes(entry, objRef) {
    const { obj, file } = objRef;
    const v = readObject(file.sf, file.bytes, obj).value;
    const res = v.m_Resource;
    if (res && res.m_Size) {
      const key = String(res.m_Source || '').split('/').pop();
      const stream = entry.bundle.streams.get(key);
      if (!stream) throw new Error(`${v.m_Name}: falta ${key}`);
      return { name: v.m_Name, bytes: stream.subarray(res.m_Offset, res.m_Offset + res.m_Size) };
    }
    const sd = v.m_StreamData;
    if (sd && sd.size) {
      const key = String(sd.path || '').split('/').pop();
      const stream = entry.bundle.streams.get(key);
      return { name: v.m_Name, bytes: stream.subarray(sd.offset, sd.offset + sd.size) };
    }
    throw new Error(`${v.m_Name}: audio sin datos`);
  }

  // ---------------------------------------------------------------- piezas

  async loadBackground(resource, pack, urls) {
    const entry = await this.bundle(`bundle_bgimage_${resource.toLowerCase()}`);
    const tex = [...SceneRuntime.textures(entry).values()].find((t) => {
      const v = readObject(t.file.sf, t.file.bytes, t.obj).value;
      return String(v.m_Name).toLowerCase() === resource.toLowerCase();
    });
    if (!tex) throw new Error('textura no encontrada');
    const { url } = await this.texture(entry, tex, 'bg');
    urls.add(url);
    pack.assets.bg[resource] = url;
  }

  /** CG de evento: `048d…_323831_824F8253` → bundle_eventimage_<2 primeras partes>. */
  /**
   * Índice `83438378_30323439 -> bundle_eventimage_<hash>83438378_30323439`.
   * Los bundles de CG pueden llevar un hash delante del prefijo de 8 caracteres;
   * armarlo con las dos primeras partes del recurso daba 404 en el 46 % de las CG.
   * Lo entrega `main.js` desde `cg_catalog.json` (que vive con los assets).
   */
  setCgIndexLoader(fn) {
    this.cgIndexLoader = fn;
  }

  async cgBundleName(resource) {
    const p = String(resource).split('_');
    const key = `${String(p[0]).slice(-8)}_${p[1]}`.toLowerCase();
    if (!this.cgIndex && this.cgIndexLoader) {
      try { this.cgIndex = await this.cgIndexLoader(); } catch (_) { this.cgIndex = {}; }
    }
    return (this.cgIndex && this.cgIndex[key]) || `bundle_eventimage_${p[0]}_${p[1]}`.toLowerCase();
  }

  async loadCg(resource, pack, urls) {
    const bundleName = await this.cgBundleName(resource);
    const entry = await this.bundle(bundleName);
    const want = String(resource).toLowerCase();
    const tex = [...SceneRuntime.textures(entry).values()].find((t) => {
      const v = readObject(t.file.sf, t.file.bytes, t.obj).value;
      const n = String(v.m_Name).toLowerCase();
      // en bundles con hash la textura se llama <hash>83438378_<id>_<pagina>
      return n === want || n.endsWith(want);
    });
    if (!tex) throw new Error('textura no encontrada');
    const { url } = await this.texture(entry, tex, 'cg');
    urls.add(url);
    pack.assets.cg[resource] = url;
  }

  async loadStand(resource, pack, urls) {
    const { group, expr } = splitStand(resource);
    if (pack.assets.stand[group]) {
      // ya cargado: sólo agregar la expresión si falta
      const def = pack.assets.stand[group];
      if (expr && !def.patches[expr]) await this.addPatch(group, expr, def, urls);
      return;
    }
    const entry = await this.bundle(`bundle_standimage_${group.toLowerCase()}`);
    const info = SceneRuntime.textAsset(entry);
    if (!info) throw new Error('sin *_base_info');
    const meta = JSON.parse(info.text);
    const ig = meta.ImageGroup;

    const textures = SceneRuntime.textures(entry);
    const byName = new Map();
    for (const ref of textures.values()) {
      const v = readObject(ref.file.sf, ref.file.bytes, ref.obj).value;
      byName.set(String(v.m_Name).toLowerCase(), ref);
    }
    const baseRef = byName.get(String(ig.BaseImage).toLowerCase());
    if (!baseRef) throw new Error(`falta base ${ig.BaseImage}`);
    const base = await this.texture(entry, baseRef, 'stand');
    urls.add(base.url);

    const def = {
      base: base.url,
      patches: {},
      rects: {
        alpha: [meta.AlphaCutRectLeft, meta.AlphaCutRectTop, meta.AlphaCutRectWidth, meta.AlphaCutRectHeight],
        expr: [meta.ExpressionCutRectLeft, meta.ExpressionCutRectTop,
          meta.ExpressionCutRectWidth, meta.ExpressionCutRectHeight],
      },
      _entry: entry,
      _byName: byName,
    };
    pack.assets.stand[group] = def;
    if (expr) await this.addPatch(group, expr, def, urls);
  }

  async addPatch(group, expr, def, urls) {
    // El engine busca el parche por el sufijo del recurso (`90ED`), pero la textura
    // se llama con el grupo completo (`stand_011_8AEE967B_90ED`).
    const ref = def._byName.get(`${group}_${expr}`.toLowerCase())
      || def._byName.get(String(expr).toLowerCase());
    if (!ref) return;
    const { url } = await this.texture(def._entry, ref, 'stand');
    urls.add(url);
    def.patches[expr] = url;
  }

  async loadAudio(kind, resource, scenario, pack, urls) {
    let bundleName;
    if (kind === 'voice') bundleName = `bundle_voice_adv_${scenario}`;
    else if (kind === 'music') bundleName = `bundle_music_${resource.toLowerCase()}`;
    else bundleName = `bundle_sound_${resource.toLowerCase()}`;

    const entry = await this.bundle(bundleName);
    let clip = null;
    for (const f of entry.bundle.files) {
      if (!f.sf) continue;
      for (const o of f.sf.objects) {
        if (o.classId !== 83) continue; // AudioClip
        const v = readObject(f.sf, f.bytes, o).value;
        if (String(v.m_Name).toLowerCase() === resource.toLowerCase()) {
          clip = { obj: o, file: f };
          break;
        }
      }
      if (clip) break;
    }
    if (!clip) throw new Error('clip no encontrado');
    const { bytes } = SceneRuntime.audioBytes(entry, clip);
    const url = this.toUrl(bytes, 'audio/mp4');
    this.blobKind.set(url, 'audio');
    urls.add(url);
    const slot = kind === 'voice' ? 'voice' : kind === 'music' ? 'bgm' : 'se';
    pack.assets[slot][resource] = url;
  }

  // ---------------------------------------------------------------- escena

  /** Nombre del TextAsset y bundles candidatos para un id de escena. */
  static scriptCandidates(id, known) {
    // Si el catálogo ya dice de qué bundle sale, no se adivina: cada nombre inventado
    // es un 404 sin cabecera CORS en la consola.
    if (known) return [known];
    const base = id.startsWith('adv_') ? id.slice(4) : id;
    return [`bundle_scenarioscript_${base}`, `bundle_scenarioscript_${base.replace(/_[^_]+$/, '')}`];
  }

  async load(id, opts = {}) {
    // Sin caché: si había una escena viva, se tira entera antes de empezar.
    if (this.active) this.dispose();
    const urls = new Set();
    const pack = {
      schemaVersion: 1,
      id,
      canvas: { w: 1280, h: 720 },
      assets: { bg: {}, cg: {}, stand: {}, voice: {}, bgm: {}, se: {} },
      steps: [],
      missing: [],
    };
    const missing = (msg) => pack.missing.push(msg);

    const scriptEntry = await this.firstBundle(SceneRuntime.scriptCandidates(id, opts.bundle));
    let script = null;
    for (const f of scriptEntry.bundle.files) {
      if (!f.sf) continue;
      for (const o of f.sf.objects) {
        if (o.classId !== 49) continue;
        const v = readObject(f.sf, f.bytes, o).value;
        if (v.m_Name === `adv_${id}` || v.m_Name === id || !script) {
          if (v.m_Name === `adv_${id}` || v.m_Name === id) { script = { name: v.m_Name, json: JSON.parse(v.m_Script) }; }
        }
      }
    }
    if (!script) throw new Error(`guion no encontrado en ${scriptEntry.name}`);

    pack.source = { bundle: scriptEntry.name, textAsset: script.name };
    pack.steps = compileSteps(script.json.Methods || []);
    const need = collectResources(pack.steps);

    const bgs = [...need.bg];
    await pool(bgs, this.concurrency, async (r) => {
      try { await this.loadBackground(r, pack, urls); } catch (e) { missing(`bg ${r}: ${e.message}`); }
    });

    // stands agrupados por grupo, para bajar cada bundle una sola vez
    const groups = new Map();
    for (const r of need.stand) {
      const { group, expr } = splitStand(r);
      if (!groups.has(group)) groups.set(group, new Set());
      if (expr) groups.get(group).add(expr);
    }
    await pool([...groups.keys()], 3, async (g) => {
      const exprs = [...groups.get(g)];
      for (const expr of ['', ...exprs]) {
        try { await this.loadStand(`${g}_${expr}`.replace(/_$/, ''), pack, urls); }
        catch (e) { missing(`stand ${g}${expr ? ' ' + expr : ''}: ${e.message}`); }
      }
    });

    const voices = [...need.voice];
    await pool(voices, this.concurrency, async (r) => {
      try { await this.loadAudio('voice', r, id, pack, urls); } catch (e) { missing(`voice ${r}: ${e.message}`); }
    });
    await pool([...need.bgm], this.concurrency, async (r) => {
      try { await this.loadAudio('music', r, id, pack, urls); } catch (e) { missing(`bgm ${r}: ${e.message}`); }
    });
    await pool([...need.se], this.concurrency, async (r) => {
      try { await this.loadAudio('sound', r, id, pack, urls); } catch (e) { missing(`se ${r}: ${e.message}`); }
    });

    // CG de evento: algunas vienen planas (DXT1/DXT5) y se decodifican; las
    // "Crunched" no (formato 29/65 → hace falta el codec Crunch).
    await pool([...need.cg], 2, async (r) => {
      try { await this.loadCg(r, pack, urls); } catch (e) { missing(`cg ${r}: ${e.message}`); }
    });
    if (!pack.missing.length) delete pack.missing;

    this.active = { id, urls, released: false };
    return pack;
  }

  /**
   * Suelta los blobs de IMAGEN de la escena activa, una vez que el player las
   * decodificó. Los bitmaps siguen vivos en el player; lo que se libera es el
   * PNG (~60 MB por escena en main_41_9).
   *
   * El audio NO se toca: el player crea los `Audio` recién al reproducir, así
   * que revocarlos acá deja la escena muda (ERR_FILE_NOT_FOUND en cada clip).
   * Los blobs de audio se liberan en `dispose()`.
   * @returns {number} bytes liberados
   */
  releaseBlobs(id) {
    if (!this.active || (id && this.active.id !== id) || this.active.released) return 0;
    const entry = this.active;
    let freed = 0;
    for (const u of [...entry.urls]) {
      if (this.blobKind.get(u) !== 'image') continue;
      freed += this.blobSizes.get(u) || 0;
      entry.urls.delete(u);
      this.blobSizes.delete(u);
      this.blobKind.delete(u);
      URL.revokeObjectURL?.(u);
    }
    entry.released = true;
    this.stats.pngRetained = Math.max(0, this.stats.pngRetained - freed);
    return freed;
  }

  /** Bytes de PNG que siguen vivos como blob URL. */
  retainedBytes() {
    return this.stats.pngRetained;
  }

  /**
   * Tira TODO lo de la escena: blobs, bundles parseados y contadores.
   * Se llama al salir de una escena y antes de cargar otra.
   * @returns {{urls:number, bundles:number, freed:number}}
   */
  dispose() {
    const entry = this.active;
    let freed = 0, urls = 0;
    if (entry) {
      for (const u of entry.urls) {
        freed += this.blobSizes.get(u) || 0;
        URL.revokeObjectURL?.(u);
        urls++;
      }
      entry.urls.clear();
    }
    // cualquier blob que haya quedado suelto (p. ej. si falló a mitad de carga)
    for (const [u, n] of this.blobSizes) {
      URL.revokeObjectURL?.(u);
      freed += n;
      urls++;
    }
    this.blobSizes.clear();
    this.blobKind.clear();
    const bundles = this.bundles.size;
    this.bundles.clear();
    this.active = null;
    this.stats = { fetched: 0, bytes: 0, decoded: 0, crn: 0, crnMs: 0, pngBytes: 0, pngByKind: {}, pngRetained: 0 };
    return { urls, bundles, freed };
  }

  /** Alias histórico. */
  clear() {
    this.dispose();
  }
}