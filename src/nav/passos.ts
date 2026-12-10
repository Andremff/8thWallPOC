import {GRAVITY, GRAVITY_TRACKING, STEP_MIN_INTERVAL_MS, STEP_SMOOTHING} from './constantes'
import {state} from './estado'

// -----------------------------------------------------------------------------
// Modo contagem de passos (sem posição do SLAM)
// -----------------------------------------------------------------------------
// A posição é estimada a partir dos passos detetados no acelerómetro: cada
// passo move o utilizador `comprimentoPasso` metros na direção para onde a
// câmara aponta. A rotação continua a vir da câmara (giroscópio/tracking).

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

// Deteção pela oscilação vertical: a direção da gravidade é estimada com um
// filtro lento e a aceleração é projetada nela. Cada passo produz um pico
// "para cima" seguido de uma descida, independentemente de como o telemóvel
// é segurado. (A magnitude total quase não muda ao andar com o telemóvel
// estável à frente, por isso só contava passos ao abanar.)
export const onDeviceMotion = (e: DeviceMotionEvent) => {
  const a = e.accelerationIncludingGravity
  if (!a || a.x == null || a.y == null || a.z == null) return

  if (!state.gravEst) {
    state.gravEst = {x: a.x, y: a.y, z: a.z}
    return
  }
  const g = state.gravEst
  g.x += (a.x - g.x) * GRAVITY_TRACKING
  g.y += (a.y - g.y) * GRAVITY_TRACKING
  g.z += (a.z - g.z) * GRAVITY_TRACKING
  const gLen = Math.hypot(g.x, g.y, g.z) || GRAVITY

  // Componente vertical da aceleração linear (positivo = para cima)
  const vertical = ((a.x - g.x) * g.x + (a.y - g.y) * g.y + (a.z - g.z) * g.z) / gLen
  state.stepFiltered += (vertical - state.stepFiltered) * STEP_SMOOTHING
  const f = state.stepFiltered
  const t = performance.now()
  const threshold = state.stepThreshold

  if (!state.stepArmed && f < threshold * 0.25) {
    state.stepArmed = true
  } else if (state.stepArmed && f > threshold && t - state.lastStepAt > STEP_MIN_INTERVAL_MS) {
    state.stepArmed = false
    state.lastStepAt = t
    state.pendingSteps += 1
    state.stepCount += 1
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
    state.stepInfoEl.textContent = state.hybridActive
      ? `Modo híbrido · ${state.stepCount - state.hybridRejected} passos` +
        (state.hybridRejected > 0 ? ` (${state.hybridRejected} ignorados)` : '')
      : `Modo passos · ${state.stepCount} passos`
  }
  if (state.stepPermBtnEl) {
    state.stepPermBtnEl.style.display =
      state.stepModeActive && state.stepPermissionNeeded ? 'block' : 'none'
  }
}
