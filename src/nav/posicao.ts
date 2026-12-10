import {HYB_CONFIRM_WINDOW_MS, HYB_FRAME_JUMP, HYB_IDLE_MS, HYB_MAX_SCALE, HYB_MIN_RECENT_MOVE, HYB_MIN_SCALE, HYB_NO_STEP_ACCEPT, START_LOCK_MAX_MS, START_SETTLE_MS} from './constantes'
import {keys, state} from './estado'
import {normalizeAngle, rotateY} from './matematica'
import {ensureStepSensors, resolvePositionMode, stopStepListener, updateStepUi} from './passos'
import {updateTrackingBanner} from './tracking'

// -----------------------------------------------------------------------------
// Posição no mapa: calibração (ponto de partida / QR code) e modo de posição
// (SLAM, passos ou híbrido)
// -----------------------------------------------------------------------------

// 4-. Alinhamento ao ponto de partida do editor. Enquanto o tracking
// arranca/calibra, a posição fica presa ao ponto de partida (a diferença
// é guardada como offset). Fixa-se quando o tracking fica "normal", ao fim
// de START_LOCK_MAX_MS, ou logo que se usem as teclas no simulador.
// 4-Q. Calibração por QR code: a posição atual passa a ser a da estação
// (e a direção, se qrAlinharDirecao), ajustando a transformação
// tracking -> mapa.
// Devolve a pose da câmara já no referencial do mapa.
export const applyStartAndCalibration = (
  rawX: number, rawZ: number, rawFx: number, rawFz: number,
  now: number, qrAlinharDirecao: boolean
): {x: number, z: number, fx: number, fz: number} => {
  if (state.pendingCalib) {
    const c = state.pendingCalib
    state.pendingCalib = null
    if (c.yaw != null && qrAlinharDirecao !== false) {
      state.navYawFix = normalizeAngle(c.yaw - Math.atan2(rawFx, rawFz))
    }
    const r = rotateY(rawX, rawZ, state.navYawFix)
    state.startOffset = {x: c.x - r.x, z: c.z - r.z}
    state.startLocked = true
    state.pdrReady = false
    state.smoothReady = false
    state.lastPathStopKey = ''
    state.routeVisualDirty = true
    // Nova posição conhecida: volta a otimizar a ordem (se ainda não houve
    // check-ins nem escolhas manuais)
    if (state.checkedInKeys.size === 0 && !state.userManuallySelectedStop) {
      state.forceReoptimizeAfterQR = true
    }
    console.log('[navegacao-ar] calibrado em', c.label, c.x.toFixed(2), c.z.toFixed(2),
      'rumo', ((state.navYawFix * 180) / Math.PI).toFixed(1) + '°')
  }

  if (!state.startTickAt) state.startTickAt = now
  if (state.startPos && !state.startLocked) {
    // À espera do QR inicial: fica preso ao ponto de partida até à leitura
    const anyKey = !state.awaitingStartCalib && !!(keys.w || keys.a || keys.s || keys.d ||
      keys.q || keys.e || keys.arrowup || keys.arrowdown || keys.arrowleft || keys.arrowright)
    const r0 = rotateY(rawX, rawZ, state.navYawFix)
    state.startOffset = {x: state.startPos.x - r0.x, z: state.startPos.z - r0.z}
    const settled = now - state.startTickAt >= START_SETTLE_MS
    if (!state.awaitingStartCalib &&
      (anyKey || (settled && (state.trackingEverNormal || now - state.startTickAt >= START_LOCK_MAX_MS)))) {
      state.startLocked = true
      console.log('[navegacao-ar] alinhado ao ponto de partida; offset',
        state.startOffset.x.toFixed(2), state.startOffset.z.toFixed(2))
    }
  }
  {
    const r = rotateY(rawX, rawZ, state.navYawFix)
    rawX = r.x + state.startOffset.x
    rawZ = r.z + state.startOffset.z
    const d = rotateY(rawFx, rawFz, state.navYawFix)
    rawFx = d.x
    rawFz = d.z
  }
  return {x: rawX, z: rawZ, fx: rawFx, fz: rawFz}
}

