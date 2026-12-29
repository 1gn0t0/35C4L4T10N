# visor-github

Variante del visor enfocada en las **784 escenas `char_*_4` / `char_*_5`** ("Customer CG").
Abre directo en la grilla de miniaturas y, al hacer clic, baja la escena y la reproduce.

Los assets **no viven acá**: están en el repo
[`1gn0t0/35C4_H3R0`](https://github.com/1gn0t0/35C4_H3R0/tree/gh-pages), y este visor los consume
por `config.json` → `assetBase`.

## Reparto

| repo | contenido | cambia con el juego |
|---|---|---|
| **este visor** | `index.html`, `src/`, `assets/ui` (iconos del ADV), `assets/fonts`, `vendor/crunch`, `config.json` | no |
| **assets** | `bundles/` (3.363), `data/thumbs.json`, `data/atlas-0..1.webp`, `data/ccg_catalog.json`, `data/files.json` | sí |

La UI y la fuente son locales a propósito: vienen del APK y no dependen de la versión del juego.

## Cómo funciona

1. Al cargar se bajan **dos atlas** (`atlas-0.webp` 4,7 MB + `atlas-1.webp` 3,4 MB) y
   `thumbs.json` (172 KB). Con eso se dibujan **las 784 miniaturas de una**, sin tocar los bundles.
2. Cada celda es una escena. Al hacer clic: se baja su guion y sólo los bundles que usa
   (fondo, stands, CG, voz, música, SE), se decodifican en el navegador y arranca.
3. Al salir (menú del ADV o `Esc`) se libera **todo**: blobs, bundles parseados, imágenes
   decodificadas y las cachés del módulo de assets. Volver a entrar vuelve a bajar.

Paginación: 12 miniaturas por página (4×3) → 66 páginas. Flechas ←/→, los laterales o
los botones ◀ ▶. Son 3 filas y no 4 porque con 4 la última fila caía en y=678..822 sobre un
canvas de 720 (102 px fuera) y su título se pisaba con la paginación de y=706.

## Medido

- Grilla inicial: `thumbs.json` 172 KB + atlas 8,2 MB → 784 miniaturas.
- Escena `char_100_4`: **13 bundles / 14,9 MB en 1,69 s**, 288 pasos, 6 CG, 0 faltantes.
- Al salir: `modo=atlas`, sin player, `active=null`.

## Servir en local

```bash
python tools/serve.py 8127 visor-github
```

(El `serve.py` del proyecto acepta la carpeta como segundo argumento; `python -m http.server`
sirve `.js` como `text/plain` en Windows y los módulos no cargan.)

## Publicar

Es estático: subir `index.html`, `config.json`, `src/`, `assets/` y `vendor/` a GitHub Pages.
Si cambiás de repo de assets, se toca sólo `config.json`.

## Límites conocidos

- `raw.githubusercontent.com` tiene límite de peticiones y no es CDN: con muchas visitas conviene
  un bucket (R2/S3) y cambiar `assetBase`. **jsDelivr no sirve acá**: corta en 20 MB y hay bundles
  de hasta 21,28 MB.
- 3 recursos de sonido del juego no existen en el manifiesto WebGL: esas escenas reproducen sin
  ese efecto.
- Los efectos SpriteStudio (`standFx` / `fxScreen`) no se reproducen: dependen de prefabs de
  partículas del APK.