import {state} from './estado'
import {ARROW_GREEN} from './feedback'
import {rotateY} from './matematica'
import {positioning} from './posicionamento'
import type {WorldPoint} from './tipos'

// -----------------------------------------------------------------------------
// Trilho de setas na vista AR (alternativa à seta única)
// -----------------------------------------------------------------------------
// Pontas de seta a flutuar um pouco abaixo da altura dos olhos (como a seta
// única), ao longo do mesmo caminho A* do minimapa, desde ~1,5 m à frente do
// utilizador até perto do alvo. Cada ponta aponta ao longo do caminho,
// ligeiramente inclinada para cima para se ver bem. Altura e inclinação
// ajustáveis no editor (alturaTrilho, inclinacaoTrilho). É uma única malha
// criada aqui (como a linha do minimapa), sem clonar o modelo da seta: o buffer
// é reservado uma vez e só as posições são reescritas a cada frame.
//
// Modo: botão no ecrã (guardado no telemóvel) > URL (?setas=trilho | unica) >
// editor (trilhoSetas).

export type ArrowMode = 'unica' | 'trilho'

const TRAIL_START = 1.5 // m à frente do utilizador (primeira seta)
const TRAIL_SPACING = 1.2 // m entre setas
const TRAIL_MAX_LEN = 25 // m de caminho mostrados no máximo
const TRAIL_END_GAP = 0.8 // m antes do alvo (não tapa o logo)
const HEAD_WIDTH = 0.36
const HEAD_LENGTH = 0.3
const HEAD_NOTCH = 0.12 // entalhe na parte de trás da ponta de seta
const MODE_STORAGE_KEY = 'navegacao-ar.setas'
const MAX_HEADS = Math.ceil(TRAIL_MAX_LEN / TRAIL_SPACING) + 1
const VERTS_PER_HEAD = 6 // 2 triângulos
const TRAIL_YELLOW = 0xf5c518

// Escolha feita no botão do ecrã (persistente no telemóvel)
const readStoredMode = (): ArrowMode | null => {
  try {
    const v = window.localStorage?.getItem(MODE_STORAGE_KEY)
    return v === 'trilho' || v === 'unica' ? v : null
  } catch {
    return null
  }
}

export const toggleArrowMode = () => {
  const next: ArrowMode = state.arrowMode === 'trilho' ? 'unica' : 'trilho'
  state.arrowModeUser = next
  state.arrowMode = next
  try {
    window.localStorage?.setItem(MODE_STORAGE_KEY, next)
  } catch {
    // ignora (modo privado)
  }
  updateTrailButton()
}

export const updateTrailButton = () => {
  const btn = state.trailBtnEl
  if (!btn) return
  const on = state.arrowMode === 'trilho'
  btn.setAttribute('aria-pressed', on ? 'true' : 'false')
  btn.style.background = on ? '#f5c518' : 'rgba(16, 18, 22, 0.82)'
  btn.style.color = on ? '#111' : '#f5c518'
}

export const resolveArrowMode = (trail: boolean): ArrowMode => {
  if (state.arrowModeUser === undefined) state.arrowModeUser = readStoredMode()
  if (state.arrowModeUser) return state.arrowModeUser
  try {
    const m = new URLSearchParams(window.location.search).get('setas')?.toLowerCase()
    if (m === 'trilho' || m === 'trail') return 'trilho'
    if (m === 'unica' || m === 'única' || m === 'single') return 'unica'
  } catch {
    // ignora
  }
  return trail ? 'trilho' : 'unica'
}

// Indicação de direção visível na vista AR (fora do leitor, do arranque e do fim)
export const arGuidanceAllowed = () =>
  !state.exitReached && !state.scannerOpen && !state.awaitingStartCalib

export const singleArrowVisible = () => state.arrowMode === 'unica' && arGuidanceAllowed()

export const trailVisible = () =>
  state.arrowMode === 'trilho' && state.arTrailCount > 0 && arGuidanceAllowed()

const createTrailMesh = (world: any): boolean => {
  const scene = world.three?.scene
  if (!scene) return false
  let sampleMesh: any = null
  scene.traverse((obj: any) => {
    if (!sampleMesh && obj.isMesh && obj.geometry && obj.material) sampleMesh = obj
  })
  if (!sampleMesh) return false

  const MeshCtor = sampleMesh.constructor
  const GeomCtor = sampleMesh.geometry.constructor
  const baseMat = Array.isArray(sampleMesh.material) ? sampleMesh.material[0] : sampleMesh.material

  // Buffer com capacidade para MAX_HEADS pontas; desenha-se só a parte usada
  const geo = new GeomCtor()
  if (typeof geo.setFromPoints !== 'function') return false
  const zero = sampleMesh.position.clone().set(0, 0, 0)
  const pts: any[] = []
  for (let i = 0; i < MAX_HEADS * VERTS_PER_HEAD; i++) pts.push(zero)
  geo.setFromPoints(pts)
  geo.setDrawRange?.(0, 0)

  const THREE = (window as any).THREE
  const mat = THREE?.MeshBasicMaterial
    ? new THREE.MeshBasicMaterial({color: TRAIL_YELLOW})
    : baseMat.clone()
  mat.map = null
  mat.normalMap = null
  mat.roughnessMap = null
  mat.metalnessMap = null
  mat.aoMap = null
  mat.emissiveMap = null
  mat.alphaMap = null
  mat.vertexColors = false
  mat.side = 2
  mat.depthTest = false
  mat.depthWrite = false
  mat.transparent = true
  mat.opacity = 0.92
  mat.color?.setHex?.(TRAIL_YELLOW)
  mat.emissive?.setHex?.(TRAIL_YELLOW)
  if ('emissiveIntensity' in mat) mat.emissiveIntensity = 0.9
  mat.needsUpdate = true

  const mesh = new MeshCtor(geo, mat)
  mesh.name = 'NavArArrowTrail'
  mesh.frustumCulled = false
  mesh.renderOrder = 998
  mesh.visible = false
  mesh.layers?.enableAll?.()
  mesh.matrixAutoUpdate = true
  scene.add(mesh)
  mesh.updateMatrixWorld?.(true)
  world.three?.notifyChanged?.(mesh)

  state.arTrailMesh = mesh
  state.arTrailGeo = geo
  state.arTrailMat = mat
  return true
}

