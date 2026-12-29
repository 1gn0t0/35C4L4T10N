// Reproductor de escenas: interpreta los pasos del pack sobre un canvas 1280x720.

import { CANVAS, POSITION_X, WINDOW, TEXT, TYPE, AUTO, SKIP, AUDIO, FONT } from './config.js';
import { loadImage, preload, playOneShot, audio, assetUrl } from './assets.js';
import { drawMessage as uiMessage, drawPlace as uiPlace, drawMenu as uiMenu, drawLog as uiLog,
         drawMarks as uiMarks, sprite as uiSprite, ensureSprite as uiEnsureSprite,
         MENU_ITEMS, menuItemRect, hamburgerRect } from './ui.js';

const Z_ORDER = { Back: 0, Middle: 1, Front: 2 };
// `<sprite=0>` / `<sprite=1>`: glifos del TMP_SpriteAsset del diálogo
// (`message_mark_white`, 2 frames). Métricas medidas en el asset: 33×33,
// avance 33 y línea base abajo (bearingY = 33).
const SPRITE_TAG = /<sprite=(\d+)>/g;
const SPRITE_SIZE = 33;
const MAX_WAIT = 10000; // el guion tiene algún Wait de 100 s: se acota para no colgar la escena
// AdvCharacterBase.ShowMotion / HideMotion: UITween.In/Out desplaza 144 px en la
// dirección del Motion (Left/Right/Up/Down) mientras hace fade; None = sólo fade.
const MOTION_DIST = 144;

// Wipe de fondo: shader Custom/TransitionPicture (bundle_shader_transitionpicture),
// cobertura = saturate(mask.a - (2*_Range - 1)) con _Range 0->1; máscaras 1280x720
// (bundle_scene_adv → BuildPlayer-Adv.sharedAssets: WipeLeft/WipeRight/WipeTop/WipeBottom).
const WIPE_KEYS = { WipeLeft: 'wipe_left', WipeRight: 'wipe_right', WipeTop: 'wipe_top', WipeBottom: 'wipe_bottom' };

// Motion (enum Adv.Motion) -> desplazamiento de entrada/salida en píxeles de canvas.
// Unity y crece hacia arriba; en el canvas crece hacia abajo.
function motionDelta(motion) {
  switch (motion) {
    case 'Left': return { dx: -MOTION_DIST, dy: 0 };
    case 'Right': return { dx: MOTION_DIST, dy: 0 };
    case 'Up': return { dx: 0, dy: -MOTION_DIST };
    case 'Down': return { dx: 0, dy: MOTION_DIST };
    default: return { dx: 0, dy: 0 };
  }
}

export class Player {
  constructor(canvas, pack, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.pack = pack;
    this.fastForward = !!opts.fastForward;
    this.freezeAt = (opts.freezeAt ?? -1);
    this.frozen = false;
    this.running = false;
    this.finished = false;
    this.skip = false;
    this.auto = false;
    this.timeScale = 1;
    this.pendingAdvance = null;
    this.bgmEl = null;
    this.voiceEl = null;
    this.spriteCache = new Map();
    this.tintCache = new Map();
    this.wipeMasks = new Map(); // dir -> { w, h, alpha: Uint8ClampedArray }
    this.wipeTmp = null;        // canvas 1280x720 reutilizado para la capa enmascarada
    this.wipeMaskCv = null;     // canvas 1280x720 con el alfa de cobertura
    this.wipeImgData = null;
    this.images = new Map();
    this.state = this.freshState();
    this.index = 0;
    this.lastFrame = 0;
    this.onEnd = null;
    this.menuOpen = 0;
    this.menuTarget = 0;
    this.windowTimeScale = 1; // ToUpper/ToLower: 1.5 / 0.5 para la próxima apertura
    this.hoverItem = null;
    this.logOpen = false;
    this.logScroll = 0;
    this.history = [];
    this.uiHidden = false;
    this.noAudio = false;
    this.windowOpacity = 1;
    this.onExit = null;
    this.onSettings = null;
  }

  freshState() {
    return {
      bg: null, bgFade: 1, bgNext: null, wipe: null,
      double: null,
      cg: null,
      stands: new Map(),
      msg: { visible: false, alpha: 0, name: '', type: '', text: '', shown: 0, t0: 0, typing: false },
      place: { text: '', alpha: 0, until: 0 },
      drawMode: 'default',
      flash: { r: 0, g: 0, b: 0, alpha: 0 },
      shake: { amp: 0, t0: 0, dur: 0 },
    };
  }

  async load() {
    const rels = [];
    for (const map of Object.values(this.pack.assets)) {
      for (const v of Object.values(map)) {
        if (typeof v === 'string') rels.push(v);
        else if (v && v.base) {
          rels.push(v.base);
          for (const p of Object.values(v.patches || {})) rels.push(p);
        }
      }
    }
    await preload(rels);
    // máscaras de wipe sólo si la escena tiene algún comando con Motion Wipe*
    const wipes = new Set();
    for (const st of this.pack.steps || []) {
      const k = WIPE_KEYS[st.motion];
      if (k && (st.op === 'bg' || st.op === 'bgHide')) wipes.add(k);
    }
    for (const k of wipes) await uiEnsureSprite(k);
    for (const rel of rels) {
      try { this.images.set(rel, await loadImage(rel)); } catch (_) { /* falta: se dibuja placeholder */ }
    }
  }

