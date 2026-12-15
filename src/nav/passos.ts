import {state} from './estado'
import {positioning} from './posicionamento'

// -----------------------------------------------------------------------------
// Sensores de movimento (passos)
// -----------------------------------------------------------------------------
// Os passos detetados ajudam o SLAM (ver posicionamento.ts): calibram a escala
// e substituem o SLAM quando este fica parado ou limitado.

export type PositionMode = 'slam' | 'passos' | 'hibrido'

// Modo escolhido no editor (modoHibrido tem prioridade sobre modoPassos), com
// override opcional pelo URL: ?modo=hibrido | passos | slam
export const resolvePositionMode = (hybrid: boolean, steps: boolean): PositionMode => {
  try {
    const m = new URLSearchParams(window.location.search).get('modo')?.toLowerCase()
    if (m === 'hibrido' || m === 'híbrido' || m === 'hybrid') return 'hibrido'
    if (m === 'passos' || m === 'steps') return 'passos'
    if (m === 'slam') return 'slam'
  } catch {
    // ignora
  }
  if (hybrid) return 'hibrido'
  return steps ? 'passos' : 'slam'
}

// Cada amostra do acelerómetro/giroscópio vai para o motor de posicionamento,
// que deteta os passos (pico + vale), ignora abanões e rotações rápidas e
// deixa de contar enquanto um ecrã (leitor de QR, fim) está aberto.
export const onDeviceMotion = (e: DeviceMotionEvent) => {
  const a = e.accelerationIncludingGravity
  if (!a || a.x == null || a.y == null || a.z == null) return
  const aLin = e.acceleration
  const rr = e.rotationRate
  const stepped = positioning.ingestMotionSample({
    axInclG: a.x,
    ayInclG: a.y,
    azInclG: a.z,
    axLin: aLin?.x,
    ayLin: aLin?.y,
    azLin: aLin?.z,
    rotAlphaDps: rr?.alpha,
    rotBetaDps: rr?.beta,
    rotGammaDps: rr?.gamma,
    now: performance.now(),
    blockedByUi: state.awaitingStartCalib || state.scannerOpen || state.exitReached,
  })
  if (stepped) {
    state.stepCount = positioning.stepCount
    updateStepUi()
  }
}

export const startStepListener = () => {
  if (state.stepListening) return
  window.addEventListener('devicemotion', onDeviceMotion)
  state.stepListening = true
  state.stepPermissionNeeded = false
  updateStepUi()
}

export const stopStepListener = () => {
  if (state.stepListening) window.removeEventListener('devicemotion', onDeviceMotion)
  state.stepListening = false
  positioning.resetStepDetector()
}

// iOS exige autorização explícita (num toque do utilizador) para os sensores
export const ensureStepSensors = () => {
  if (state.stepListening) return
  const DME: any = (window as any).DeviceMotionEvent
  if (DME && typeof DME.requestPermission === 'function') {
    state.stepPermissionNeeded = true
    updateStepUi()
    return
  }
  startStepListener()
}

export const requestStepPermission = () => {
  const DME: any = (window as any).DeviceMotionEvent
  if (!DME?.requestPermission) {
    startStepListener()
    return
  }
  DME.requestPermission()
    .then((res: string) => {
      if (res === 'granted') startStepListener()
      else console.warn('[navegacao-ar] sensores de movimento recusados')
    })
    .catch((err: any) => console.warn('[navegacao-ar] erro ao pedir sensores', err))
}

export const updateStepUi = () => {
  if (state.stepInfoEl) {
    state.stepInfoEl.style.display = state.stepModeActive ? 'block' : 'none'
    state.stepInfoEl.textContent = `SLAM + passos · ${state.stepCount} passos`
  }
  if (state.stepPermBtnEl) {
    state.stepPermBtnEl.style.display =
      state.stepModeActive && state.stepPermissionNeeded ? 'block' : 'none'
  }
}
