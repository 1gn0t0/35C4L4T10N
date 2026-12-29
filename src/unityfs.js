// Lector mínimo de AssetBundles Unity (UnityFS v7/v8) en JS puro.
// Portado del layout que usa UnityPy 1.25 (files/BundleFile.py, files/SerializedFile.py,
// helpers/TypeTreeNode.py). Sin dependencias: sirve igual en Node y en el navegador.

import { COMMON_STRINGS } from './common_strings.js';

const COMPRESSION = { NONE: 0, LZMA: 1, LZ4: 2, LZ4HC: 3 };
const BLOCKS_INFO_AT_END = 0x80; // UnityPy enums/BundleFile.py: BlocksInfoAtTheEnd = 0x80

class Reader {
  constructor(buf, little = false, pos = 0) {
    this.b = buf;
    this.v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.little = little;
    this.p = pos;
  }
  get length() { return this.b.length; }
  align(n = 4) { this.p += (n - (this.p % n)) % n; }
  u8() { return this.b[this.p++]; }
  i8() { const x = this.v.getInt8(this.p); this.p += 1; return x; }
  u16() { const x = this.little ? this.v.getUint16(this.p, true) : this.v.getUint16(this.p, false); this.p += 2; return x; }
  i16() { const x = this.little ? this.v.getInt16(this.p, true) : this.v.getInt16(this.p, false); this.p += 2; return x; }
  u32() { const x = this.little ? this.v.getUint32(this.p, true) : this.v.getUint32(this.p, false); this.p += 4; return x; }
  i32() { const x = this.little ? this.v.getInt32(this.p, true) : this.v.getInt32(this.p, false); this.p += 4; return x; }
  i64() {
    const x = this.little ? this.v.getBigInt64(this.p, true) : this.v.getBigInt64(this.p, false);
    this.p += 8; return Number(x);
  }
  f32() { const x = this.little ? this.v.getFloat32(this.p, true) : this.v.getFloat32(this.p, false); this.p += 4; return x; }
  bytes(n) { const s = this.b.subarray(this.p, this.p + n); this.p += n; return s; }
  cstr() {
    let end = this.p;
    while (end < this.b.length && this.b[end] !== 0) end++;
    const s = new TextDecoder().decode(this.b.subarray(this.p, end));
    this.p = end + 1;
    return s;
  }
}

/** LZ4 block (no frame). `dstLen` es el tamaño descomprimido esperado. */
function lz4Block(src, dstLen) {
  const dst = new Uint8Array(dstLen);
  let i = 0, o = 0;
  while (i < src.length) {
    const token = src[i++];
    let lit = token >> 4;
    if (lit === 15) { let b; do { b = src[i++]; lit += b; } while (b === 255); }
    if (lit) { dst.set(src.subarray(i, i + lit), o); i += lit; o += lit; }
    if (i >= src.length) break;
    const off = src[i] | (src[i + 1] << 8);
    i += 2;
    let len = token & 15;
    if (len === 15) { let b; do { b = src[i++]; len += b; } while (b === 255); }
    len += 4;
    const start = o - off;
    for (let k = 0; k < len; k++) dst[o++] = dst[start + k];
  }
  if (o !== dstLen) throw new Error(`LZ4: ${o} bytes descomprimidos, se esperaban ${dstLen}`);
  return dst;
}

function decompress(data, size, flags) {
  const type = flags & 0x3f;
  if (type === COMPRESSION.NONE) return data;
  if (type === COMPRESSION.LZ4 || type === COMPRESSION.LZ4HC) return lz4Block(data, size);
  throw new Error(`compresión no soportada: ${type}`);
}

/** Abre un UnityFS y devuelve sus nodos internos ya descomprimidos. */
export function readBundle(buf) {
  const r = new Reader(buf, false);
  const signature = r.cstr();
  if (signature !== 'UnityFS') throw new Error(`no es UnityFS: ${signature}`);
  const version = r.u32();
  const player = r.cstr();
  const engine = r.cstr();
  const size = r.i64();
  const ciSize = r.u32();
  const uiSize = r.u32();
  const flags = r.u32();
  if (version >= 7) r.align(16);

  let start;
  let info;
  if (flags & BLOCKS_INFO_AT_END) {
    start = r.p;
    r.p = r.length - ciSize;
    info = r.bytes(ciSize);
  } else {
    info = r.bytes(ciSize);
    r.align(16); // los datos arrancan alineados (medido: 186 -> 192)
    start = r.p;
  }
  const infoBuf = decompress(info, uiSize, flags);
  const ir = new Reader(infoBuf, false);
  ir.bytes(16); // hash
  const blockCount = ir.i32();
  const blocks = [];
  for (let i = 0; i < blockCount; i++) blocks.push({ us: ir.u32(), cs: ir.u32(), flags: ir.u16() });
  const nodeCount = ir.i32();
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    nodes.push({ offset: ir.i64(), size: ir.i64(), flags: ir.u32(), path: ir.cstr() });
  }

  r.p = start;
  const parts = [];
  for (let i = 0; i < blocks.length; i++) {
    const bl = blocks[i];
    try {
      parts.push(decompress(r.bytes(bl.cs), bl.us, bl.flags));
    } catch (e) {
      throw new Error(`bloque ${i} @${r.p - bl.cs}: ${e.message}`);
    }
  }
  let total = 0;
  for (const p of parts) total += p.length;
  const data = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { data.set(p, o); o += p.length; }

  return { player, engine, nodes, data, version, blocks };
}

