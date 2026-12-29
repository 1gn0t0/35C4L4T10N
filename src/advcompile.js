// Compilador de guion ADV: JSON crudo del juego → lista de pasos del player.
// Puerto fiel de compile_steps() de tools/build_scene.py (misma salida, mismos defaults).

export function sec(value, fallback = 0) {
  const n = Number(String(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, n);
}

export function ms(value) {
  return Math.round(sec(value) * 1000);
}

function int(value, fallback = 0) {
  return Math.trunc(sec(value, fallback));
}

const SKIP = new Set(['WaitMotion']);

// El texto se conserva tal cual: los tags `<sprite=N>` los dibuja el motor.
// Medido sobre los 3.986 guiones: 68.890 apariciones de `<sprite=0>` y ningún
// otro tag. El componente TMP del diálogo tiene asignado el sprite asset
// `message_mark_white` (2 glifos de 33x33), así que TMP sí dibuja un corazón.

export function compileSteps(cmds) {
  const steps = [];
  const n = cmds.length;
  let i = 0;
  while (i < n) {
    const c = cmds[i] || {};
    const m = c.Method || '';

    if (m === 'ShowMessageWindow') {
      let j = i + 1;
      let voice = c.Voice || '';
      if (j < n && cmds[j].Method === 'VOICE') { voice = cmds[j].Voice || voice; j++; }
      let text = '';
      if (j < n && cmds[j].Method === 'ShowMessage') { text = cmds[j].Message || ''; j++; }
      if (j < n && cmds[j].Method === 'WaitMotion') j++;
      steps.push({
        op: 'say', name: c.Name || '', name2: c.Name2 || '', type: c.Type || '',
        mark: c.VoiceMark || '', voice, text, openMs: ms(c.Time),
      });
      i = j;
      continue;
    }

    if (m === 'ShowMessage') {
      steps.push({
        op: 'say', name: '', name2: '', type: 'Message', mark: '',
        voice: '', text: c.Message || '', openMs: 0,
      });
      i++;
      if (i < n && cmds[i].Method === 'WaitMotion') i++;
      continue;
    }

    if (m === 'VOICE' || m === 'PlayVoice') {
      steps.push({ op: 'voice', asset: c.Voice || '' });
      i++;
      continue;
    }

    if (SKIP.has(m)) { i++; continue; }

    // Stand1/2/3 son "1"/"0" y marcan quien habla: Left / Center / Right.
    // AdvCharacterBase.Talk(true) -> color 1.0; Talk(false) -> 0.5 (si esta visible).
    // ClearTalkCharacter vuelve a Talk(true) en todos.
    if (m === 'TalkCharacter' || m === 'ClearTalkCharacter') {
      const raw = m === 'TalkCharacter' ? [c.Stand1, c.Stand2, c.Stand3] : ['1', '1', '1'];
      steps.push({ op: 'talk', bits: raw.map((b) => (Number(b) ? 1 : 0)) });
      i++;
      continue;
    }

    // ToUpper/ToLower: fijan en 1.5 / 0.5 el multiplicador de duracion de la
    // proxima apertura de ventana (AdvMessageWindowController +0x30; se consume
    // en ShowMessageWindow y se resetea a 1.0).
    if (m === 'ToUpper' || m === 'ToLower') {
      steps.push({ op: 'textCase', scale: m === 'ToUpper' ? 1.5 : 0.5 });
      i++;
      continue;
    }
    // HideMenu: SetActive(false) del GameObject del menu lateral.
    if (m === 'HideMenu') { steps.push({ op: 'menuHide' }); i++; continue; }

    if (m === 'HideMessageWindow') { steps.push({ op: 'msgHide', ms: ms(c.Time) }); i++; continue; }
    if (m === 'Wait') { steps.push({ op: 'wait', ms: ms(c.Time) }); i++; continue; }

    if (m === 'ShowBackground') {
      steps.push({ op: 'bg', asset: c.BackImage || '', ms: ms(c.Time), motion: c.Motion || 'None' });
      i++;
      continue;
    }
    if (m === 'HideBackground') {
      steps.push({ op: 'bgHide', ms: ms(c.Time), motion: c.Motion || 'None' });
      i++;
      continue;
    }
    if (m === 'ShowDoubleBackground' || m === 'ShowDoubleBackgroundOffset') {
      steps.push({
        op: 'bgDouble', left: c.LBackImage || '', right: c.RBackImage || '',
        leftOffset: int(c.LOffset), rightOffset: int(c.ROffset), ms: ms(c.Time),
      });
      i++;
      continue;
    }
    if (m === 'MulColorBackground') {
      steps.push({ op: 'bgTint', r: int(c.r, 255), g: int(c.g, 255), b: int(c.b, 255), ms: ms(c.Time) });
      i++;
      continue;
    }

    if (m === 'ShowStand' || m === 'ShowStandAndSit') {
      steps.push({
        op: 'standShow', asset: c.StandImage || '', pos: c.Position || 'Center',
        z: c.Z || 'Middle', ms: ms(c.Time), motion: c.Motion || 'None',
        group: c.GroupId || '', sit: m === 'ShowStandAndSit',
      });
      i++;
      continue;
    }
    if (m === 'HideStand') {
      steps.push({ op: 'standHide', pos: c.Position || 'All', ms: ms(c.Time), motion: c.Motion || 'None' });
      i++;
      continue;
    }
    if (m === 'MoveStand') {
      steps.push({ op: 'standMove', from: c.PositionFrom || '', to: c.PositionTo || '', ms: ms(c.Time) });
      i++;
      continue;
    }
    if (m === 'MotionStand') {
      steps.push({
        op: 'standMotion', pos: c.Position || 'Center', motion: c.Motion || '',
        opts: [c.Option1 || '', c.Option2 || '', c.Option3 || ''],
      });
      i++;
      continue;
    }
    if (m === 'ShakeStand') {
      steps.push({ op: 'standShake', pos: c.Position || 'Center', px: int(c.ShakePixel), ms: ms(c.Time) });
      i++;
      continue;
    }
    if (m === 'MulStand') {
      steps.push({
        op: 'standTint', pos: c.Position || 'Center',
        r: int(c.r, 255), g: int(c.g, 255), b: int(c.b, 255), ms: ms(c.Time),
      });
      i++;
      continue;
    }
    if (m === 'ShowStandEffect') {
      steps.push({ op: 'standFx', name: c.Name || '', pos: c.Position || 'Center', x: int(c.OffsetX), y: int(c.OffsetY) });
      i++;
      continue;
    }
    if (m === 'SwapStand') {
      steps.push({ op: 'standSwap', a: c.Position0 || '', b: c.Position1 || '', ms: ms(c.Time) });
      i++;
      continue;
    }

    if (m === 'ShowEventCg' || m === 'HideEventCg' || m === 'StareEventCG' || m === 'EndStareEventCG'
        || m === 'ZoomInEventCG' || m === 'ZoomOutEventCG' || m === 'FastZoomInEventCG') {
      steps.push({
        op: 'cg', cmd: m, asset: c.EventImage || '', ms: ms(c.Time), motion: c.Motion || 'None',
        x: int(c.PosX), y: int(c.PosY), rate: sec(c.Rate), blur: c.Blur || '',
      });
      i++;
      continue;
    }

    if (m === 'ShowScreenEffect' || m === 'ShowScreenEffectBack') {
      steps.push({
        op: 'fxScreen', name: c.Name || '', layer: m.endsWith('Back') ? 'back' : 'front',
        x: int(c.PosX), y: int(c.PosY), ms: ms(c.Time),
      });
      i++;
      continue;
    }

    if (m === 'ScreenFlash' || m === 'ScreenFlashIn' || m === 'ScreenFlashOut') {
      steps.push({
        op: 'flash', cmd: m, r: int(c.ColorR, 255), g: int(c.ColorG, 255), b: int(c.ColorB, 255),
        inMs: ms(c.InTime), outMs: ms(c.OutTime), ms: ms(c.Time),
      });
      i++;
      continue;
    }

    if (m === 'Shake') { steps.push({ op: 'shake', px: int(c.ShakePixel), ms: ms(c.Time) }); i++; continue; }

    if (m === 'SetDrawModeDefault' || m === 'SetDrawModeSepia' || m === 'SetDrawModeGrayscale') {
      steps.push({ op: 'drawMode', mode: m.replace('SetDrawMode', '').toLowerCase() });
      i++;
      continue;
    }

    if (m === 'PlayMusic' || m === 'StopMusic') {
      steps.push({ op: m === 'PlayMusic' ? 'bgm' : 'bgmStop', asset: c.Music || '', ms: ms(c.FadeTime) });
      i++;
      continue;
    }

    if (m === 'PlaySound' || m === 'PlayLoopSound' || m === 'StopLoopSound') {
      if (m === 'PlaySound') steps.push({ op: 'se', asset: c.Sound || '' });
      else if (m === 'PlayLoopSound') steps.push({ op: 'seLoop', asset: c.Sound || '' });
      else steps.push({ op: 'seLoopStop' });
      i++;
      continue;
    }

    if (m === 'ShowPlace') { steps.push({ op: 'place', text: c.PlaceName || '' }); i++; continue; }

    if (m === 'ShowStandFull') {
      steps.push({
        op: 'standFull', asset: c.StandFullImage || '',
        x: int(c.PosX), y: int(c.PosY), move: c.Move || '',
      });
      i++;
      continue;
    }

    if (m.startsWith('Endroll')) { steps.push({ op: 'endroll', which: m }); i++; continue; }

    steps.push({ op: 'unknown', method: m });
    i++;
  }
  return steps;
}

/** Recursos que consume una lista de pasos (equivalente a collect_assets). */
export function collectResources(steps) {
  const bg = new Set(), cg = new Set(), stand = new Set();
  const voice = new Set(), bgm = new Set(), se = new Set();
  for (const s of steps) {
    switch (s.op) {
      case 'bg': if (s.asset) bg.add(s.asset); break;
      case 'bgDouble':
        if (s.left) bg.add(s.left);
        if (s.right) bg.add(s.right);
        break;
      case 'cg': case 'standFull': if (s.asset) cg.add(s.asset); break;
      case 'standShow': if (s.asset) stand.add(s.asset); break;
      case 'say': case 'voice':
        if (s.voice) voice.add(s.voice);
        if (s.asset) voice.add(s.asset);
        break;
      case 'bgm': if (s.asset) bgm.add(s.asset); break;
      case 'se': case 'seLoop': if (s.asset) se.add(s.asset); break;
      default: break;
    }
  }
  return { bg, cg, stand, voice, bgm, se };
}

/** stand_11_8AEE967B_90ED → { group: 'stand_11_8AEE967B', expr: '90ED' } */
export function splitStand(resource) {
  const parts = String(resource).split('_');
  return {
    group: parts.slice(0, 3).join('_'),
    expr: parts.length > 3 ? parts.slice(3).join('_') : '',
  };
}