// 4a. Modo de posição:
//  - slam:    posição do tracking AR
//  - passos:  só passos contados (rumo da câmara)
//  - hibrido: passos confirmados pelo SLAM. Um passo só conta se o SLAM
//    mostrar deslocação real (abanar o telemóvel no sítio é ignorado); o
//    SLAM só conta enquanto se anda (a deriva parado é ignorada); a
//    distância/direção de cada passo vêm do SLAM, limitadas a um intervalo
//    plausível; saltos de relocalização são ignorados; com tracking
//    limitado usa só os passos.
// Recebe a posição da câmara no mapa e devolve a posição a usar.
export const updatePositionMode = (
  rawX: number, rawZ: number, rawFx: number, rawFz: number, now: number,
  modoHibrido: boolean, modoPassos: boolean, comprimentoPasso: number
): {x: number, z: number} => {
  const posMode = resolvePositionMode(modoHibrido, modoPassos)
  const stepMode = posMode !== 'slam'
  const hybridMode = posMode === 'hibrido'
  if (stepMode !== state.stepModeActive || hybridMode !== state.hybridActive) {
    state.stepModeActive = stepMode
    state.hybridActive = hybridMode
    state.pdrReady = false
    console.log('[navegacao-ar] modo de posição:', posMode)
    if (stepMode) ensureStepSensors()
    else stopStepListener()
    updateTrackingBanner()
    updateStepUi()
  }
  if (stepMode) {
    if (!state.pdrReady) {
      // Começa na posição atual da câmara (ponto de partida do editor)
      state.pdrPos = {x: rawX, z: rawZ}
      state.pdrLastCam = {x: rawX, z: rawZ}
      state.pendingSteps = 0
      state.pdrReady = true
      state.slamCont = {x: rawX, z: rawZ}
      state.slamLastRaw = {x: rawX, z: rawZ}
      state.slamHist = []
      state.slamAnchor = {x: rawX, z: rawZ}
      state.hybridLastStepAt = now
    }

    // SLAM contínuo: acumula os deslocamentos de cada frame, exceto saltos
    // de relocalização (mais de HYB_FRAME_JUMP num só frame)
    if (hybridMode && state.slamLastRaw) {
      const ddx = rawX - state.slamLastRaw.x
      const ddz = rawZ - state.slamLastRaw.z
      if (Math.hypot(ddx, ddz) <= HYB_FRAME_JUMP) {
        state.slamCont.x += ddx
        state.slamCont.z += ddz
      }
      state.slamLastRaw = {x: rawX, z: rawZ}
      state.slamHist.push({t: now, x: state.slamCont.x, z: state.slamCont.z})
      while (state.slamHist.length > 2 && now - state.slamHist[0].t > HYB_IDLE_MS + 500) {
        state.slamHist.shift()
      }
    }
    // Simulador: as teclas WASD movem a câmara; esse movimento é aplicado
    // diretamente, para se poder testar sem acelerómetro.
    const keyMove = !!(keys.w || keys.a || keys.s || keys.d ||
      keys.arrowup || keys.arrowdown || keys.arrowleft || keys.arrowright)
    if (keyMove) {
      state.pdrPos.x += rawX - state.pdrLastCam.x
      state.pdrPos.z += rawZ - state.pdrLastCam.z
      // Movimento já aplicado: não volta a contar pelo SLAM
      state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
    }
    state.pdrLastCam = {x: rawX, z: rawZ}

    // Posição SLAM há HYB_CONFIRM_WINDOW_MS (para confirmar deslocação real)
    const slamAgo = (ms: number) => {
      let ref = state.slamHist[0] || {t: now, x: state.slamCont.x, z: state.slamCont.z}
      for (const h of state.slamHist) {
        if (now - h.t >= ms) ref = h
        else break
      }
      return ref
    }

    if (state.awaitingStartCalib) {
      state.pendingSteps = 0
      state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
    }
    if (state.pendingSteps > 0) {
      const stepLen = Math.max(0.3, comprimentoPasso || 0.7)
      const n = state.pendingSteps
      state.pendingSteps = 0
      state.hybridLastStepAt = now
      // Sem colisões: o utilizador pode "atravessar" a geometria do mapa, para
      // a posição nunca ficar presa nem dessincronizada do movimento real.
      // Só a rota (A*) contorna paredes e bloqueios.
      if (!hybridMode || state.trackingLimited) {
        // Só passos (ou tracking limitado no modo híbrido): rumo da câmara
        state.pdrPos.x += rawFx * stepLen * n
        state.pdrPos.z += rawFz * stepLen * n
        state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
      } else {
        const ref = slamAgo(HYB_CONFIRM_WINDOW_MS)
        const recent = Math.hypot(state.slamCont.x - ref.x, state.slamCont.z - ref.z)
        if (recent < HYB_MIN_RECENT_MOVE) {
          // O acelerómetro viu um "passo" mas o SLAM não viu deslocação:
          // abanar no sítio. Ignorado.
          state.hybridRejected += 1
          state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
        } else {
          // Distância e direção do SLAM desde o último movimento aceite,
          // limitadas a um intervalo plausível para n passos
          const vx = state.slamCont.x - state.slamAnchor.x
          const vz = state.slamCont.z - state.slamAnchor.z
          const dist = Math.hypot(vx, vz)
          const expected = stepLen * n
          const used = Math.min(expected * HYB_MAX_SCALE, Math.max(expected * HYB_MIN_SCALE, dist))
          const dirX = dist > 0.05 ? vx / dist : rawFx
          const dirZ = dist > 0.05 ? vz / dist : rawFz
          state.pdrPos.x += dirX * used
          state.pdrPos.z += dirZ * used
          state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
        }
      }
      updateStepUi()
    } else if (hybridMode && now - state.hybridLastStepAt > HYB_IDLE_MS) {
      // Sem passos: normalmente o utilizador está parado e a deriva do SLAM
      // é descartada. Exceção: deslocação SLAM consistente e grande (ex.:
      // passos suaves não detetados) com tracking normal é aceite.
      const ref = slamAgo(HYB_IDLE_MS)
      const recent = Math.hypot(state.slamCont.x - ref.x, state.slamCont.z - ref.z)
      if (!state.trackingLimited && recent >= HYB_NO_STEP_ACCEPT) {
        state.pdrPos.x += state.slamCont.x - state.slamAnchor.x
        state.pdrPos.z += state.slamCont.z - state.slamAnchor.z
        state.slamAnchor = {x: state.slamCont.x, z: state.slamCont.z}
        state.hybridLastStepAt = now
      } else {
        // Descarta a deriva mais antiga do que a janela
        state.slamAnchor = {x: ref.x, z: ref.z}
      }
    }
    rawX = state.pdrPos.x
    rawZ = state.pdrPos.z
  }
  return {x: rawX, z: rawZ}
}