// ---------------------------------------------------------------------------
// SerializedFile
// ---------------------------------------------------------------------------

// COMMON_STRINGS se importa desde common_strings.js (generado desde UnityPy)

function readString(buf, offset) {
  let end = offset;
  while (buf[end] !== 0) end++;
  return new TextDecoder().decode(buf.subarray(offset, end));
}

function parseTypeTree(reader, version) {
  const nodeCount = reader.i32();
  const strSize = reader.i32();
  const NODE_SIZE = version >= 19 ? 32 : 24;
  const raw = reader.bytes(NODE_SIZE * nodeCount);
  const strBuf = reader.bytes(strSize);
  const vr = new Reader(raw, reader.little);
  const flat = [];
  for (let i = 0; i < nodeCount; i++) {
    const n = {
      version: vr.u16(), level: vr.u8(), typeFlags: vr.u8(),
      typeStr: vr.u32(), nameStr: vr.u32(), byteSize: vr.i32(),
      index: vr.i32(), metaFlag: vr.i32(),
    };
    if (version >= 19) vr.bytes(8);
    flat.push(n);
  }
  const str = (v) => {
    if (v & 0x80000000) return COMMON_STRINGS[v & 0x7fffffff] ?? String(v & 0x7fffffff);
    return readString(strBuf, v);
  };
  for (const n of flat) { n.type = str(n.typeStr); n.name = str(n.nameStr); }
  // armar árbol por level
  const root = { ...flat[0], children: [] };
  const stack = [root];
  for (let i = 1; i < flat.length; i++) {
    const n = { ...flat[i], children: [] };
    while (stack.length && stack[stack.length - 1].level >= n.level) stack.pop();
    (stack[stack.length - 1] || root).children.push(n);
    stack.push(n);
  }
  return root;
}

export function readSerializedFile(buf) {
  const r = new Reader(buf, false);
  let metadataSize = r.u32();
  let fileSize = r.u32();
  const version = r.u32();
  let dataOffset = r.u32();
  let endianLittle;
  if (version >= 9) {
    // read_boolean() = byte != 0; UnityPy: ">" si true, "<" si false
    endianLittle = r.u8() === 0;
    r.bytes(3);
    if (version >= 22) {
      metadataSize = r.u32();
      fileSize = r.i64();
      dataOffset = r.i64();
      r.i64();
    }
  } else {
    r.p = fileSize - metadataSize;
    endianLittle = r.u8() === 0;
  }
  r.little = endianLittle;

  const unityVersion = version >= 7 ? r.cstr() : '';
  const targetPlatform = version >= 8 ? r.i32() : 0;
  const enableTypeTree = version >= 13 ? r.u8() !== 0 : true;

  const types = [];
  const typeCount = r.i32();
  for (let i = 0; i < typeCount; i++) {
    const t = { classId: r.i32() };
    if (version >= 16) t.isStripped = r.u8() !== 0;
    if (version >= 17) t.scriptTypeIndex = r.i16();
    if (version >= 13) {
      if ((version >= 16 && t.classId === 114)) t.scriptId = r.bytes(16);
      t.oldTypeHash = r.bytes(16);
    }
    if (enableTypeTree) {
      if (version >= 12 || version === 10) t.node = parseTypeTree(r, version);
      if (version >= 21) {
        const n = r.i32();
        t.typeDependencies = [];
        for (let k = 0; k < n; k++) t.typeDependencies.push(r.i32());
      }
    }
    types.push(t);
  }

  if (version >= 7 && version < 14) r.i32(); // big id

  const objectCount = r.i32();
  const objects = [];
  for (let i = 0; i < objectCount; i++) {
    if (version >= 14) r.align(4);
    const pathId = r.i64();
    const byteStart = (version >= 22 ? r.i64() : r.u32()) + dataOffset;
    const byteSize = r.u32();
    const typeId = r.i32();
    objects.push({ pathId, byteStart, byteSize, typeId, classId: types[typeId].classId });
  }

  return { version, unityVersion, targetPlatform, enableTypeTree, types, objects, dataOffset, endianLittle };
}

// ---------------------------------------------------------------------------
// Typetree → objeto JS
// ---------------------------------------------------------------------------