// path: caminho restante no referencial do mapa (o 1.º ponto é o utilizador).
// camHeight: altura do telemóvel no tracking (média lenta, sem passadas).
// heightOffset: m em relação ao telemóvel (negativo = abaixo).
// tiltDeg: inclinação das pontas para cima (0 = deitadas, 90 = na vertical).
export const updateArTrail = (
  world: any, path: WorldPoint[], camHeight: number, heightOffset: number, tiltDeg: number
) => {
  if (!state.arTrailMesh && !createTrailMesh(world)) return
  const posAttr = state.arTrailGeo?.attributes?.position
  if (!posAttr?.array) return
  const arr: Float32Array = posAttr.array

  const total = path.length >= 2 ? pathLengthOf(path) : 0
  const endS = Math.min(TRAIL_MAX_LEN, total - TRAIL_END_GAP)
  const y = camHeight + heightOffset
  const yaw = -positioning.navYawFix
  const tilt = (Math.min(90, Math.max(0, tiltDeg)) * Math.PI) / 180
  const cosT = Math.cos(tilt)
  const sinT = Math.sin(tilt)

  let count = 0
  let seg = 0
  let segStartS = 0
  for (let s = TRAIL_START; s <= endS && count < MAX_HEADS; s += TRAIL_SPACING) {
    // Avança até ao segmento que contém s
    while (seg < path.length - 2) {
      const len = Math.hypot(path[seg + 1].x - path[seg].x, path[seg + 1].z - path[seg].z)
      if (segStartS + len >= s) break
      segStartS += len
      seg++
    }
    const a = path[seg]
    const b = path[seg + 1]
    const segLen = Math.hypot(b.x - a.x, b.z - a.z)
    if (segLen < 1e-4) continue
    const t = Math.min(1, Math.max(0, (s - segStartS) / segLen))
    // Ponto e direção no mapa -> referencial do tracking (vista AR)
    const c = positioning.getTargetArWorldXZ(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)
    const f = rotateY((b.x - a.x) / segLen, (b.z - a.z) / segLen, yaw)
    // Eixo da ponta: direção do caminho inclinada para cima (tiltDeg)
    const ax = f.x * cosT
    const ay = sinT
    const az = f.z * cosT
    const rx = f.z
    const rz = -f.x
    const hl = HEAD_LENGTH / 2
    const hw = HEAD_WIDTH / 2
    const tipX = c.x + ax * hl
    const tipY = y + ay * hl
    const tipZ = c.z + az * hl
    const bX = c.x - ax * hl
    const bY = y - ay * hl
    const bZ = c.z - az * hl
    const lX = bX + rx * hw
    const lZ = bZ + rz * hw
    const rX = bX - rx * hw
    const rZ = bZ - rz * hw
    const nk = hl - HEAD_NOTCH
    const nX = c.x - ax * nk
    const nY = y - ay * nk
    const nZ = c.z - az * nk
    const o = count * VERTS_PER_HEAD * 3
    // (esquerda, ponta, entalhe) + (entalhe, ponta, direita)
    arr[o] = lX; arr[o + 1] = bY; arr[o + 2] = lZ
    arr[o + 3] = tipX; arr[o + 4] = tipY; arr[o + 5] = tipZ
    arr[o + 6] = nX; arr[o + 7] = nY; arr[o + 8] = nZ
    arr[o + 9] = nX; arr[o + 10] = nY; arr[o + 11] = nZ
    arr[o + 12] = tipX; arr[o + 13] = tipY; arr[o + 14] = tipZ
    arr[o + 15] = rX; arr[o + 16] = bY; arr[o + 17] = rZ
    count++
  }

  state.arTrailCount = count
  state.arTrailGeo.setDrawRange?.(0, count * VERTS_PER_HEAD)
  posAttr.needsUpdate = true
}

const pathLengthOf = (path: WorldPoint[]) => {
  let len = 0
  for (let i = 0; i < path.length - 1; i++) {
    len += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].z - path[i].z)
  }
  return len
}

export const hideArTrail = () => {
  state.arTrailCount = 0
  if (state.arTrailMesh) state.arTrailMesh.visible = false
}

export const setArTrailGreen = (green: boolean) => {
  const mat = state.arTrailMat
  if (!mat || mat.userData.navIsGreen === green) return
  mat.userData.navIsGreen = green
  mat.color?.setHex?.(green ? ARROW_GREEN : TRAIL_YELLOW)
  mat.emissive?.setHex?.(green ? ARROW_GREEN : TRAIL_YELLOW)
}

export const disposeArTrail = (world: any) => {
  if (state.arTrailMesh) world?.three?.scene?.remove?.(state.arTrailMesh)
  state.arTrailGeo?.dispose?.()
  state.arTrailMat?.dispose?.()
  state.arTrailMesh = null
  state.arTrailGeo = null
  state.arTrailMat = null
  state.arTrailCount = 0
}
