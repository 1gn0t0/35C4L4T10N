// Ajustes del visor. Todo lo que es "calibración" vive acá y no en el código.

export const CANVAS = { w: 1280, h: 720 };

// Posiciones de stand. Calibrado contra la captura 0006 (dos personajes) y 0005 (centro):
// Center cierra a ±2 px; Left/Right quedan a ±1 px con el offset de 320.
export const POSITION_X = { Left: -320, Center: 0, Right: 320, All: 0 };

// Ventana de mensaje. PROVISIONAL hasta tener referencia visual del original.
export const WINDOW = {
  x: 96, y: 512, w: 1088, h: 176,
  radius: 6,
  fill: 'rgba(0, 0, 0, 0.74)',
  stroke: 'rgba(255, 255, 255, 0.22)',
  namePlate: { x: 128, y: 470, w: 300, h: 44 },
  text: { x: 136, y: 566, size: 30, lineHeight: 44, maxWidth: 1008 },
  place: { y: 300, size: 34 },
};

// Velocidad de tipeo (caracteres por segundo) y espera del modo auto.
export const TEXT = { cps: 28, autoBase: 900, autoPerChar: 45 };

// Valores leídos del binario (AdvMessageWindowController..cctor copia 4 floats
// de la constante 0x2743000: 3.0 / 0.1 / 0.3 / 0.3 a los campos
// AutoModeMaxInterval, MaxIntervalForCharacterDisplay, ShowWindowTime y
// HideWindowTime) y de AdvPlayer.skipModeTimeScale (serializado = 3.0).
// El intervalo de auto se calcula en el código como `longitud * 3.0 * 0.01`.
// Tipeo: AdvMessageTextController.CalcDisplayTime = 0.1 * L * L * 0.01 = 0.001·L² s
// Auto: IsEndAutoWait = 0.03 s por carácter DESPUÉS de terminar el texto, y sólo
// avanza si la voz ya terminó (AdvMessageTextController.UpdateAutoMode).
export const TYPE = { k: 0.001 };
export const AUTO = { perChar: 0.03, userScale: 1 };
export const SKIP = { timeScale: 3.0 };

export const AUDIO = { bgm: 0.55, se: 0.8, voice: 1.0 };

export const FONT = 'DFUD';

export const SCREEN_FADE = 220;