const PRIM = {
  bool: (r) => r.u8() !== 0,
  char: (r) => r.u8(),
  UInt8: (r) => r.u8(),
  SInt8: (r) => r.i8(),
  UInt16: (r) => r.u16(),
  SInt16: (r) => r.i16(),
  'unsigned short': (r) => r.u16(),
  short: (r) => r.i16(),
  UInt32: (r) => r.u32(),
  SInt32: (r) => r.i32(),
  int: (r) => r.i32(),
  'unsigned int': (r) => r.u32(),
  UInt64: (r) => r.i64(),
  SInt64: (r) => r.i64(),
  'long long': (r) => r.i64(),
  'unsigned long long': (r) => r.i64(),
  float: (r) => r.f32(),
  double: (r) => { const v = r.v.getFloat64(r.p, r.little); r.p += 8; return v; },
  string: (r) => {
    r.align(4);
    const n = r.i32();
    const s = new TextDecoder().decode(r.bytes(n));
    r.align(4);
    return s;
  },
  // Unity usa este nodo placeholder para tamaños/offsets de 64 bits en StreamedResource
  FileSize: (r) => r.i64(),
  TypelessData: (r) => {
    const n = r.i32();
    return r.bytes(n);
  },
};

function hasAlign(node) { return (node.metaFlag & 0x4000) !== 0; }

// Nodo "Array" (hijos: size, data) o contenedor "vector"/"staticvector"/"dynamic_array"
// cuyo primer hijo es un nodo "Array". El elemento es siempre children[1] del nodo Array.
function readArrayLike(node, r) {
  const arrNode = node.type === 'Array' ? node : node.children[0];
  if (!arrNode || arrNode.type !== 'Array') throw new Error(`contenedor sin Array: ${node.name}:${node.type}`);
  r.align(4);
  const size = r.i32();
  if (size < 0 || size > 1e8) throw new Error(`array ${node.name} size=${size}`);
  const elemNode = arrNode.children[1] || { type: 'UInt8', children: [], metaFlag: 0, name: 'data' };
  const out = [];
  for (let i = 0; i < size; i++) out.push(readField(elemNode, r));
  if (hasAlign(arrNode)) r.align(4);
  if (arrNode !== node && hasAlign(node)) r.align(4);
  return out;
}

function readField(node, r) {
  const t = node.type;
  if (t === 'string') return PRIM.string(r);
  if (t === 'TypelessData') {
    const v = PRIM.TypelessData(r);
    if (hasAlign(node)) r.align(4);
    return v;
  }
  if (t === 'Array' || t === 'vector' || t === 'staticvector' || t === 'dynamic_array') {
    return readArrayLike(node, r);
  }
  if (node.children.length === 0) {
    const fn = PRIM[t];
    if (!fn) throw new Error(`tipo sin lector: ${t} (${node.name})`);
    const v = fn(r);
    if (hasAlign(node)) r.align(4);
    return v;
  }
  const obj = {};
  for (const c of node.children) obj[c.name] = readField(c, r);
  if (hasAlign(node)) r.align(4);
  return obj;
}


/** Lee un objeto completo según el typetree de su tipo. */
export function readObject(sf, rawBundleData, obj) {
  const type = sf.types[obj.typeId];
  if (!type.node) throw new Error('tipo sin typetree');
  const view = rawBundleData.subarray(obj.byteStart, obj.byteStart + obj.byteSize);
  const r = new Reader(view, sf.endianLittle ?? true);
  r.little = true;
  const out = {};
  const root = type.node;
  const kids = root.children.length ? root.children : [root];
  for (const c of kids) out[c.name] = readField(c, r);
  return { value: out, consumed: r.p, size: obj.byteSize };
}

export function openBundle(buf) {
  const b = readBundle(buf);
  const files = [];
  const streams = new Map(); // path del nodo .resS -> bytes
  for (const n of b.nodes) {
    const slice = b.data.subarray(n.offset, n.offset + n.size);
    if (/\.resS$/.test(n.path) || /\.resource$/.test(n.path)) {
      streams.set(n.path.split('/').pop(), slice);
      continue;
    }
    if (slice.length > 20) {
      try { files.push({ path: n.path, sf: readSerializedFile(slice), bytes: slice }); }
      catch (e) { files.push({ path: n.path, error: e.message }); }
    }
  }
  return { ...b, files, streams };
}

/** Bytes crudos de una Texture2D (m_ImageData o su bloque del .resS). */
export function textureBytes(bundle, tex) {
  const inline = tex.image_data ?? tex.m_ImageData;
  if (inline && inline.length) return inline;
  const sd = tex.m_StreamData;
  if (!sd || !sd.size) throw new Error('textura sin datos');
  const key = String(sd.path || '').split('/').pop();
  const stream = bundle.streams.get(key);
  if (!stream) throw new Error(`falta stream ${key}`);
  return stream.subarray(sd.offset, sd.offset + sd.size);
}