  start() {
    this.running = true;
    this.finished = false;
    this.state = this.freshState();
    this.index = 0;
    this.lastFrame = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      const dt = Math.min(64, now - this.lastFrame);
      this.lastFrame = now;
      this.update(dt, now);
      // en modo QA (fast-forward) no se dibuja hasta congelar: el rasterizado
      // por software frena el avance de los pasos.
      if (!this.fastForward || this.frozen) this.render(now);
      else if (this.debug) { this.ctx.fillStyle = '#000'; this.ctx.fillRect(0, 0, 1280, 720); this.drawDebug(this.ctx); }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    this.run().catch((err) => { if (this.running) console.error('run falló', err); });
  }

  stop() {
    this.running = false;
    this.releaseAdvance();
    if (this.bgmEl) { this.bgmEl.pause(); this.bgmEl = null; }
    if (this.voiceEl) { this.voiceEl.pause(); this.voiceEl = null; }
    for (const st of this.state.stands.values()) if (st.loopSe) st.loopSe.pause();
  }

  /**
   * Suelta todo lo que el player tenga en memoria (imágenes decodificadas,
   * sprites compuestos, tints y audio). Se llama al salir de la escena.
   */
  dispose() {
    this.stop();
    this.images.clear();
    this.spriteCache.clear();
    this.tintCache.clear();
    if (this.bgmEl) { this.bgmEl.src = ''; this.bgmEl = null; }
    if (this.voiceEl) { this.voiceEl.src = ''; this.voiceEl = null; }
    for (const st of this.state.stands.values()) if (st.loopSe) { st.loopSe.src = ''; st.loopSe = null; }
    this.state = this.freshState();
    this.pack = null;
  }

  // ------------------------------------------------------------------ control

  onPointer() {
    if (this.finished) { this.onEnd && this.onEnd(); return; }
    const m = this.state.msg;
    if (m.visible && m.typing) { m.shown = (m.units || []).length; m.typing = false; return; }
    this.releaseAdvance();
  }

  releaseAdvance() {
    if (this.pendingAdvance) {
      const done = this.pendingAdvance;
      this.pendingAdvance = null;
      done();
    }
  }

