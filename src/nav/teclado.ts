import * as ecs from '@8thwall/ecs'
import {TEST_SPEED, TEST_TURN_SPEED} from './constantes'
import {keys, state} from './estado'

// -----------------------------------------------------------------------------
// Teclado (Testes no Simulador do PC)
// -----------------------------------------------------------------------------

export const clearKeys = () => {
  Object.keys(keys).forEach((k) => {
    keys[k] = false
  })
}

export const onKeyDown = (e: KeyboardEvent) => {
  if ((e.target as HTMLElement)?.tagName === 'SELECT') return
  keys[e.key.toLowerCase()] = true
}

export const onKeyUp = (e: KeyboardEvent) => {
  keys[e.key.toLowerCase()] = false
}

export const installKeyboard = () => {
  if (state.listenersInstalled) return
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', clearKeys)
  state.listenersInstalled = true
}

export const removeKeyboard = () => {
  if (!state.listenersInstalled) return
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', clearKeys)
  state.listenersInstalled = false
  clearKeys()
}


// -----------------------------------------------------------------------------
// Movimento de Teste no PC
// -----------------------------------------------------------------------------

// Devolve o deslocamento aplicado à câmara (referencial do tracking)
export const updateKeyboardMovement = (
  world: any, cameraEntity: any
): {movedX: number, movedZ: number, hasInput: boolean} => {
  // Input local: forward (W/S) e strafe (A/D)
  let inF = 0
  let inR = 0
  if (keys.w || keys.arrowup) inF += 1
  if (keys.s || keys.arrowdown) inF -= 1
  if (keys.d || keys.arrowright) inR += 1
  if (keys.a || keys.arrowleft) inR -= 1

  // Rotação (Q = esquerda, E = direita) em torno do eixo Y do mundo
  let turn = 0
  if (keys.q) turn += 1
  if (keys.e) turn -= 1
  if (turn !== 0) {
    const half = (turn * TEST_TURN_SPEED) / 2
    const ry = Math.sin(half)
    const rw = Math.cos(half)
    const q = ecs.Quaternion.get(world, cameraEntity)
    // q' = rotY * q (rotação aplicada no espaço do mundo, mantém o pitch)
    ecs.Quaternion.set(world, cameraEntity, {
      x: rw * q.x + ry * q.z,
      y: rw * q.y + ry * q.w,
      z: rw * q.z - ry * q.x,
      w: rw * q.w - ry * q.y,
    })
  }

  const len = Math.hypot(inF, inR)
  if (len === 0) return {movedX: 0, movedZ: 0, hasInput: false}

  // Movimento relativo à orientação atual da câmara (plano XZ),
  // em vez de eixos fixos do mundo.
  let fx = 0
  let fz = -1
  const cam = world.three?.activeCamera
  if (cam) {
    if (!state.rawCamDir) state.rawCamDir = cam.position.clone()
    cam.getWorldDirection(state.rawCamDir)
    const h = Math.hypot(state.rawCamDir.x, state.rawCamDir.z)
    if (h > 0.0001) {
      fx = state.rawCamDir.x / h
      fz = state.rawCamDir.z / h
    }
  }
  // Direita = forward rodado -90° em Y: (−fz, fx)
  const rx = -fz
  const rz = fx

  const step = TEST_SPEED / len
  const dx = (fx * inF + rx * inR) * step
  const dz = (fz * inF + rz * inR) * step
  const pos = ecs.Position.get(world, cameraEntity)
  ecs.Position.set(world, cameraEntity, {
    x: pos.x + dx,
    y: pos.y,
    z: pos.z + dz,
  })
  return {movedX: dx, movedZ: dz, hasInput: true}
}