  sleep(ms) {
    if (this.fastForward) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms / this.timeScale)));
  }

  async waitAdvance() {
    if (this.fastForward) return Promise.resolve();
    if (this.skip) return this.sleep(40);
    if (this.auto) {
      // AdvMessageTextController.UpdateAutoMode: espera 0.03 s por carácter desde
      // que el texto terminó, y no avanza mientras la voz sigue sonando.
      // El contador arranca cuando el texto terminó de mostrarse (UpdateAutoMode
      // no hace nada mientras IsDisplayFinish es false), no al abrir el diálogo.
      while (this.state.msg.typing) {
        if (!this.running || this.fastForward) return;
        await new Promise((r) => setTimeout(r, 30));
      }
      const n = (this.state.msg.units || []).length;
      const need = n * AUTO.perChar * AUTO.userScale * 1000;
      const t0 = performance.now();
      for (;;) {
        if (!this.running || this.fastForward) return;
        const voice = this.voiceEl && !this.voiceEl.paused && !this.voiceEl.ended;
        if (performance.now() - t0 >= need && !voice) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    return new Promise((resolve) => { this.pendingAdvance = resolve; });
  }

  // ------------------------------------------------------------------ ejecución

  async run() {
    // Los pasos se toman de una referencia local: `dispose()` deja `pack` en null
    // mientras este bucle puede seguir vivo en un `await`.
    const steps = (this.pack && this.pack.steps) || [];
    for (let i = 0; i < steps.length; i++) {
      if (!this.running || !this.pack) return;
      this.index = i;
      try {
        await this.exec(steps[i]);
      } catch (err) {
        if (this.running) console.error('paso falló', i, steps[i], err);
      }
      if (!this.running) return;
      if (this.freezeAt === i) {
        const st = steps[i];
        if (st.op === 'say') this.presentSay(st);
        this.frozen = true;
        if (this.logOnFreeze) this.openLog();
        return;
      }
    }
    this.finished = true;
  }

  async exec(step) {
    const s = this.state;
    switch (step.op) {
      case 'bg': return this.showBackground(step);
      case 'bgHide': return this.hideBackground(step);
      case 'bgDouble': return this.showDouble(step);
      case 'bgTint': return this.tweenBgTint(step);
      case 'standShow': return this.showStand(step);
      case 'standHide': return this.hideStand(step);
      case 'standMove': return this.moveStand(step);
      case 'standMotion': return this.motionStand(step);
      case 'standShake': return this.shakeStand(step);
      case 'standTint': return this.tintStand(step);
      case 'standSwap': return this.swapStand(step);
      case 'standFx': return; // efectos SS6: fase 2
      case 'cg': return this.eventCg(step);
      case 'fxScreen': return; // efectos SS6: fase 2
      case 'flash': return this.flash(step);
      case 'shake': return this.shakeScreen(step);
      case 'drawMode': s.drawMode = step.mode; return;
      case 'bgm': return this.playBgm(step);
      case 'bgmStop': return this.stopBgm(step.ms);
      case 'se': if (!this.noAudio) playOneShot(this.asset(step.asset), AUDIO.se); return;
      case 'seLoop': return this.startLoopSe(step);
      case 'seLoopStop': return this.stopLoopSe();
      case 'place': return this.showPlace(step.text);
      case 'say': return this.say(step);
      case 'voice': this.playVoice(step.asset); return;
      case 'msgHide': return this.hideMessage(step.ms);
      case 'wait': await this.sleep(Math.min(MAX_WAIT, step.ms)); return;
      case 'talk': return this.talk(step);
      case 'textCase': this.windowTimeScale = step.scale; return;
      case 'menuHide': this.menuTarget = 0; return;
      default: return;
    }
  }

  asset(key) {
    for (const map of [this.pack.assets.se, this.pack.assets.bgm, this.pack.assets.voice]) {
      if (map[key]) return map[key];
    }
    return null;
  }

  // ------------------------------------------------------------------ fondo

  async showBackground(step) {
    const rel = this.pack.assets.bg[step.asset];
    const img = this.images.get(rel);
    const s = this.state;
    s.double = null;
    if (!img) return;
    if (!s.bg) { s.bg = img; s.bgFade = 0; await this.fadeBg(1, step.ms || 1); return; }
    if (s.bg === img) { s.bgFade = 1; return; }
    s.bgNext = img;
    const dir = WIPE_KEYS[step.motion];
    if (dir) {
      // AdvPicture.Show con Motion Wipe*: el fondo VIEJO se enmascara (_Range 0->1)
      // sobre el nuevo, que queda debajo a alpha completo.
      s.wipe = { dir, k: 0 };
      await this.tween(step.ms || 1, (k) => { s.wipe.k = k; });
      s.wipe = null;
    } else {
      await this.tween(step.ms || 1, (k) => { s.bgFade = k; });
    }
    s.bg = img; s.bgNext = null; s.bgFade = 1;
  }

  // HideBackground: con Motion Wipe* el fondo se va con la máscara (_Range 0->1);
  // sin Motion, fade normal.
  async hideBackground(step) {
    const s = this.state;
    const dir = WIPE_KEYS[step.motion];
    if (!s.bg) return;
    if (dir) {
      s.wipe = { dir, k: 0 };
      await this.tween(step.ms || 1, (k) => { s.wipe.k = k; });
      s.wipe = null;
      s.bg = null;
      s.bgFade = 0;
      return;
    }
    await this.fadeBg(0, step.ms || 1);
  }

  fadeBg(to, ms) {
    const s = this.state;
    return this.tween(ms || 1, (k) => { s.bgFade = 1 - (1 - to) * k; });
  }

  showDouble(step) {
    const left = this.images.get(this.pack.assets.bg[step.left]);
    const right = this.images.get(this.pack.assets.bg[step.right]);
    this.state.double = { left, right, leftOffset: step.leftOffset || 0, rightOffset: step.rightOffset || 0 };
    return this.tween(step.ms || 1, () => {});
  }

  tweenBgTint(step) {
    const s = this.state;
    const from = s.bgTint || { r: 255, g: 255, b: 255 };
    return this.tween(step.ms || 1, (k) => {
      s.bgTint = {
        r: Math.round(from.r + (step.r - from.r) * k),
        g: Math.round(from.g + (step.g - from.g) * k),
        b: Math.round(from.b + (step.b - from.b) * k),
      };
    });
  }

  // ------------------------------------------------------------------ stands

  standAsset(asset) {
    const id = asset.split('_').slice(0, 3).join('_');
    return { id, expr: asset.split('_').slice(3).join('_'), def: this.pack.assets.stand[id] };
  }

  spriteFor(id, expr) {
    const key = `${id}|${expr}`;
    if (this.spriteCache.has(key)) return this.spriteCache.get(key);
    const def = this.pack.assets.stand[id];
    if (!def) return null;
    const base = this.images.get(def.base);
    const patch = this.images.get(def.patches[expr] || '');
    if (!base) return null;
    const [l, t, w, h] = def.rects.alpha;
    const [el, et] = def.rects.expr;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.drawImage(base, 0, 0);
    if (patch) g.drawImage(patch, el, et);
    this.spriteCache.set(key, c);
    return c;
  }

  async showStand(step) {
    const { id, expr, def } = this.standAsset(step.asset);
    if (!def) return [];
    const sprite = this.spriteFor(id, expr);
    const s = this.state;
    const pos = step.pos || 'Center';
    const target = POSITION_X[pos] ?? 0;
    const prev = s.stands.get(pos);

    // Mismo personaje con otra expresión: se reutiliza la ranura.
    if (prev && prev.id === id) {
      prev.sprite = sprite;
      prev.asset = step.asset;
      prev.expr = expr;
      if (step.z) prev.z = step.z;
      return this.tween(step.ms || 1, () => {});
    }

    // Otro personaje en una posición ocupada: el original usa UNA ranura por
    // posición (AdvCharacterController.advCharacterDic), no apila. Medido: 23.144
    // reemplazos de este tipo en 2.634 de 3.986 escenas (66,1 %). El que entra
    // hereda el alpha para no dejar un hueco durante el fade.
    // ShowMotion: Left/Right/Up/Down entran deslizándose 144 px desde ese lado
    // con fade 0→1; None entra sólo con fade. (UITween.In, dir 0..3.)
    const mv = motionDelta(step.motion);
    const baseY = step.sit ? 18 : 0;
    const alpha0 = (mv.dx || mv.dy) ? 0 : (prev ? prev.alpha : 0);
    if (prev) s.stands.delete(pos);
    const st = {
      key: pos, id, asset: step.asset, expr, sprite, def,
      pos, x: target + mv.dx, y: baseY + mv.dy,
      z: step.z || 'Middle', alpha: alpha0, tint: null, shake: null, name: step.group,
    };
    s.stands.set(pos, st);
    const x0 = st.x, y0 = st.y;
    return this.tween(step.ms || 1, (k) => {
      st.alpha = alpha0 + (1 - alpha0) * k;
      st.x = x0 + (target - x0) * k;
      st.y = y0 + (baseY - y0) * k;
    });
  }

  // AdvCharacterBase.Talk(bool): el que habla queda a color (1.0); el resto, a 0.5.
  talk(step) {
    const pos = ['Left', 'Center', 'Right'];
    for (let i = 0; i < 3; i++) {
      const st = this.state.stands.get(pos[i]);
      if (st) st.talk = !!step.bits[i];
    }
  }

  standsAt(pos) {
    return [...this.state.stands.values()].filter((s) => s.pos === pos);
  }

  async hideStand(step) {
    const targets = step.pos === 'All' ? [...this.state.stands.values()] : this.standsAt(step.pos);
    if (!targets.length) return;
    // HideMotion: Left/Right/Up/Down salen deslizándose 144 px hacia ese lado
    // con fade 1→0; None sale sólo con fade. (UITween.Out.)
    const mv = motionDelta(step.motion);
    await Promise.all(targets.map((st) => {
      const a0 = st.alpha, x0 = st.x, y0 = st.y;
      return this.tween(step.ms || 1, (k) => {
        st.alpha = a0 * (1 - k);
        st.x = x0 + mv.dx * k;
        st.y = y0 + mv.dy * k;
      });
    }));
    targets.forEach((st) => this.state.stands.delete(st.key));
  }

  async moveStand(step) {
    const from = POSITION_X[step.from] ?? 0;
    const to = POSITION_X[step.to];
    if (to === undefined || !step.to) return; // sin destino no hay nada que mover
    const s = this.state;
    const targets = [...s.stands.values()].filter((st) => Math.abs(st.x - from) < 1);
    if (!targets.length) return;
    await Promise.all(targets.map((st) => {
      const x0 = st.x;
      return this.tween(step.ms || 1, (k) => { st.x = x0 + (to - x0) * k; });
    }));
    // la ranura viaja con el personaje; si el destino estaba ocupado, se reemplaza
    for (const st of targets) {
      s.stands.delete(st.pos);
      if (s.stands.get(step.to) && s.stands.get(step.to) !== st) s.stands.delete(step.to);
      st.pos = step.to;
      st.key = step.to;
      s.stands.set(step.to, st);
    }
  }

  // Motions del original (おじぎ, 座る…). PROVISIONAL: sólo desplazamiento vertical.
  async motionStand(step) {
    const targets = this.standsAt(step.pos);
    if (!targets.length) return;
    const motion = step.motion || '';
    const o1 = Number(step.opts && step.opts[0]);
    const o3 = Number(step.opts && step.opts[2]);
    const dur = Number.isFinite(o3) && o3 > 0 ? o3 * 1000 : 300;

    // Nota: el eje y el signo de 移動/座る salen de los datos (Center +100 y Right −50
    // acercándose; 座る con −100). Las curvas de ポップ/おじぎ/横揺れ son inferidas.
    switch (motion) {
      case '移動': {
        const dx = Number.isFinite(o1) ? o1 : 0;
        await Promise.all(targets.map((st) => {
          const x0 = st.x;
          return this.tween(dur, (k) => { st.x = x0 + dx * k; });
        }));
        return;
      }
      case '座る':
      case '立つ': {
        const dy = Number.isFinite(o1) ? -o1 : (motion === '座る' ? 100 : -100);
        await Promise.all(targets.map((st) => {
          const y0 = st.y;
          return this.tween(dur, (k) => { st.y = y0 + dy * k; });
        }));
        return;
      }
      case 'ポップ': {
        await Promise.all(targets.map((st) => {
          const s0 = st.scale || 1;
          return this.tween(180, (k) => { st.scale = s0 * (1 + 0.06 * Math.sin(Math.PI * k)); });
        }));
        return;
      }
      case 'おじぎ': {
        await Promise.all(targets.map(async (st) => {
          const y0 = st.y;
          await this.tween(220, (k) => { st.y = y0 + 26 * k; });
          await this.tween(320, (k) => { st.y = y0 + 26 * (1 - k); });
        }));
        return;
      }
      case '横揺れ':
      case '振動': {
        const amp = motion === '横揺れ' ? 14 : 4;
        await Promise.all(targets.map(() => this.shakeStand({ pos: step.pos, px: amp, ms: dur })));
        return;
      }
      case '微動': {
        await Promise.all(targets.map((st) => {
          const y0 = st.y;
          return this.tween(260, (k) => { st.y = y0 + 4 * Math.sin(Math.PI * k); });
        }));
        return;
      }
      case '左突き':
      case '右突き': {
        const dx = motion === '左突き' ? -40 : 40;
        await Promise.all(targets.map(async (st) => {
          const x0 = st.x;
          await this.tween(120, (k) => { st.x = x0 + dx * k; });
          await this.tween(220, (k) => { st.x = x0 + dx * (1 - k); });
        }));
        return;
      }
      default:
        return;
    }
  }

  shakeStand(step) {
    if (this.fastForward) return Promise.resolve();
    const targets = this.standsAt(step.pos);
    const t0 = performance.now();
    return new Promise((resolve) => {
      const tick = () => {
        if (!this.running) return resolve();
        const t = (performance.now() - t0) / Math.max(1, step.ms);
        if (t >= 1) { targets.forEach((st) => { st.shake = 0; }); return resolve(); }
        const off = Math.sin(t * Math.PI * 8) * step.px * (1 - t);
        targets.forEach((st) => { st.shake = off; });
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  tintStand(step) {
    const targets = this.standsAt(step.pos);
    return Promise.all(targets.map((st) => this.tween(step.ms || 1, (k) => {
      st.tint = {
        r: 255 + (step.r - 255) * k,
        g: 255 + (step.g - 255) * k,
        b: 255 + (step.b - 255) * k,
      };
    })));
  }

  swapStand(step) {
    const a = this.standsAt(step.a)[0];
    const b = this.standsAt(step.b)[0];
    if (!a || !b) return;
    const s = this.state;
    return this.tween(step.ms || 1, (k) => {
      const ax = a.x, bx = b.x;
      a.x = ax + (bx - ax) * k;
      b.x = bx + (ax - bx) * k;
    }).then(() => {
      // con una ranura por posición hay que intercambiar también las claves
      s.stands.delete(step.a);
      s.stands.delete(step.b);
      a.pos = step.b; a.key = step.b;
      b.pos = step.a; b.key = step.a;
      s.stands.set(step.b, a);
      s.stands.set(step.a, b);
    });
  }

  // ------------------------------------------------------------------ CG

  async eventCg(step) {
    const s = this.state;
    if (step.cmd === 'ShowEventCg' || step.cmd === 'FastZoomInEventCG') {
      const rel = this.pack.assets.cg[step.asset];
      const img = this.images.get(rel);
      if (!img) return;
      s.cg = { img, alpha: 0, scale: 1, x: 640, y: 360, stare: false };
      await this.tween(step.ms || 1, (k) => { s.cg.alpha = k; });
      if (step.cmd === 'FastZoomInEventCG') {
        s.cg.scale = step.rate || 1.2;
        s.cg.x = step.x || 640;
        s.cg.y = step.y || 360;
      }
      return;
    }
    if (!s.cg) return;
    if (step.cmd === 'HideEventCg') {
      const cg = s.cg;
      await this.tween(step.ms || 1, (k) => { cg.alpha = 1 - k; });
      s.cg = null;
      return;
    }
    if (step.cmd === 'StareEventCG') { s.cg.stare = true; return; }
    if (step.cmd === 'EndStareEventCG') { s.cg.stare = false; return; }
    if (step.cmd === 'ZoomInEventCG') {
      const cg = s.cg;
      const from = cg.scale;
      const to = step.rate || 1.2;
      if (step.x) cg.x = step.x;
      if (step.y) cg.y = step.y;
      return this.tween(step.ms || 1, (k) => { cg.scale = from + (to - from) * k; });
    }
    if (step.cmd === 'ZoomOutEventCG') {
      const cg = s.cg;
      const from = cg.scale;
      return this.tween(step.ms || 1, (k) => { cg.scale = from + (1 - from) * k; });
    }
  }

  // ------------------------------------------------------------------ efectos

  async flash(step) {
    const s = this.state;
    s.flash = { r: step.r, g: step.g, b: step.b, alpha: 0 };
    if (step.cmd === 'ScreenFlashIn') {
      return this.tween(step.ms || 1, (k) => { s.flash.alpha = k; });
    }
    if (step.cmd === 'ScreenFlashOut') {
      s.flash.alpha = 1;
      return this.tween(step.ms || 1, (k) => { s.flash.alpha = 1 - k; });
    }
    // ScreenFlash = entra y sale
    await this.tween(step.inMs || 1, (k) => { s.flash.alpha = k; });
    await this.tween(step.outMs || 1, (k) => { s.flash.alpha = 1 - k; });
    s.flash.alpha = 0;
  }

  shakeScreen(step) {
    const s = this.state;
    s.shake = { amp: step.px, t0: performance.now(), dur: Math.max(1, step.ms) };
    return this.tween(step.ms || 1, () => {});
  }

  // ------------------------------------------------------------------ audio

  playBgm(step) {
    if (this.noAudio) return;
    const rel = this.pack.assets.bgm[step.asset];
    if (!rel) return;
    if (this.bgmEl) { this.bgmEl.pause(); this.bgmEl = null; }
    const el = audio(rel);
    el.loop = true;
    el.volume = step.ms > 0 ? 0 : AUDIO.bgm;
    el.play().catch(() => {});
    this.bgmEl = el;
    if (step.ms > 0) {
      return this.tween(step.ms, (k) => { el.volume = AUDIO.bgm * k; });
    }
  }

  async stopBgm(ms) {
    const el = this.bgmEl;
    if (!el) return;
    if (ms > 0) await this.tween(ms, (k) => { el.volume = AUDIO.bgm * (1 - k); });
    el.pause();
    this.bgmEl = null;
  }

  startLoopSe(step) {
    if (this.noAudio) return;
    const rel = this.pack.assets.se[step.asset];
    if (!rel) return;
    this.stopLoopSe();
    const el = audio(rel);
    el.loop = true;
    el.volume = AUDIO.se;
    el.play().catch(() => {});
    this.loopSe = el;
  }

  stopLoopSe() {
    if (this.loopSe) { this.loopSe.pause(); this.loopSe = null; }
  }

  playVoice(asset) {
    if (this.noAudio) return;
    const rel = this.pack.assets.voice[asset];
    if (!rel) return;
    if (this.voiceEl) this.voiceEl.pause();
    const el = new Audio(assetUrl(rel));
    el.volume = AUDIO.voice;
    el.play().catch(() => {});
    this.voiceEl = el;
  }

  // ------------------------------------------------------------------ mensaje

  async showPlace(text) {
    const s = this.state;
    s.place = { text, alpha: 0, until: performance.now() + 2600 };
    await this.tween(300, (k) => { s.place.alpha = k; });
  }

  hideMessage(ms) {
    const s = this.state;
    if (!s.msg.visible) return;
    return this.tween(ms || 1, (k) => { s.msg.alpha = 1 - k; }).then(() => {
      s.msg.visible = false;
      s.msg.alpha = 0;
      s.msg.text = '';
    });
  }

  presentSay(step) {
    const s = this.state;
    const m = s.msg;
    const wasOpen = m.visible && m.alpha > 0 && m.type === (step.type || 'Talk');
    m.visible = true;
    m.alpha = 1;
    m.name = step.name || '';
    m.type = step.type || 'Talk';
    m.text = step.text || '';
    m.units = this.unitsOf(m.text);
    m.shown = 0;
    m.typing = true;
    m.t0 = performance.now();
    // CalcDisplayTime: 0.1 * L * L * 0.01 = 0.001 * L² segundos
    m.duration = TYPE.k * m.units.length * m.units.length * 1000;
    const openMs = (step.openMs || 0) * this.windowTimeScale;
    this.windowTimeScale = 1;
    if (openMs > 0 && !wasOpen) {
      m.alpha = 0;
      this.tween(openMs, (k) => { m.alpha = k; });
    }
    if (step.voice) this.playVoice(step.voice);
    if (this.fastForward || this.skip || m.duration <= 0) { m.shown = m.units.length; m.typing = false; }
    if (m.text) {
      this.history.push({
        name: m.name,
        lines: this.wrap(this.ctx, m.text.replace(SPRITE_TAG, ''), 640),
      });
    }
  }

  async say(step) {
    const m = this.state.msg;
    this.presentSay(step);
    await this.waitAdvance();
    m.typing = false;
    if (this.voiceEl) this.voiceEl.pause();
    // La ventana NO se cierra acá: en el original sigue abierta entre líneas y
    // sólo se oculta con HideMessageWindow (op `msgHide`).
  }

  // ------------------------------------------------------------------ render

  tween(ms, fn) {
    if (this.fastForward) { fn(1); return Promise.resolve(); }
    const dur = Math.max(1, ms / this.timeScale);
    const t0 = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        if (!this.running) return resolve();
        const k = Math.min(1, (now - t0) / dur);
        fn(k);
        if (k < 1) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  update(dt, now) {
    const m = this.state.msg;
    if (m.visible && m.typing && m.units) {
      if (this.skip) {
        m.shown = m.units.length;
        m.typing = false;
      } else {
        // GetDisplayCharacterCount: floor(clamp((t - t0) / duration, 0, 1) * L)
        const p = m.duration > 0 ? Math.min(1, Math.max(0, (now - m.t0) / m.duration)) : 1;
        const chars = Math.floor(p * m.units.length);
        m.shown = Math.min(m.units.length, chars);
        if (p >= 1) m.typing = false;
      }
    }
    const k = Math.min(1, dt / 100); // MainMenuControl.MoveTime = 0.1 s
    this.menuOpen += (this.menuTarget - this.menuOpen) * k;
    if (Math.abs(this.menuTarget - this.menuOpen) < 0.002) this.menuOpen = this.menuTarget;
  }

  // ------------------------------------------------------------------ entrada

  hitTest(x, y) {
    if (this.logOpen) return 'log';
    const hb = hamburgerRect(this.menuOpen);
    if (hb && x >= hb[0] && x <= hb[0] + hb[2] && y >= hb[1] && y <= hb[1] + hb[3]) return 'menu';
    if (this.menuOpen > 0.5) {
      const openX = 1280 - 179 * this.menuOpen;
      for (let i = 0; i < MENU_ITEMS.length; i++) {
        const r = menuItemRect(i, openX);
        if (r && x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]) return MENU_ITEMS[i].id;
      }
    }
    return null;
  }

  handleClick(x, y) {
    if (this.logOpen) { this.logOpen = false; return true; }
    const hit = this.hitTest(x, y);
    if (hit === 'menu') { this.menuTarget = this.menuTarget ? 0 : 1; return true; }
    if (hit) {
      this.onMenu(hit);
      return true;
    }
    if (this.menuTarget) { this.menuTarget = 0; return true; }
    return false;
  }

  onMenu(id) {
    switch (id) {
      // AdvPlayer.OnAuto: alterna `!IsAutoMode`; OnSkip: activa skip y apaga auto
      // Al encender hay que liberar la espera en curso: el paso actual ya estaba
      // bloqueado en waitAdvance() y no vuelve a consultar el modo.
      // En el juego la franja se cierra sola al elegir auto o skip.
      case 'auto':
        this.auto = !this.auto;
        if (this.auto) { this.setSkip(false); this.releaseAdvance(); }
        this.menuTarget = 0;
        break;
      case 'skip':
        this.setSkip(!this.skip);
        if (this.skip) { this.auto = false; this.releaseAdvance(); }
        this.menuTarget = 0;
        break;
      case 'erase': this.uiHidden = !this.uiHidden; break;
      case 'log': this.openLog(); break;
      case 'sceneskip': this.onExit && this.onExit(); break;
      case 'option': this.onSettings && this.onSettings(); break;
      default: break;
    }
  }

  // AdvPlayer.SetSkipMode: Time.timeScale = skipModeTimeScale (3.0) o defaultTimeScale
  setSkip(on) {
    this.skip = !!on;
    this.timeScale = this.skip ? SKIP.timeScale : 1;
  }

  openLog() {
    this.logEntries = this.history.slice(-40);
    this.logScroll = 0;
    this.logOpen = true;
  }

  handleMove(x, y) {
    if (this.logOpen) return;
    this.hoverItem = this.hitTest(x, y);
  }

  handleWheel(dy) {
    if (!this.logOpen) return false;
    const total = this.logEntries.reduce((n, e) => n + (e.name ? 26 : 0) + e.lines.length * 30 + 14, 0);
    this.logScroll = Math.max(0, Math.min(Math.max(0, total - 600), this.logScroll + Math.sign(dy) * 60));
    return true;
  }

  render(now) {
    const ctx = this.ctx;
    const s = this.state;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, CANVAS.w, CANVAS.h);

    ctx.save();
    if (s.shake.amp > 0) {
      const t = (now - s.shake.t0) / s.shake.dur;
      if (t >= 1) s.shake.amp = 0;
      else {
        const a = s.shake.amp * (1 - t);
        ctx.translate((Math.random() - 0.5) * 2 * a, (Math.random() - 0.5) * 2 * a);
      }
    }
    if (s.drawMode === 'sepia') ctx.filter = 'sepia(0.85)';
    if (s.drawMode === 'grayscale') ctx.filter = 'grayscale(1)';

    this.drawBackground(ctx);

    const stands = [...s.stands.values()].sort((a, b) => Z_ORDER[a.z] - Z_ORDER[b.z]);
    for (const st of stands) if (Z_ORDER[st.z] < 1) this.drawStand(ctx, st);
    if (s.cg) this.drawCg(ctx);
    for (const st of stands) if (Z_ORDER[st.z] >= 1) this.drawStand(ctx, st);

    ctx.filter = 'none';
    ctx.restore();

    if (s.flash.alpha > 0) {
      ctx.fillStyle = `rgba(${s.flash.r},${s.flash.g},${s.flash.b},${s.flash.alpha})`;
      ctx.fillRect(0, 0, CANVAS.w, CANVAS.h);
    }
    this.drawPlace(ctx, now);
    this.drawMessage(ctx, now);
    // indicador de modo (auto / skip): AdvPlayer.AutoMark / SkipMark, abajo a la derecha
    uiMarks(ctx, { auto: this.auto && !this.logOpen, skip: this.skip && !this.logOpen });

    // menú lateral + hamburguesa
    if (!this.logOpen) {
      uiMenu(ctx, {
        open: this.menuOpen,
        hover: this.hoverItem,
        auto: this.auto,
        skip: this.skip,
      });
    }

    if (this.logOpen) {
      uiLog(ctx, { entries: this.logEntries, scroll: this.logScroll });
    }
    if (this.debug) this.drawDebug(ctx);
    if (this.overlay) this.overlay(ctx);
  }

  drawDebug(ctx) {
    {
      ctx.font = '16px monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(8, 630, 520, 34);
      ctx.fillStyle = '#0f0';
      const bginfo = `bg=${this.state.bg ? 1 : 0} fade=${this.state.bgFade.toFixed(2)} ` +
        `stands=${this.state.stands.size} ff=${this.fastForward ? 1 : 0} fz=${this.freezeAt}`;
      ctx.fillText(`paso ${this.index}/${this.pack.steps.length} ${bginfo}`, 14, 652);
    }
  }

  drawHud(ctx) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#000';
    ctx.fillRect(16, 14, 52, 44);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(16.5, 14.5, 51, 43);
    ctx.fillStyle = '#fff';
    ctx.font = `22px ${FONT}, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('←', 42, 44);
    ctx.restore();
  }

  drawBackground(ctx) {
    const s = this.state;
    if (s.double) {
      const { left, right, leftOffset, rightOffset } = s.double;
      if (left) ctx.drawImage(left, 0, 0, 640, 720, leftOffset, 0, 640, 720);
      if (right) ctx.drawImage(right, 640, 0, 640, 720, 640 + rightOffset, 0, 640, 720);
      return;
    }
    if (s.wipe && s.bg) {
      // Show: el nuevo (bgNext) abajo y el viejo enmascarado encima.
      // Hide: el fondo actual enmascarado sobre el negro del canvas.
      if (s.bgNext) ctx.drawImage(s.bgNext, 0, 0, CANVAS.w, CANVAS.h);
      this.drawWipeLayer(ctx, s.bg, s.wipe.k, s.wipe.dir);
      return;
    }
    if (!s.bg) return;
    if (s.bgNext) {
      ctx.globalAlpha = 1;
      ctx.drawImage(s.bg, 0, 0, CANVAS.w, CANVAS.h);
      ctx.globalAlpha = s.bgFade;
      ctx.drawImage(s.bgNext, 0, 0, CANVAS.w, CANVAS.h);
      ctx.globalAlpha = 1;
    } else {
      ctx.globalAlpha = s.bgFade;
      const tinted = s.bgTint ? this.tint(s.bg, s.bgTint) : s.bg;
      ctx.drawImage(tinted, 0, 0, CANVAS.w, CANVAS.h);
      ctx.globalAlpha = 1;
    }
  }

  // máscara de un wipe: alfa de la textura original (1280x720, gradiente lineal)
  wipeMask(dir) {
    if (this.wipeMasks.has(dir)) return this.wipeMasks.get(dir);
    const img = uiSprite(dir);
    let entry = null;
    if (img) {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || CANVAS.w;
      c.height = img.naturalHeight || CANVAS.h;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const alpha = new Uint8ClampedArray(c.width * c.height);
      for (let i = 0, j = 3; i < alpha.length; i++, j += 4) alpha[i] = d[j];
      entry = { w: c.width, h: c.height, alpha };
    }
    this.wipeMasks.set(dir, entry);
    return entry;
  }

  // Custom/TransitionPicture: out.a = color.a * saturate(mask - (2*_Range - 1)).
  drawWipeLayer(ctx, img, k, dir) {
    const m = this.wipeMask(dir);
    if (!m) return;
    if (!this.wipeTmp) {
      this.wipeTmp = document.createElement('canvas');
      this.wipeTmp.width = CANVAS.w; this.wipeTmp.height = CANVAS.h;
      this.wipeMaskCv = document.createElement('canvas');
      this.wipeMaskCv.width = CANVAS.w; this.wipeMaskCv.height = CANVAS.h;
      this.wipeImgData = this.wipeMaskCv.getContext('2d').createImageData(CANVAS.w, CANVAS.h);
    }
    const W = CANVAS.w, H = CANVAS.h;
    const thr = 2 * k - 1;
    const out = this.wipeImgData.data;
    const src = m.alpha;
    const sw = m.w, sh = m.h;
    for (let y = 0; y < H; y++) {
      const sy = sh === H ? y : Math.min(sh - 1, Math.floor(y * sh / H));
      const srow = sy * sw;
      let o = y * W * 4 + 3;
      for (let x = 0; x < W; x++, o += 4) {
        const sx = sw === W ? x : Math.min(sw - 1, Math.floor(x * sw / W));
        let v = src[srow + sx] / 255 - thr;
        if (v < 0) v = 0; else if (v > 1) v = 1;
        out[o] = v * 255;
      }
    }
    const mg = this.wipeMaskCv.getContext('2d');
    mg.putImageData(this.wipeImgData, 0, 0);
    const tg = this.wipeTmp.getContext('2d');
    tg.globalCompositeOperation = 'source-over';
    tg.clearRect(0, 0, W, H);
    tg.drawImage(img, 0, 0, W, H);
    tg.globalCompositeOperation = 'destination-in';
    tg.drawImage(this.wipeMaskCv, 0, 0);
    tg.globalCompositeOperation = 'source-over';
    ctx.drawImage(this.wipeTmp, 0, 0);
  }

  drawStand(ctx, st) {
    if (!st.sprite) return;
    const [l, t] = st.def.rects.alpha;
    const dark = st.talk === false ? 0.5 : 1;
    let col = st.tint;
    if (dark < 1) {
      const b = col || { r: 255, g: 255, b: 255 };
      col = { r: b.r * dark, g: b.g * dark, b: b.b * dark };
    }
    const img = col ? this.tint(st.sprite, col) : st.sprite;
    const s = st.scale || 1;
    ctx.globalAlpha = st.alpha;
    if (s === 1) {
      ctx.drawImage(img, l + st.x + (st.shake || 0), t + st.y);
    } else {
      const w = img.width * s;
      const h = img.height * s;
      ctx.drawImage(img, l + st.x + (st.shake || 0) + (img.width - w) / 2,
        t + st.y + (img.height - h) / 2, w, h);
    }
    ctx.globalAlpha = 1;
  }

  drawCg(ctx) {
    const cg = this.state.cg;
    const w = CANVAS.w * cg.scale;
    const h = CANVAS.h * cg.scale;
    const x = cg.x - (cg.x / CANVAS.w) * w;
    const y = cg.y - (cg.y / CANVAS.h) * h;
    ctx.globalAlpha = cg.alpha;
    ctx.drawImage(cg.img, x, y, w, h);
    ctx.globalAlpha = 1;
  }

  tint(src, rgb) {
    const key = `${src.width}x${src.height}|${Math.round(rgb.r)},${Math.round(rgb.g)},${Math.round(rgb.b)}`;
    if (this.tintCache.has(key)) return this.tintCache.get(key);
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = `rgb(${Math.round(rgb.r)},${Math.round(rgb.g)},${Math.round(rgb.b)})`;
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(src, 0, 0);
    this.tintCache.set(key, c);
    return c;
  }

  drawPlace(ctx, now) {
    const p = this.state.place;
    if (!p.text || p.alpha <= 0 || this.uiHidden || this.logOpen) return;
    const remain = p.until - now;
    if (remain <= 0) { p.alpha = 0; return; }
    const a = remain < 400 ? Math.max(0, remain / 400) : p.alpha;
    uiPlace(ctx, p.text, a);
  }

  drawMessage(ctx, now) {
    const m = this.state.msg;
    if (!m.visible || m.alpha <= 0 || this.uiHidden || this.logOpen) return;
    const lines = this.layout(ctx, m.units || [], 640, m.shown);
    uiMessage(ctx, {
      type: m.type,
      name: m.name,
      lines,
      alpha: m.alpha,
      opacity: this.windowOpacity,
      // al abrir el menú, la ventana se corre a la izquierda el ancho de la franja (179 px)
      shift: -179 * this.menuOpen,
      waiting: !m.typing && (this.frozen || !this.fastForward),
    });
  }

  roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  }

  wrap(ctx, text, maxWidth) {
    const out = [];
    for (const raw of text.split('\n')) {
      let line = '';
      for (const ch of raw) {
        const test = line + ch;
        if (ctx.measureText(test).width > maxWidth && line) {
          out.push(line);
          line = ch;
        } else {
          line = test;
        }
      }
      out.push(line);
    }
    return out;
  }

  /** Texto → unidades: un carácter por unidad, o un sprite inline (`{ sprite }`). */
  unitsOf(text) {
    const s = String(text || '');
    const out = [];
    let i = 0;
    while (i < s.length) {
      if (s.startsWith('<sprite=', i)) {
        const m = /^<sprite=(\d+)>/.exec(s.slice(i));
        if (m) {
          out.push({ sprite: Number(m[1]) });
          i += m[0].length;
          continue;
        }
      }
      out.push({ ch: s[i] });
      i += 1;
    }
    return out;
  }

  /**
   * Maqueta unidades en líneas que caben en maxWidth y revela sólo las primeras
   * `limit` (efecto de tipeo). Devuelve arrays de segmentos para ui.js.
   */
  layout(ctx, units, maxWidth, limit) {
    const lines = [[]];
    const max = Math.min(limit ?? units.length, units.length);
    let w = 0;
    for (let i = 0; i < max; i++) {
      const u = units[i];
      if (u.ch === '\n') {
        lines.push([]);
        w = 0;
        continue;
      }
      const uw = u.sprite === undefined ? ctx.measureText(u.ch).width : SPRITE_SIZE;
      if (w + uw > maxWidth && lines[lines.length - 1].length) {
        lines.push([]);
        w = 0;
      }
      lines[lines.length - 1].push(u);
      w += uw;
    }
    return lines;
  }
}