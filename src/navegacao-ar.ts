import * as ecs from '@8thwall/ecs'

// -----------------------------------------------------------------------------
// Configuração
// -----------------------------------------------------------------------------

const UI_ID = 'ar-nav-layout'
const MINIMAP_HEIGHT_RATIO = 0.28
const TEST_SPEED = 0.08
const TEST_TURN_SPEED = 0.035 // rad por frame (~2°)
const START_SETTLE_MS = 1000 // no arranque segue a câmara sem suavização
const MAP_SETTLE_MS = 1500 // espera do mapa carregado antes de construir a grelha (1x)
const MAX_PIXEL_RATIO = 2 // resolução máxima de renderização (ecrãs de alta densidade)

// Modo contagem de passos (pedestrian dead reckoning)
const GRAVITY = 9.81
const STEP_MIN_INTERVAL_MS = 300 // passos mais rápidos do que isto são ignorados
const STEP_SMOOTHING = 0.35 // filtro passa-baixo da aceleração vertical (0..1)
const GRAVITY_TRACKING = 0.05 // rapidez com que a direção da gravidade é estimada
const START_LOCK_MAX_MS = 8000 // máximo à espera do tracking "normal" no arranque
const CHECKIN_AUTO_DISMISS_MS = 10000 // fecha o cartão de chegada após 10 s
const CHECKIN_DISMISS_DISTANCE = 5 // ...ou quando o utilizador se afasta 5 m do alvo
const POS_DEADZONE = 0.02
const GRID_CELL_SIZE = 0.35
const REPATH_INTERVAL_MS = 1500 // recálculo periódico da rota (a rota fica estável)
const OFF_ROUTE_REPATH = 1.5 // m: fora da rota mais do que isto -> recalcula já

type DirectionMode = 'arrived' | 'front' | 'right' | 'left' | 'back'

interface UrlProductPayload {
  target?: string
  brand?: string
  product?: string
  name?: string
  image?: string
  img?: string
}

interface ActiveStop {
  key: string
  eid: any
  brand: string
  product: string
  image: string
  isExit: boolean
}

interface GridCell {
  gx: number
  gz: number
}

interface WorldPoint {
  x: number
  z: number
}

interface NavGrid {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  floorY: number
  cols: number
  rows: number
  cellSize: number
  blocked: Uint8Array
}

interface OrientedBlocker {
  invMatrix: any
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

const keys: Record<string, boolean> = {}

const state = {
  renderer: null as any,
  originalRender: null as any,
  renderWrapper: null as any,
  renderingMinimap: false,

  miniCamera: null as any,
  rawCamPos: null as any,
  rawCamDir: null as any,

  // Estado suavizado para estabilidade AR
  smoothReady: false,
  smoothPos: {x: 0, y: 0, z: 0},
  smoothDir: {x: 0, z: -1},
  smoothArrowPos: {x: 0, y: 0, z: 0},
  smoothYaw: 0,
  smoothReadyAt: 0,
  displayPos: {x: 0, y: 0, z: 0}, // posição usada pelo minimapa
  trackingLimited: false,
  trackingReason: '',
  trackingWorld: null as any,
  trackingBannerEl: null as HTMLDivElement | null,

  // Modo contagem de passos
  stepModeActive: false,
  stepListening: false,
  stepPermissionNeeded: false,
  stepFiltered: 0, // aceleração vertical filtrada (sem gravidade)
  stepArmed: true,
  stepThreshold: 0.6, // m/s² (sensibilidadePasso)
  gravEst: null as null | {x: number, y: number, z: number},
  lastStepAt: 0,
  pendingSteps: 0,
  stepCount: 0,
  pdrReady: false,
  pdrPos: {x: 0, z: 0},
  pdrLastCam: {x: 0, z: 0},
  stepInfoEl: null as HTMLDivElement | null,

  // Ponto de partida (posição da câmara no editor)
  startPos: null as null | {x: number, z: number},
  startOffset: {x: 0, z: 0},
  startLocked: false,
  startTickAt: 0,
  trackingEverNormal: false,
  stepPermBtnEl: null as HTMLButtonElement | null,
  smoothDist: -1,
  lastTickTime: 0,

  // Navegação e Pathfinding com Bloqueios
  navGrid: null as NavGrid | null,
  lastGridBuildTime: 0,
  mapSeenAt: 0,
  pixelRatioCapAttempts: 0,
  pixelRatioCapGaveUp: false,
  lastPathCalcTime: 0,
  lastPathStopKey: '',
  currentWaypoints: [] as WorldPoint[],
  currentRouteDistance: 0,
  hiddenBlockerObjects: [] as any[],

  // Linha de rota no Minimapa 3D
  routeLineMesh: null as any,
  routeVisualDirty: true,
  routeVisualFrom: {x: Infinity, z: Infinity} as WorldPoint,
  routeLineGeo: null as any,
  routeLineMat: null as any,

  // Histerese de direção
  currentDirMode: '' as DirectionMode | '',
  lastDirLabel: '',

  mapEntity: 0 as any,
  mapObject: null as any,
  arrowEntity: 0 as any,
  arrowObject: null as any,
  // Rasto de setas (cópias do modelo da seta ao longo do percurso)
  trailSource: null as any,
  trailArrows: [] as any[],
  trailShown: 0,
  trailActive: false,
  trailFailed: false,
  trailLogged: false,
  trailDebugAt: 0,
  blockersGroupEntity: 0 as any,
  minimapHeight: 12,

  // Paragens, check-ins e conclusão na saída
  urlItems: null as UrlProductPayload[] | null,
  stops: [] as ActiveStop[],
  selectedStopIndex: 0,
  checkedInKeys: new Set<string>(),
  exitReached: false,
  lastStopsSignature: '',
  lastRenderedCardKey: '',

  listenersInstalled: false,

  // Elementos UI
  dirIconEl: null as HTMLDivElement | null,
  dirTextEl: null as HTMLDivElement | null,
  distTextEl: null as HTMLSpanElement | null,
  selectEl: null as HTMLSelectElement | null,
  cardImgEl: null as HTMLImageElement | null,
  cardImgFallbackEl: null as HTMLDivElement | null,
  cardBrandEl: null as HTMLDivElement | null,
  cardProductEl: null as HTMLDivElement | null,
  cardNextBtnEl: null as HTMLButtonElement | null,

  // Ticket verde de Check-in no produto
  checkinOverlayEl: null as HTMLDivElement | null,
  checkinProductEl: null as HTMLDivElement | null,
  checkinNextBtnEl: null as HTMLButtonElement | null,
  userPinEl: null as HTMLDivElement | null,
  checkinTimerBarEl: null as HTMLDivElement | null,
  checkinShownAt: 0,
  checkinStopEid: 0 as any,

  // Mensagem final de Saída
  exitOverlayEl: null as HTMLDivElement | null,
}

// -----------------------------------------------------------------------------
// Leitura dos Parâmetros do URL (Website -> GitHub Pages)
// -----------------------------------------------------------------------------

const parseUrlProducts = (): UrlProductPayload[] | null => {
  try {
    const params = new URLSearchParams(window.location.search)

    const itemsRaw = params.get('items') || params.get('cart')
    if (itemsRaw) {
      const parsed = JSON.parse(itemsRaw)
      if (Array.isArray(parsed) && parsed.length > 0) return parsed
      if (parsed && typeof parsed === 'object') return [parsed]
    }

    const singleTarget = params.get('target')
    const singleBrand = params.get('brand')
    const singleProduct = params.get('product') || params.get('name')
    const singleImage = params.get('image') || params.get('img')

    if (singleTarget || singleBrand || singleProduct) {
      return [
        {
          target: singleTarget || undefined,
          brand: singleBrand || undefined,
          product: singleProduct || undefined,
          image: singleImage || undefined,
        },
      ]
    }
  } catch (err) {
    console.warn('[navegacao-ar] Erro ao ler parâmetros no URL:', err)
  }

  return null
}

const normalizeKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()

// -----------------------------------------------------------------------------
// Utilitários Matemáticos
// -----------------------------------------------------------------------------

const normalizeAngle = (angle: number): number => {
  let a = angle
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

const lerpAngle = (current: number, target: number, alpha: number): number =>
  current + normalizeAngle(target - current) * alpha

// -----------------------------------------------------------------------------
// Feedback: vibração e cor da seta
// -----------------------------------------------------------------------------

const ARROW_GREEN = 0x22c55e
const ARROW_GREEN_EMISSIVE = 0x0f7a35

// Vibração do telemóvel (Android/Chrome). O iOS Safari não suporta a
// Vibration API, por isso a chamada é ignorada sem erro.
const vibrateDevice = (pattern: number | number[] = [180, 90, 180]) => {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern)
    }
  } catch {
    // sem suporte: ignora
  }
}

// Pinta a seta de verde (ou repõe a cor original). Os materiais são clonados
// na primeira utilização para não afetar outros modelos que os partilhem.
const setArrowGreen = (arrowObj: any, green: boolean) => {
  if (!arrowObj) return
  arrowObj.traverse((obj: any) => {
    if (!obj.isMesh || !obj.material) return
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    if (!obj.userData.navArrowMatCloned) {
      const cloned = mats.map((m: any) => {
        const c = m.clone()
        c.userData.navOrigColor = m.color ? m.color.getHex() : null
        c.userData.navOrigEmissive = m.emissive ? m.emissive.getHex() : null
        return c
      })
      obj.material = Array.isArray(obj.material) ? cloned : cloned[0]
      obj.userData.navArrowMatCloned = true
    }
    const current = Array.isArray(obj.material) ? obj.material : [obj.material]
    current.forEach((m: any) => {
      if (m.userData.navIsGreen === green) return
      m.userData.navIsGreen = green
      if (m.color) m.color.setHex(green ? ARROW_GREEN : m.userData.navOrigColor)
      if (m.emissive) m.emissive.setHex(green ? ARROW_GREEN_EMISSIVE : m.userData.navOrigEmissive)
    })
  })
}

// -----------------------------------------------------------------------------
// Rasto de setas AR ao longo do percurso
// -----------------------------------------------------------------------------
// Em vez de uma única seta à frente da câmara, são desenhadas várias cópias do
// modelo da seta ao longo do caminho A*, a começar logo à frente do utilizador
// (como a linha do minimapa). O número de setas diminui à medida que se
// aproxima do alvo.

const TRAIL_POOL_MAX = 20
const TRAIL_END_MARGIN = 0.3 // m: não desenha setas por cima do destino
const TRAIL_DEBUG = (() => {
  try {
    return new URLSearchParams(window.location.search).get('debug') === '1'
  } catch {
    return false
  }
})()

const objectHasMesh = (obj: any) => {
  let found = false
  obj?.traverse?.((o: any) => {
    if (o.isMesh) found = true
  })
  return found
}

const disposeArrowTrail = () => {
  for (const a of state.trailArrows) a?.parent?.remove?.(a)
  state.trailArrows = []
  state.trailSource = null
  state.trailShown = 0
  state.trailActive = false
}

const hideArrowTrail = () => {
  for (const a of state.trailArrows) a.visible = false
  state.trailShown = 0
}

// Cria (uma vez) as cópias da seta, quando o modelo GLB já estiver carregado
const ensureArrowTrail = (world: any, count: number): boolean => {
  const src = state.arrowObject
  const scene = world.three?.scene
  if (!src || !scene || !objectHasMesh(src)) return false
  if (state.trailSource !== src) {
    disposeArrowTrail()
    state.trailSource = src
  }
  const wanted = Math.min(TRAIL_POOL_MAX, Math.max(1, count))
  while (state.trailArrows.length < wanted) {
    const c = buildArrowCopy(src)
    if (!c) return false
    c.visible = false
    // Mesmo "pai" da seta original, para partilharem o mesmo referencial
    ;(src.parent || scene).add(c)
    state.trailArrows.push(c)
  }
  if (!state.trailLogged) {
    state.trailLogged = true
    console.log('[navegacao-ar] rasto de setas pronto:', state.trailArrows.length, 'setas')
  }
  return true
}

// Cópia "limpa" da seta: só as malhas (geometria e materiais partilhados),
// sem os dados internos do 8th Wall que o objeto da entidade transporta.
// (Object3D.clone() copiaria userData/filhos da entidade e pode falhar ou
// confundir a sincronização da cena do motor.)
const buildArrowCopy = (src: any): any => {
  let firstMesh: any = null
  src.traverse((o: any) => {
    if (!firstMesh && o.isMesh) firstMesh = o
  })
  if (!firstMesh) return null
  const MeshCtor = firstMesh.constructor
  const Object3DCtor = Object.getPrototypeOf(MeshCtor.prototype)?.constructor
  if (typeof Object3DCtor !== 'function') return null

  const root = new Object3DCtor()
  root.name = 'nav-trail-arrow'
  src.traverse((o: any) => {
    if (!o.isMesh || !o.geometry || !o.material) return
    const m = new MeshCtor(o.geometry, o.material)
    // Transformação relativa à raiz da seta, calculada só com as matrizes
    // locais (cadeia malha -> raiz). Não depende da matriz do mundo, que pode
    // ainda não estar atualizada logo após o modelo carregar.
    m.matrixAutoUpdate = false
    m.matrix.identity()
    let n = o
    while (n && n !== src) {
      n.updateMatrix?.()
      m.matrix.premultiply(n.matrix)
      n = n.parent
    }
    m.matrix.decompose(m.position, m.quaternion, m.scale)
    m.frustumCulled = false
    root.add(m)
  })
  // A escala da raiz é copiada da seta original a cada frame
  root.scale.copy(src.scale)
  return root
}

// Ponto à distância t (m) ao longo de uma polilinha
const samplePath = (pts: WorldPoint[], t: number): WorldPoint => {
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    if (len > 0 && acc + len >= t) {
      const f = Math.max(0, (t - acc) / len)
      return {x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f}
    }
    acc += len
  }
  return pts[pts.length - 1]
}

type TrailOptions = {
  count: number
  start: number // m à frente do utilizador onde fica a primeira seta
  spacing: number
  offX: number // conversão referencial de navegação -> referencial do tracking
  offZ: number
  y: number
  pitchRad: number
  yawOffset: number
  pulseAmp: number
  now: number
  green: boolean
}

// Devolve false se o modelo ainda não estiver pronto (usa-se a seta única)
const updateArrowTrail = (world: any, path: WorldPoint[], o: TrailOptions): boolean => {
  if (!ensureArrowTrail(world, o.count)) return false
  const src = state.trailSource
  const L = path.length >= 2 ? pathLength(path) : 0
  const spacing = Math.max(0.4, o.spacing)
  const sx = Math.sin(o.pitchRad / 2)
  const cx = Math.cos(o.pitchRad / 2)

  let shown = 0
  // A primeira seta fica `start` metros à frente do utilizador, ao longo do
  // percurso, e as seguintes a cada `spacing` metros até ao destino (como a
  // linha do minimapa). O rasto acompanha o utilizador.
  const start = Math.max(0.3, o.start)
  const pool = state.trailArrows.length
  for (let i = 0; i < o.count && i < pool; i++) {
    const t = start + i * spacing
    if (t > L - TRAIL_END_MARGIN) break
    const pt = samplePath(path, t)
    const a = samplePath(path, Math.max(0, t - 0.35))
    const b = samplePath(path, Math.min(L, t + 0.35))
    const yaw = Math.atan2(b.x - a.x, b.z - a.z) + o.yawOffset

    // Onda que percorre o rasto em direção ao destino
    const phase = (o.now / 1000) * Math.PI * 2 * 0.9 - shown * 0.9
    const pulse = o.pulseAmp > 0 ? Math.sin(phase) * o.pulseAmp : 0

    const arrow = state.trailArrows[shown]
    arrow.position.set(
      pt.x + o.offX + Math.sin(yaw) * pulse,
      o.y,
      pt.z + o.offZ + Math.cos(yaw) * pulse
    )
    // As coordenadas acima são do mundo; converte para o referencial do pai
    if (arrow.parent && arrow.parent !== world.three?.scene) {
      arrow.parent.updateMatrixWorld?.()
      arrow.parent.worldToLocal?.(arrow.position)
    }
    const sy = Math.sin(yaw / 2)
    const cy = Math.cos(yaw / 2)
    arrow.quaternion.set(cy * sx, sy * cx, -sy * sx, cy * cx)
    if (src?.scale) arrow.scale.copy(src.scale)
    arrow.visible = !state.exitReached
    setArrowGreen(arrow, o.green)
    shown++
  }
  for (let i = shown; i < state.trailArrows.length; i++) state.trailArrows[i].visible = false
  state.trailShown = shown

  // ?debug=1: posição da 1.ª seta em relação à câmara, a cada 2 s
  if (TRAIL_DEBUG && shown > 0 && o.now - state.trailDebugAt > 2000) {
    state.trailDebugAt = o.now
    const cam = world.three?.activeCamera
    const a0 = state.trailArrows[0]
    if (cam?.getWorldPosition && a0?.getWorldPosition) {
      const cp = cam.getWorldPosition(cam.position.clone())
      const ap = a0.getWorldPosition(a0.position.clone())
      console.log('[navegacao-ar] rasto:', shown, 'setas; 1.ª seta a',
        Math.hypot(ap.x - cp.x, ap.z - cp.z).toFixed(2), 'm, altura',
        (ap.y - cp.y).toFixed(2), 'm; rota', L.toFixed(1), 'm; pai',
        a0.parent?.type || '?', a0.parent === world.three?.scene ? '(cena)' : '(grupo)')
    }
  }
  return true
}

// -----------------------------------------------------------------------------
// Teclado (Testes no Simulador do PC)
// -----------------------------------------------------------------------------

const clearKeys = () => {
  Object.keys(keys).forEach((k) => {
    keys[k] = false
  })
}

const onKeyDown = (e: KeyboardEvent) => {
  if ((e.target as HTMLElement)?.tagName === 'SELECT') return
  keys[e.key.toLowerCase()] = true
}

const onKeyUp = (e: KeyboardEvent) => {
  keys[e.key.toLowerCase()] = false
}

const installKeyboard = () => {
  if (state.listenersInstalled) return
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', clearKeys)
  state.listenersInstalled = true
}

const removeKeyboard = () => {
  if (!state.listenersInstalled) return
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', clearKeys)
  state.listenersInstalled = false
  clearKeys()
}

// -----------------------------------------------------------------------------
// Grelha Navegável + Bloqueios Manuais + Pathfinding A*
// -----------------------------------------------------------------------------

const worldToGrid = (grid: NavGrid, x: number, z: number): GridCell => ({
  gx: Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.minX) / grid.cellSize))),
  gz: Math.max(0, Math.min(grid.rows - 1, Math.floor((z - grid.minZ) / grid.cellSize))),
})

const gridToWorld = (grid: NavGrid, gx: number, gz: number): WorldPoint => ({
  x: grid.minX + (gx + 0.5) * grid.cellSize,
  z: grid.minZ + (gz + 0.5) * grid.cellSize,
})

const isWalkable = (grid: NavGrid, gx: number, gz: number): boolean => {
  if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) return false
  return grid.blocked[gz * grid.cols + gx] === 0
}

const findNearestWalkable = (grid: NavGrid, wx: number, wz: number): GridCell => {
  const origin = worldToGrid(grid, wx, wz)
  if (isWalkable(grid, origin.gx, origin.gz)) return origin

  const maxR = Math.max(grid.cols, grid.rows)
  for (let r = 1; r <= maxR; r++) {
    let best: GridCell | null = null
    let bestDist = Infinity

    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue
        const nx = origin.gx + dx
        const nz = origin.gz + dz
        if (!isWalkable(grid, nx, nz)) continue

        const wp = gridToWorld(grid, nx, nz)
        const d = Math.hypot(wp.x - wx, wp.z - wz)
        if (d < bestDist) {
          bestDist = d
          best = {gx: nx, gz: nz}
        }
      }
    }

    if (best) return best
  }

  return origin
}

const collectOrientedBlockers = (world: any, blockersGroupEid: any): OrientedBlocker[] => {
  const blockers: OrientedBlocker[] = []
  const scene = world.three?.scene
  if (!scene) return blockers

  const blockerRoots = new Set<any>()

  if (blockersGroupEid) {
    const groupObj = world.three?.entityToObject?.get(blockersGroupEid)
    if (groupObj) blockerRoots.add(groupObj)
  }

  scene.traverse((node: any) => {
    const n = (node.name || '').trim().toLowerCase()
    if (n.startsWith('bloqueio') || n.startsWith('block')) {
      blockerRoots.add(node)
    }
  })

  const hiddenList: any[] = []

  blockerRoots.forEach((rootObj) => {
    rootObj.updateMatrixWorld(true)
    if (!hiddenList.includes(rootObj)) hiddenList.push(rootObj)

    let foundMesh = false
    rootObj.traverse((child: any) => {
      if (child.isMesh && child.geometry) {
        foundMesh = true
        child.updateMatrixWorld(true)
        child.geometry.computeBoundingBox?.()
        const bb = child.geometry.boundingBox

        const invMatrix = child.matrixWorld.clone().invert()
        blockers.push({
          invMatrix,
          minX: bb ? bb.min.x : -0.5,
          maxX: bb ? bb.max.x : 0.5,
          minZ: bb ? bb.min.z : -0.5,
          maxZ: bb ? bb.max.z : 0.5,
        })
      }
    })

    if (!foundMesh && rootObj !== world.three?.entityToObject?.get(blockersGroupEid)) {
      const invMatrix = rootObj.matrixWorld.clone().invert()
      blockers.push({
        invMatrix,
        minX: -0.5,
        maxX: 0.5,
        minZ: -0.5,
        maxZ: 0.5,
      })
    }
  })

  state.hiddenBlockerObjects = hiddenList
  for (const obj of hiddenList) {
    obj.visible = false
  }

  return blockers
}

const rebuildNavigationGrid = (world: any, mapObj: any, blockersGroupEid: any): boolean => {
  if (!mapObj) return false

  mapObj.updateMatrixWorld(true)

  const meshes: any[] = []
  mapObj.traverse((node: any) => {
    if (node.isMesh && node.geometry?.attributes?.position) {
      meshes.push(node)
    }
  })

  if (meshes.length === 0) return false

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  let minY = Infinity

  const va = mapObj.position.clone()
  const vb = mapObj.position.clone()
  const vc = mapObj.position.clone()
  const flatAreaByY = new Map<number, number>()

  for (const mesh of meshes) {
    const posAttr = mesh.geometry.attributes.position
    const indexAttr = mesh.geometry.index
    const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3)
    const step = Math.max(1, Math.floor(triCount / 2500))

    for (let t = 0; t < triCount; t += step) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2

      va.fromBufferAttribute(posAttr, i0).applyMatrix4(mesh.matrixWorld)
      vb.fromBufferAttribute(posAttr, i1).applyMatrix4(mesh.matrixWorld)
      vc.fromBufferAttribute(posAttr, i2).applyMatrix4(mesh.matrixWorld)

      minX = Math.min(minX, va.x, vb.x, vc.x)
      maxX = Math.max(maxX, va.x, vb.x, vc.x)
      minZ = Math.min(minZ, va.z, vb.z, vc.z)
      maxZ = Math.max(maxZ, va.z, vb.z, vc.z)
      minY = Math.min(minY, va.y, vb.y, vc.y)

      if (Math.abs(va.y - vb.y) < 0.08 && Math.abs(vb.y - vc.y) < 0.08) {
        const area =
          0.5 * Math.abs((vb.x - va.x) * (vc.z - va.z) - (vc.x - va.x) * (vb.z - va.z))
        const yBin = Math.round(va.y * 10) / 10
        flatAreaByY.set(yBin, (flatAreaByY.get(yBin) || 0) + area)
      }
    }
  }

  if (!Number.isFinite(minX) || maxX - minX < 0.5 || maxZ - minZ < 0.5) return false

  let floorY = Number.isFinite(minY) ? minY : 0
  let bestFloorArea = -1
  flatAreaByY.forEach((area, yVal) => {
    if (yVal <= minY + 1.2 && area > bestFloorArea) {
      bestFloorArea = area
      floorY = yVal
    }
  })

  const pad = GRID_CELL_SIZE * 2
  minX -= pad
  maxX += pad
  minZ -= pad
  maxZ += pad

  const cols = Math.max(8, Math.ceil((maxX - minX) / GRID_CELL_SIZE))
  const rows = Math.max(8, Math.ceil((maxZ - minZ) / GRID_CELL_SIZE))
  const mapObstacles = new Uint8Array(cols * rows)

  const markLineBlocked = (x1: number, z1: number, x2: number, z2: number) => {
    const dist = Math.hypot(x2 - x1, z2 - z1)
    const steps = Math.max(1, Math.ceil(dist / (GRID_CELL_SIZE * 0.4)))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const gx = Math.floor((x1 + (x2 - x1) * t - minX) / GRID_CELL_SIZE)
      const gz = Math.floor((z1 + (z2 - z1) * t - minZ) / GRID_CELL_SIZE)
      if (gx >= 0 && gx < cols && gz >= 0 && gz < rows) {
        mapObstacles[gz * cols + gx] = 1
      }
    }
  }

  for (const mesh of meshes) {
    const posAttr = mesh.geometry.attributes.position
    const indexAttr = mesh.geometry.index
    const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3)

    for (let t = 0; t < triCount; t++) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2

      va.fromBufferAttribute(posAttr, i0).applyMatrix4(mesh.matrixWorld)
      vb.fromBufferAttribute(posAttr, i1).applyMatrix4(mesh.matrixWorld)
      vc.fromBufferAttribute(posAttr, i2).applyMatrix4(mesh.matrixWorld)

      const triMinY = Math.min(va.y, vb.y, vc.y)
      const triMaxY = Math.max(va.y, vb.y, vc.y)

      if (triMaxY > floorY + 0.22 && triMinY < floorY + 2.2) {
        markLineBlocked(va.x, va.z, vb.x, vb.z)
        markLineBlocked(vb.x, vb.z, vc.x, vc.z)
        markLineBlocked(vc.x, vc.z, va.x, va.z)
      }
    }
  }

  const blocked = new Uint8Array(cols * rows)
  let freeCount = 0
  for (let gz = 0; gz < rows; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      let near = false
      for (let dz = -1; dz <= 1 && !near; dz++) {
        for (let dx = -1; dx <= 1 && !near; dx++) {
          const nx = gx + dx
          const nz = gz + dz
          if (nx >= 0 && nx < cols && nz >= 0 && nz < rows && mapObstacles[nz * cols + nx] === 1) {
            near = true
          }
        }
      }
      if (near) {
        blocked[gz * cols + gx] = 1
      } else {
        freeCount++
      }
    }
  }

  if (freeCount < cols * rows * 0.12) {
    blocked.set(mapObstacles)
  }

  const customBlockers = collectOrientedBlockers(world, blockersGroupEid)
  if (customBlockers.length > 0) {
    const testPt = mapObj.position.clone()
    const halfPad = GRID_CELL_SIZE * 0.45

    for (let gz = 0; gz < rows; gz++) {
      const wz = minZ + (gz + 0.5) * GRID_CELL_SIZE
      for (let gx = 0; gx < cols; gx++) {
        const idx = gz * cols + gx
        if (blocked[idx] === 1) continue

        const wx = minX + (gx + 0.5) * GRID_CELL_SIZE
        for (const b of customBlockers) {
          testPt.set(wx, floorY, wz).applyMatrix4(b.invMatrix)
          if (
            testPt.x >= b.minX - halfPad &&
            testPt.x <= b.maxX + halfPad &&
            testPt.z >= b.minZ - halfPad &&
            testPt.z <= b.maxZ + halfPad
          ) {
            blocked[idx] = 1
            break
          }
        }
      }
    }
  }

  state.navGrid = {
    minX,
    maxX,
    minZ,
    maxZ,
    floorY,
    cols,
    rows,
    cellSize: GRID_CELL_SIZE,
    blocked,
  }

  return true
}

const hasLineOfSight = (grid: NavGrid, a: GridCell, b: GridCell): boolean => {
  const dist = Math.hypot(b.gx - a.gx, b.gz - a.gz)
  const steps = Math.max(1, Math.ceil(dist * 4))
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    const gx = Math.round(a.gx + (b.gx - a.gx) * t)
    const gz = Math.round(a.gz + (b.gz - a.gz) * t)
    if (!isWalkable(grid, gx, gz)) return false
  }
  return true
}

const smoothPath = (grid: NavGrid, cells: GridCell[]): WorldPoint[] => {
  if (cells.length <= 2) return cells.map((c) => gridToWorld(grid, c.gx, c.gz))
  const result: GridCell[] = [cells[0]]
  let anchor = 0

  while (anchor < cells.length - 1) {
    let furthest = anchor + 1
    for (let j = cells.length - 1; j > anchor + 1; j--) {
      if (hasLineOfSight(grid, cells[anchor], cells[j])) {
        furthest = j
        break
      }
    }
    result.push(cells[furthest])
    anchor = furthest
  }

  return result.map((c) => gridToWorld(grid, c.gx, c.gz))
}

const computePathAStar = (
  grid: NavGrid | null,
  startWorld: WorldPoint,
  goalWorld: WorldPoint
): {points: WorldPoint[]; distance: number} => {
  if (!grid) {
    return {
      points: [startWorld, goalWorld],
      distance: Math.hypot(goalWorld.x - startWorld.x, goalWorld.z - startWorld.z),
    }
  }

  const start = findNearestWalkable(grid, startWorld.x, startWorld.z)
  const goal = findNearestWalkable(grid, goalWorld.x, goalWorld.z)

  if (start.gx === goal.gx && start.gz === goal.gz) {
    return {
      points: [startWorld, goalWorld],
      distance: Math.hypot(goalWorld.x - startWorld.x, goalWorld.z - startWorld.z),
    }
  }

  const total = grid.cols * grid.rows
  const gScore = new Float32Array(total).fill(Infinity)
  const fScore = new Float32Array(total).fill(Infinity)
  const cameFrom = new Int32Array(total).fill(-1)
  const closed = new Uint8Array(total)
  const inOpen = new Uint8Array(total)

  const startIdx = start.gz * grid.cols + start.gx
  const goalIdx = goal.gz * grid.cols + goal.gx

  gScore[startIdx] = 0
  fScore[startIdx] = Math.hypot(goal.gx - start.gx, goal.gz - start.gz)

  const openList: number[] = [startIdx]
  inOpen[startIdx] = 1

  const dirs = [
    {dx: 1, dz: 0, cost: 1},
    {dx: -1, dz: 0, cost: 1},
    {dx: 0, dz: 1, cost: 1},
    {dx: 0, dz: -1, cost: 1},
    {dx: 1, dz: 1, cost: Math.SQRT2},
    {dx: 1, dz: -1, cost: Math.SQRT2},
    {dx: -1, dz: 1, cost: Math.SQRT2},
    {dx: -1, dz: -1, cost: Math.SQRT2},
  ]

  while (openList.length > 0) {
    let bestPos = 0
    let current = openList[0]
    let bestF = fScore[current]

    for (let i = 1; i < openList.length; i++) {
      const idx = openList[i]
      if (fScore[idx] < bestF) {
        bestF = fScore[idx]
        current = idx
        bestPos = i
      }
    }

    if (current === goalIdx) {
      const cells: GridCell[] = []
      let curr = current
      while (curr !== -1) {
        cells.push({gx: curr % grid.cols, gz: Math.floor(curr / grid.cols)})
        curr = cameFrom[curr]
      }
      cells.reverse()

      const pts = smoothPath(grid, cells)
      pts[0] = {x: startWorld.x, z: startWorld.z}
      const walkableGoal = gridToWorld(grid, goal.gx, goal.gz)
      pts[pts.length - 1] = walkableGoal

      let dist = 0
      for (let i = 1; i < pts.length; i++) {
        dist += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
      }
      return {points: pts, distance: dist}
    }

    openList[bestPos] = openList[openList.length - 1]
    openList.pop()
    inOpen[current] = 0
    closed[current] = 1

    const cx = current % grid.cols
    const cz = Math.floor(current / grid.cols)

    for (const d of dirs) {
      const nx = cx + d.dx
      const nz = cz + d.dz
      if (!isWalkable(grid, nx, nz)) continue
      if (d.dx !== 0 && d.dz !== 0) {
        if (!isWalkable(grid, cx + d.dx, cz) || !isWalkable(grid, cx, cz + d.dz)) continue
      }

      const nIdx = nz * grid.cols + nx
      if (closed[nIdx] === 1) continue

      const nextG = gScore[current] + d.cost
      if (nextG < gScore[nIdx]) {
        cameFrom[nIdx] = current
        gScore[nIdx] = nextG
        fScore[nIdx] = nextG + Math.hypot(goal.gx - nx, goal.gz - nz)
        if (inOpen[nIdx] === 0) {
          openList.push(nIdx)
          inOpen[nIdx] = 1
        }
      }
    }
  }

  return {
    points: [startWorld, goalWorld],
    distance: Math.hypot(goalWorld.x - startWorld.x, goalWorld.z - startWorld.z),
  }
}

const getSteeringWaypoint = (waypoints: WorldPoint[], lookaheadDist = 1.4): WorldPoint => {
  if (waypoints.length === 0) return {x: 0, z: 0}
  if (waypoints.length === 1) return waypoints[0]

  let accumulated = 0
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i]
    const b = waypoints[i + 1]
    const segLen = Math.hypot(b.x - a.x, b.z - a.z)
    if (accumulated + segLen >= lookaheadDist) {
      const remain = Math.max(0, lookaheadDist - accumulated)
      const t = segLen > 0.001 ? remain / segLen : 1
      return {
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
      }
    }
    accumulated += segLen
  }

  return waypoints[waypoints.length - 1]
}

// Ponto mais próximo de p sobre a rota (polilinha)
const projectOntoPath = (points: WorldPoint[], p: WorldPoint) => {
  let best = {point: points[0] ?? p, segIndex: 0, dist: Infinity}
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const len2 = dx * dx + dz * dz
    const t = len2 > 1e-6
      ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2))
      : 0
    const q = {x: a.x + dx * t, z: a.z + dz * t}
    const d = Math.hypot(p.x - q.x, p.z - q.z)
    if (d < best.dist) best = {point: q, segIndex: i, dist: d}
  }
  if (points.length === 1) best.dist = Math.hypot(p.x - points[0].x, p.z - points[0].z)
  return best
}

const pathLength = (points: WorldPoint[]): number => {
  let total = 0
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z)
  }
  return total
}

// -----------------------------------------------------------------------------
// Estado do tracking (reality.trackingstatus)
// -----------------------------------------------------------------------------

const TRACKING_HINTS: Record<string, string> = {
  INITIALIZING: 'A iniciar… mova o telemóvel lentamente',
  RELOCALIZING: 'A recuperar a posição… aponte para uma zona já vista',
  TOO_MUCH_MOTION: 'Mova o telemóvel mais devagar',
  NOT_ENOUGH_TEXTURE: 'Aponte a câmara para o chão ou para zonas com mais detalhe',
}

const updateTrackingBanner = () => {
  const el = state.trackingBannerEl
  if (!el) return
  if (state.trackingLimited && !state.stepModeActive) {
    el.textContent = TRACKING_HINTS[state.trackingReason] ||
      'Sinal de posição fraco — mova o telemóvel devagar'
    el.style.display = 'block'
  } else {
    el.style.display = 'none'
  }
}

const onTrackingStatus = (event: any) => {
  const d = event?.data ?? event ?? {}
  console.log('[navegacao-ar] trackingstatus', d?.status, d?.reason)
  state.trackingLimited = String(d.status || '').toUpperCase() === 'LIMITED'
  if (String(d.status || '').toUpperCase() === 'NORMAL') state.trackingEverNormal = true
  state.trackingReason = String(d.reason || '').toUpperCase()
  updateTrackingBanner()
}

const removeTrackingListener = () => {
  const w = state.trackingWorld
  if (w?.events?.removeListener) {
    w.events.removeListener(w.events.globalId, ecs.events.REALITY_TRACKING_STATUS, onTrackingStatus)
  }
  state.trackingWorld = null
  state.trackingLimited = false
  state.trackingReason = ''
}

const installTrackingListener = (world: any) => {
  if (state.trackingWorld === world || !world?.events?.addListener) return
  removeTrackingListener()
  world.events.addListener(world.events.globalId, ecs.events.REALITY_TRACKING_STATUS, onTrackingStatus)
  state.trackingWorld = world
}

// -----------------------------------------------------------------------------
// Modo contagem de passos (sem posição do SLAM)
// -----------------------------------------------------------------------------
// A posição é estimada a partir dos passos detetados no acelerómetro: cada
// passo move o utilizador `comprimentoPasso` metros na direção para onde a
// câmara aponta. A rotação continua a vir da câmara (giroscópio/tracking).

// Modo escolhido no editor (modoPassos), com override opcional pelo URL:
// ?modo=passos liga, ?modo=slam desliga.
const resolveStepMode = (schemaValue: boolean): boolean => {
  try {
    const m = new URLSearchParams(window.location.search).get('modo')?.toLowerCase()
    if (m === 'passos' || m === 'steps') return true
    if (m === 'slam') return false
  } catch {
    // ignora
  }
  return !!schemaValue
}

// Deteção pela oscilação vertical: a direção da gravidade é estimada com um
// filtro lento e a aceleração é projetada nela. Cada passo produz um pico
// "para cima" seguido de uma descida, independentemente de como o telemóvel
// é segurado. (A magnitude total quase não muda ao andar com o telemóvel
// estável à frente, por isso só contava passos ao abanar.)
const onDeviceMotion = (e: DeviceMotionEvent) => {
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

const startStepListener = () => {
  if (state.stepListening) return
  window.addEventListener('devicemotion', onDeviceMotion)
  state.stepListening = true
  state.stepPermissionNeeded = false
  updateStepUi()
}

const stopStepListener = () => {
  if (state.stepListening) window.removeEventListener('devicemotion', onDeviceMotion)
  state.stepListening = false
}

// iOS exige autorização explícita (num toque do utilizador) para os sensores
const ensureStepSensors = () => {
  if (state.stepListening) return
  const DME: any = (window as any).DeviceMotionEvent
  if (DME && typeof DME.requestPermission === 'function') {
    state.stepPermissionNeeded = true
    updateStepUi()
    return
  }
  startStepListener()
}

const requestStepPermission = () => {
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

const updateStepUi = () => {
  if (state.stepInfoEl) {
    state.stepInfoEl.style.display = state.stepModeActive ? 'block' : 'none'
    state.stepInfoEl.textContent = `Modo passos · ${state.stepCount} passos`
  }
  if (state.stepPermBtnEl) {
    state.stepPermBtnEl.style.display =
      state.stepModeActive && state.stepPermissionNeeded ? 'block' : 'none'
  }
}

// -----------------------------------------------------------------------------
// Linha Amarela do Percurso no Minimapa 3D
// -----------------------------------------------------------------------------

const updateMinimapRouteVisual = (world: any, waypoints: WorldPoint[]) => {
  const scene = world.three?.scene
  if (!scene) return

  if (!state.routeLineMesh) {
    let sampleMesh: any = null
    scene.traverse((obj: any) => {
      if (!sampleMesh && obj.isMesh && obj.geometry && obj.material) {
        sampleMesh = obj
      }
    })
    if (!sampleMesh) return

    const MeshCtor = sampleMesh.constructor
    const GeomCtor = sampleMesh.geometry.constructor
    const baseMat = Array.isArray(sampleMesh.material)
      ? sampleMesh.material[0]
      : sampleMesh.material

    const geo = new GeomCtor()
    if (typeof geo.setFromPoints !== 'function') return

    // Material sem iluminação (MeshBasicMaterial) quando o THREE global está
    // disponível: amarelo sólido independentemente das luzes da cena. Caso
    // contrário, clona um material existente e neutraliza-o.
    const THREE = (window as any).THREE
    const mat = THREE?.MeshBasicMaterial
      ? new THREE.MeshBasicMaterial({color: 0xf5c518})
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
    // Desenhada sempre por cima do mapa, para não ser escondida pelo chão
    // ou pelas prateleiras do modelo 3D.
    mat.depthTest = false
    mat.depthWrite = false
    mat.transparent = false
    mat.opacity = 1
    mat.color?.setHex?.(0xf5c518)
    mat.emissive?.setHex?.(0xd9a400)
    if ('emissiveIntensity' in mat) mat.emissiveIntensity = 0.9
    mat.needsUpdate = true

    const mesh = new MeshCtor(geo, mat)
    mesh.name = 'NavMinimapRouteRibbon'
    mesh.frustumCulled = false
    mesh.renderOrder = 999
    mesh.visible = false
    // Visível em qualquer layer usado pelas câmaras do 8th Wall
    mesh.layers?.enableAll?.()
    mesh.matrixAutoUpdate = true
    scene.add(mesh)
    mesh.updateMatrixWorld?.(true)
    world.three?.notifyChanged?.(mesh)

    state.routeLineGeo = geo
    state.routeLineMat = mat
    state.routeLineMesh = mesh
  }

  if (waypoints.length < 2) {
    state.routeLineMesh.visible = false
    return
  }

  const floorY = (state.navGrid ? state.navGrid.floorY : 0) + 0.14
  const halfWidth = 0.16
  const samplePt = state.routeLineMesh.position
  const makeVec = (x: number, y: number, z: number) => samplePt.clone().set(x, y, z)

  const tris: any[] = []
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i]
    const b = waypoints[i + 1]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const len = Math.hypot(dx, dz)
    if (len < 0.02) continue

    const nx = (-dz / len) * halfWidth
    const nz = (dx / len) * halfWidth

    const aL = makeVec(a.x + nx, floorY, a.z + nz)
    const aR = makeVec(a.x - nx, floorY, a.z - nz)
    const bL = makeVec(b.x + nx, floorY, b.z + nz)
    const bR = makeVec(b.x - nx, floorY, b.z - nz)

    tris.push(aL, aR, bL, aR, bR, bL)
  }

  // Juntas redondas em cada vértice (e pontas arredondadas nas extremidades),
  // para a linha ser contínua nas curvas em vez de segmentos soltos.
  const JOINT_SEGMENTS = 12
  for (const p of waypoints) {
    const center = makeVec(p.x, floorY, p.z)
    for (let s = 0; s < JOINT_SEGMENTS; s++) {
      const a0 = (s / JOINT_SEGMENTS) * Math.PI * 2
      const a1 = ((s + 1) / JOINT_SEGMENTS) * Math.PI * 2
      tris.push(
        center,
        makeVec(p.x + Math.cos(a0) * halfWidth, floorY, p.z + Math.sin(a0) * halfWidth),
        makeVec(p.x + Math.cos(a1) * halfWidth, floorY, p.z + Math.sin(a1) * halfWidth)
      )
    }
  }

  if (tris.length === 0) {
    state.routeLineMesh.visible = false
    return
  }

  // O three.js do 8th Wall não aumenta o buffer em setFromPoints ("Buffer size
  // too small..."), por isso o caminho deixava de ser atualizado quando ficava
  // mais longo. Cria-se uma geometria nova em cada atualização.
  const GeomCtor = state.routeLineGeo.constructor
  const newGeo = new GeomCtor()
  newGeo.setFromPoints(tris)
  newGeo.computeBoundingSphere?.()
  state.routeLineGeo.dispose?.()
  state.routeLineGeo = newGeo
  state.routeLineMesh.geometry = newGeo
}

const ROUTE_YELLOW = 0xf5c518
const ROUTE_YELLOW_EMISSIVE = 0xd9a400

// Linha do minimapa verde quando o utilizador está perto do destino
const setRouteLineGreen = (green: boolean) => {
  const mat = state.routeLineMat
  if (!mat || mat.userData.navIsGreen === green) return
  mat.userData.navIsGreen = green
  mat.color?.setHex?.(green ? ARROW_GREEN : ROUTE_YELLOW)
  mat.emissive?.setHex?.(green ? ARROW_GREEN_EMISSIVE : ROUTE_YELLOW_EMISSIVE)
}

const disposeMinimapRouteVisual = (world: any) => {
  if (state.routeLineMesh) {
    world?.three?.scene?.remove?.(state.routeLineMesh)
  }
  state.routeLineGeo?.dispose?.()
  state.routeLineMat?.dispose?.()
  state.routeLineMesh = null
  state.routeLineGeo = null
  state.routeLineMat = null
}

// -----------------------------------------------------------------------------
// Interface (Topo + Dropdown + Ticket Check-in + Modal Saída + Cartão + Minimapa)
// -----------------------------------------------------------------------------

const getArrowSvg = (rotationDeg: number, arrived: boolean) => {
  if (arrived) {
    return `
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="10" fill="#22c55e"/>
        <path d="M7.5 12.5L10.5 15.5L16.5 9" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `
  }

  return `
    <svg width="24" height="24" viewBox="0 0 24 24" style="transform: rotate(${rotationDeg}deg); transition: transform 0.2s ease;">
      <path d="M12 3L4.5 11.5H9.5V21H14.5V11.5H19.5L12 3Z" fill="#ffffff"/>
    </svg>
  `
}

const getNextRecommendedStopIndex = (fromIndex: number): number => {
  if (state.stops.length === 0) return 0

  // Procura o próximo produto ainda não visitado (a partir do índice atual)
  for (let offset = 1; offset < state.stops.length; offset++) {
    const idx = (fromIndex + offset) % state.stops.length
    const s = state.stops[idx]
    if (!s.isExit && !state.checkedInKeys.has(s.key)) {
      return idx
    }
  }

  // Se todos os produtos já têm check-in, encaminha diretamente para a Saída
  const exitIdx = state.stops.findIndex((s) => s.isExit)
  if (exitIdx !== -1) return exitIdx

  return (fromIndex + 1) % state.stops.length
}

const hideCheckinTicket = () => {
  if (state.checkinOverlayEl) state.checkinOverlayEl.style.display = 'none'
  state.checkinShownAt = 0
  state.checkinStopEid = 0
}

const hideOverlays = () => {
  hideCheckinTicket()
  if (state.exitOverlayEl) state.exitOverlayEl.style.display = 'none'
}

const showProductCheckinTicket = (stop: ActiveStop) => {
  if (!state.checkinOverlayEl || !state.checkinProductEl || !state.checkinNextBtnEl) return

  const productDesc = stop.product && stop.product !== stop.brand
    ? `${stop.brand} — ${stop.product}`
    : stop.brand

  state.checkinProductEl.textContent = productDesc

  const nextIdx = getNextRecommendedStopIndex(state.selectedStopIndex)
  const nextStop = state.stops[nextIdx]

  if (nextStop && nextStop.isExit) {
    state.checkinNextBtnEl.textContent = 'Seguir para a Saída'
  } else if (nextStop && nextIdx !== state.selectedStopIndex) {
    state.checkinNextBtnEl.textContent = `Próximo: ${nextStop.brand}`
  } else {
    state.checkinNextBtnEl.textContent = 'Continuar'
  }

  state.checkinOverlayEl.style.display = 'flex'
  state.checkinShownAt = performance.now()
  state.checkinStopEid = stop.eid

  // Reinicia a barra de contagem decrescente (100% -> 0% em 10 s)
  const bar = state.checkinTimerBarEl
  if (bar) {
    bar.style.transition = 'none'
    bar.style.width = '100%'
    void bar.offsetWidth
    bar.style.transition = `width ${CHECKIN_AUTO_DISMISS_MS}ms linear`
    bar.style.width = '0%'
  }
}

// Fecha o cartão de chegada após o tempo limite ou se o utilizador se afastar
const updateCheckinAutoDismiss = (world: any, camX: number, camZ: number, now: number) => {
  if (!state.checkinShownAt) return
  let expired = now - state.checkinShownAt >= CHECKIN_AUTO_DISMISS_MS
  if (!expired && state.checkinStopEid) {
    const p = ecs.math.vec3.zero()
    world.transform.getWorldPosition(state.checkinStopEid, p)
    expired = Math.hypot(p.x - camX, p.z - camZ) > CHECKIN_DISMISS_DISTANCE
  }
  if (!expired) return

  // Mesmo comportamento do botão "Próximo": avança para o próximo produto
  // por visitar (ou para a Saída). selectStop também fecha o cartão.
  const reachedEid = state.checkinStopEid
  hideCheckinTicket()
  if (state.stops[state.selectedStopIndex]?.eid === reachedEid) {
    selectStop(getNextRecommendedStopIndex(state.selectedStopIndex))
  }
}

const showExitFinishedModal = () => {
  hideCheckinTicket()
  if (state.exitOverlayEl) state.exitOverlayEl.style.display = 'flex'
}

const selectStop = (index: number) => {
  if (state.stops.length === 0) return
  const clamped = ((index % state.stops.length) + state.stops.length) % state.stops.length
  state.selectedStopIndex = clamped
  state.smoothDist = -1
  state.currentDirMode = ''
  state.lastDirLabel = ''
  state.lastPathCalcTime = 0
  hideOverlays()
  if (state.selectEl) {
    state.selectEl.value = String(clamped)
  }
  updateProductCard()
}

const resetExperience = () => {
  state.checkedInKeys.clear()
  state.exitReached = false
  state.lastStopsSignature = ''
  state.lastRenderedCardKey = ''
  selectStop(0)
  syncDropdownOptions()
}

const syncDropdownOptions = () => {
  if (!state.selectEl) return

  const checkedSig = Array.from(state.checkedInKeys).sort().join(',')
  const sig = `${state.stops.map((s) => `${s.key}:${s.brand}:${s.product}:${s.isExit}`).join('|')}#${checkedSig}`
  if (sig === state.lastStopsSignature) return
  state.lastStopsSignature = sig

  state.selectEl.innerHTML = ''
  state.stops.forEach((stop, idx) => {
    const opt = document.createElement('option')
    opt.value = String(idx)
    const isChecked = state.checkedInKeys.has(stop.key)
    if (stop.isExit) {
      opt.textContent = `→ ${stop.brand}`
    } else {
      const prefix = isChecked ? '✓ ' : `${idx + 1}. `
      opt.textContent = stop.product && stop.product !== stop.brand
        ? `${prefix}${stop.brand} — ${stop.product}`
        : `${prefix}${stop.brand}`
    }
    state.selectEl!.appendChild(opt)
  })

  if (state.selectedStopIndex >= state.stops.length) {
    state.selectedStopIndex = 0
  }
  state.selectEl.value = String(state.selectedStopIndex)
  updateProductCard()
}

const updateProductCard = () => {
  const stop = state.stops[state.selectedStopIndex]
  if (!stop) return

  const isChecked = state.checkedInKeys.has(stop.key)
  const cardKey = `${state.selectedStopIndex}:${stop.brand}:${stop.product}:${stop.image}:${stop.isExit}:${isChecked}:${state.stops.length}`
  if (cardKey === state.lastRenderedCardKey) return
  state.lastRenderedCardKey = cardKey

  if (state.cardBrandEl) {
    state.cardBrandEl.textContent = stop.isExit
      ? stop.brand.toUpperCase()
      : (isChecked ? `${stop.brand.toUpperCase()} ✓` : stop.brand.toUpperCase())
    state.cardBrandEl.style.color = stop.isExit || isChecked ? '#15803d' : '#111827'
  }

  if (state.cardProductEl) {
    state.cardProductEl.textContent = stop.isExit
      ? 'Dirija-se à saída da loja'
      : (stop.product || stop.brand)
  }

  if (state.cardImgEl && state.cardImgFallbackEl) {
    if (stop.isExit) {
      state.cardImgEl.style.display = 'none'
      state.cardImgFallbackEl.style.display = 'flex'
      state.cardImgFallbackEl.style.background = '#dcfce7'
      state.cardImgFallbackEl.style.color = '#15803d'
      state.cardImgFallbackEl.innerHTML = `
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M10 17l5-5-5-5v3H3v4h7v3zm9-14H11v2h8v14h-8v2h8a2 2 0 002-2V5a2 2 0 00-2-2z" fill="#15803d"/>
        </svg>
      `
    } else if (stop.image) {
      state.cardImgEl.style.display = 'block'
      state.cardImgFallbackEl.style.display = 'none'
      state.cardImgEl.src = stop.image
      state.cardImgEl.alt = stop.product || stop.brand
    } else {
      state.cardImgEl.style.display = 'none'
      state.cardImgFallbackEl.style.display = 'flex'
      state.cardImgFallbackEl.style.background = isChecked ? '#dcfce7' : '#fef3c7'
      state.cardImgFallbackEl.style.color = isChecked ? '#15803d' : '#92400e'
      state.cardImgFallbackEl.textContent = isChecked ? '✓' : stop.brand.slice(0, 2).toUpperCase()
    }
  }

  if (state.cardNextBtnEl) {
    if (state.stops.length <= 1) {
      state.cardNextBtnEl.style.display = 'none'
    } else if (stop.isExit) {
      state.cardNextBtnEl.style.display = 'inline-flex'
      state.cardNextBtnEl.textContent = 'Recomeçar'
      state.cardNextBtnEl.style.background = '#e5e7eb'
      state.cardNextBtnEl.style.color = '#111827'
    } else {
      const nextIdx = getNextRecommendedStopIndex(state.selectedStopIndex)
      const nextStop = state.stops[nextIdx]
      state.cardNextBtnEl.style.display = 'inline-flex'
      state.cardNextBtnEl.textContent = nextStop?.isExit ? 'Ir p/ Saída' : 'Próximo'
      state.cardNextBtnEl.style.background = nextStop?.isExit ? '#22c55e' : '#f5c518'
      state.cardNextBtnEl.style.color = nextStop?.isExit ? '#ffffff' : '#111111'
    }
  }
}

const createUI = () => {
  document.getElementById(UI_ID)?.remove()

  const root = document.createElement('div')
  root.id = UI_ID
  root.style.cssText = `
    position: fixed;
    inset: 0;
    z-index: 9990;
    pointer-events: none;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  `

  const topStack = document.createElement('div')
  topStack.style.cssText = `
    position: absolute;
    top: max(12px, env(safe-area-inset-top));
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 28px);
    max-width: 420px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
  `

  // 1. Barra de navegação (direção + distância real pelo corredor)
  const topBar = document.createElement('div')
  topBar.style.cssText = `
    width: 100%;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 999px;
    background: rgba(16, 18, 22, 0.92);
    color: #ffffff;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(8px);
  `

  const leftGroup = document.createElement('div')
  leftGroup.style.cssText = 'display:flex; align-items:center; gap:10px; min-width:0; flex:1;'

  state.dirIconEl = document.createElement('div')
  state.dirIconEl.style.cssText = 'width:26px; height:26px; display:flex; align-items:center; justify-content:center; flex-shrink:0;'
  state.dirIconEl.innerHTML = getArrowSvg(0, false)

  state.dirTextEl = document.createElement('div')
  state.dirTextEl.textContent = 'Siga em Frente'
  state.dirTextEl.style.cssText = `
    font-size: 16px;
    font-weight: 700;
    color: #ffffff;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `
  leftGroup.append(state.dirIconEl, state.dirTextEl)

  const distPill = document.createElement('div')
  distPill.style.cssText = `
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 6px 12px;
    border-radius: 999px;
    background: #f5c518;
    color: #111111;
    font-size: 14px;
    font-weight: 800;
  `
  distPill.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
      <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 110-5 2.5 2.5 0 010 5z" fill="#111111"/>
    </svg>
  `
  state.distTextEl = document.createElement('span')
  state.distTextEl.textContent = '-- m'
  distPill.appendChild(state.distTextEl)

  topBar.append(leftGroup, distPill)

  // 2. Barra dropdown compacta logo por baixo da barra de navegação
  const compactDropdownWrap = document.createElement('div')
  compactDropdownWrap.style.cssText = `
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 85%;
    padding: 4px 10px;
    border-radius: 999px;
    background: rgba(16, 18, 22, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(6px);
    pointer-events: auto;
  `

  const dropLabel = document.createElement('span')
  dropLabel.textContent = 'Alvo:'
  dropLabel.style.cssText = 'font-size: 11px; font-weight: 700; color: #f5c518; flex-shrink: 0;'

  state.selectEl = document.createElement('select')
  state.selectEl.style.cssText = `
    max-width: 210px;
    padding: 2px 4px;
    border: 0;
    background: transparent;
    color: #ffffff;
    font-size: 12px;
    font-weight: 600;
    outline: none;
    cursor: pointer;
    text-overflow: ellipsis;
  `
  state.selectEl.addEventListener('change', () => {
    const idx = Number(state.selectEl?.value || 0)
    if (!Number.isNaN(idx)) {
      selectStop(idx)
    }
  })

  compactDropdownWrap.append(dropLabel, state.selectEl)
  // Aviso de tracking limitado (escondido quando o tracking está normal)
  state.trackingBannerEl = document.createElement('div')
  state.trackingBannerEl.style.cssText = `
    display: none;
    max-width: 85%;
    padding: 6px 12px;
    border-radius: 12px;
    background: rgba(234, 88, 12, 0.92);
    color: #ffffff;
    font-size: 12px;
    font-weight: 700;
    text-align: center;
  `
  updateTrackingBanner()

  // Indicador do modo passos e botão de autorização dos sensores (iOS)
  state.stepInfoEl = document.createElement('div')
  state.stepInfoEl.style.cssText = `
    display: none;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(16, 18, 22, 0.78);
    color: #f5c518;
    font-size: 11px;
    font-weight: 700;
  `
  state.stepPermBtnEl = document.createElement('button')
  state.stepPermBtnEl.type = 'button'
  state.stepPermBtnEl.textContent = 'Ativar sensores de movimento'
  state.stepPermBtnEl.style.cssText = `
    display: none;
    padding: 8px 14px;
    border: 0;
    border-radius: 999px;
    background: #f5c518;
    color: #111111;
    font-size: 13px;
    font-weight: 800;
    pointer-events: auto;
    cursor: pointer;
  `
  state.stepPermBtnEl.addEventListener('click', requestStepPermission)
  updateStepUi()

  topStack.append(
    topBar,
    compactDropdownWrap,
    state.trackingBannerEl,
    state.stepInfoEl,
    state.stepPermBtnEl
  )
  root.appendChild(topStack)

  // 3. Ticket Verde de Check-in ao chegar ao produto
  state.checkinOverlayEl = document.createElement('div')
  state.checkinOverlayEl.style.cssText = `
    display: none;
    position: absolute;
    top: 34%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: calc(100% - 48px);
    max-width: 320px;
    box-sizing: border-box;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
    padding: 18px 20px;
    border-radius: 20px;
    background: linear-gradient(160deg, #16a34a 0%, #15803d 100%);
    border: 2px dashed rgba(255, 255, 255, 0.75);
    color: #ffffff;
    box-shadow: 0 14px 32px rgba(0, 0, 0, 0.45);
    pointer-events: auto;
  `

  const checkinBadge = document.createElement('div')
  checkinBadge.innerHTML = `
    <svg width="52" height="52" viewBox="0 0 56 56" fill="none">
      <circle cx="28" cy="28" r="26" fill="#ffffff"/>
      <path d="M17 29.5L24.5 37L39.5 20.5" stroke="#16a34a" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `

  const checkinTag = document.createElement('div')
  checkinTag.textContent = 'CHEGOU AO DESTINO'
  checkinTag.style.cssText = `
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.12em;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.22);
  `

  const checkinTitle = document.createElement('div')
  checkinTitle.textContent = 'Chegou ao produto!'
  checkinTitle.style.cssText = 'font-size: 20px; font-weight: 800; line-height: 1.2;'

  state.checkinProductEl = document.createElement('div')
  state.checkinProductEl.textContent = ''
  state.checkinProductEl.style.cssText = 'font-size: 13px; font-weight: 600; color: #dcfce7; margin-bottom: 4px;'

  state.checkinNextBtnEl = document.createElement('button')
  state.checkinNextBtnEl.type = 'button'
  state.checkinNextBtnEl.textContent = 'Próximo Destino'
  state.checkinNextBtnEl.style.cssText = `
    width: 100%;
    padding: 11px 16px;
    border: 0;
    border-radius: 12px;
    background: #ffffff;
    color: #15803d;
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.checkinNextBtnEl.addEventListener('click', () => {
    const nextIdx = getNextRecommendedStopIndex(state.selectedStopIndex)
    selectStop(nextIdx)
  })

  state.checkinOverlayEl.append(
    checkinBadge,
    checkinTag,
    checkinTitle,
    state.checkinProductEl,
    state.checkinNextBtnEl
  )

  // Barra fina de contagem decrescente do fecho automático
  const timerTrack = document.createElement('div')
  timerTrack.style.cssText = `
    width: 100%;
    height: 4px;
    margin-top: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.25);
    overflow: hidden;
  `
  state.checkinTimerBarEl = document.createElement('div')
  state.checkinTimerBarEl.style.cssText = `
    width: 100%;
    height: 100%;
    border-radius: 999px;
    background: #ffffff;
  `
  timerTrack.appendChild(state.checkinTimerBarEl)
  state.checkinOverlayEl.appendChild(timerTrack)

  root.appendChild(state.checkinOverlayEl)

  // 4. Mensagem Final ao chegar à Saída
  state.exitOverlayEl = document.createElement('div')
  state.exitOverlayEl.style.cssText = `
    display: none;
    position: absolute;
    top: 36%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: calc(100% - 44px);
    max-width: 340px;
    box-sizing: border-box;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 10px;
    padding: 22px 24px;
    border-radius: 22px;
    background: rgba(15, 23, 42, 0.96);
    border: 2px solid #22c55e;
    color: #ffffff;
    box-shadow: 0 16px 38px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(10px);
    pointer-events: auto;
  `

  const exitIcon = document.createElement('div')
  exitIcon.innerHTML = `
    <svg width="56" height="56" viewBox="0 0 56 56" fill="none">
      <circle cx="28" cy="28" r="26" fill="#22c55e"/>
      <path d="M17 29.5L24.5 37L39.5 20.5" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `

  const exitBadge = document.createElement('div')
  exitBadge.textContent = 'SAÍDA'
  exitBadge.style.cssText = `
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.14em;
    color: #22c55e;
    background: rgba(34, 197, 94, 0.16);
    padding: 4px 12px;
    border-radius: 999px;
  `

  const exitTitle = document.createElement('div')
  exitTitle.textContent = 'Chegou ao fim da sua experiência!'
  exitTitle.style.cssText = 'font-size: 20px; font-weight: 800; line-height: 1.25;'

  const exitSubtitle = document.createElement('div')
  exitSubtitle.textContent = 'Obrigado pela sua visita. Volte sempre!'
  exitSubtitle.style.cssText = 'font-size: 14px; color: #cbd5e1; margin-bottom: 4px;'

  const exitRestartBtn = document.createElement('button')
  exitRestartBtn.type = 'button'
  exitRestartBtn.textContent = 'Recomeçar Experiência'
  exitRestartBtn.style.cssText = `
    width: 100%;
    padding: 11px 16px;
    border: 0;
    border-radius: 12px;
    background: #22c55e;
    color: #ffffff;
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
  `
  exitRestartBtn.addEventListener('click', () => {
    resetExperience()
  })

  state.exitOverlayEl.append(exitIcon, exitBadge, exitTitle, exitSubtitle, exitRestartBtn)
  root.appendChild(state.exitOverlayEl)

  // 5. Barra de Produto Atual acima do minimapa
  const productCard = document.createElement('div')
  productCard.style.cssText = `
    position: absolute;
    bottom: calc(${MINIMAP_HEIGHT_RATIO * 100}% + 10px);
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 28px);
    max-width: 420px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.96);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
    pointer-events: auto;
  `

  const thumbBox = document.createElement('div')
  thumbBox.style.cssText = `
    width: 52px;
    height: 52px;
    border-radius: 10px;
    background: #f3f4f6;
    overflow: hidden;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid rgba(0, 0, 0, 0.08);
  `

  state.cardImgEl = document.createElement('img')
  state.cardImgEl.style.cssText = 'width: 100%; height: 100%; object-fit: cover; display: none;'

  state.cardImgFallbackEl = document.createElement('div')
  state.cardImgFallbackEl.style.cssText = `
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #fef3c7;
    color: #92400e;
    font-weight: 800;
    font-size: 16px;
  `
  state.cardImgFallbackEl.textContent = 'AR'

  state.cardImgEl.onerror = () => {
    if (state.cardImgEl) state.cardImgEl.style.display = 'none'
    if (state.cardImgFallbackEl) state.cardImgFallbackEl.style.display = 'flex'
  }

  thumbBox.append(state.cardImgEl, state.cardImgFallbackEl)

  const infoCol = document.createElement('div')
  infoCol.style.cssText = 'flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;'

  state.cardBrandEl = document.createElement('div')
  state.cardBrandEl.textContent = 'MARCA'
  state.cardBrandEl.style.cssText = `
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: #111827;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `

  state.cardProductEl = document.createElement('div')
  state.cardProductEl.textContent = 'Nome do produto'
  state.cardProductEl.style.cssText = `
    font-size: 13px;
    font-weight: 500;
    color: #4b5563;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `

  infoCol.append(state.cardBrandEl, state.cardProductEl)

  state.cardNextBtnEl = document.createElement('button')
  state.cardNextBtnEl.type = 'button'
  state.cardNextBtnEl.textContent = 'Próximo'
  state.cardNextBtnEl.style.cssText = `
    flex-shrink: 0;
    padding: 10px 16px;
    border: 0;
    border-radius: 999px;
    background: #f5c518;
    color: #111111;
    font-size: 13px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  `
  state.cardNextBtnEl.addEventListener('click', () => {
    const active = state.stops[state.selectedStopIndex]
    if (active?.isExit) {
      resetExperience()
    } else {
      const nextIdx = getNextRecommendedStopIndex(state.selectedStopIndex)
      selectStop(nextIdx)
    }
  })

  productCard.append(thumbBox, infoCol, state.cardNextBtnEl)
  root.appendChild(productCard)

  // 6. Moldura do Minimapa 3D (28% inferiores) + marcador do utilizador
  const minimapFrame = document.createElement('div')
  minimapFrame.style.cssText = `
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: ${MINIMAP_HEIGHT_RATIO * 100}%;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    border-top: 3px solid rgba(255, 255, 255, 0.85);
  `

  // Posicionado a cada frame (renderMinimapPass) projetando a posição real do
  // utilizador com a câmara do minimapa, para coincidir com o início da linha.
  const userPin = document.createElement('div')
  userPin.setAttribute('aria-hidden', 'true')
  userPin.style.cssText = `
    position: absolute;
    left: 50%;
    bottom: 50%;
    width: 24px;
    height: 24px;
    transform: translate(-50%, 50%);
    pointer-events: none;
    z-index: 2;
  `
  state.userPinEl = userPin
  userPin.innerHTML = `
    <svg width="24" height="24" viewBox="0 0 24 24" style="display: block; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.8));">
      <polygon points="12,2 21,21 12,16 3,21" fill="#f5c518" stroke="#111111" stroke-width="2"/>
    </svg>
  `
  minimapFrame.appendChild(userPin)
  root.appendChild(minimapFrame)

  document.body.appendChild(root)
}

const removeUI = () => {
  document.getElementById(UI_ID)?.remove()
  state.dirIconEl = null
  state.dirTextEl = null
  state.distTextEl = null
  state.selectEl = null
  state.cardImgEl = null
  state.cardImgFallbackEl = null
  state.cardBrandEl = null
  state.cardProductEl = null
  state.cardNextBtnEl = null
  state.checkinOverlayEl = null
  state.checkinProductEl = null
  state.checkinNextBtnEl = null
  state.userPinEl = null
  state.trackingBannerEl = null
  state.stepInfoEl = null
  state.stepPermBtnEl = null
  state.checkinTimerBarEl = null
  state.checkinShownAt = 0
  state.checkinStopEid = 0
  state.exitOverlayEl = null
  state.lastStopsSignature = ''
  state.lastRenderedCardKey = ''
  state.currentDirMode = ''
  state.lastDirLabel = ''
}

// -----------------------------------------------------------------------------
// Minimapa 3D (Mapa + Linha do Caminho no Minimapa; Seta Flutuante na Câmara AR)
// -----------------------------------------------------------------------------

const restoreRenderer = () => {
  if (
    state.renderer &&
    state.originalRender &&
    state.renderWrapper &&
    state.renderer.render === state.renderWrapper
  ) {
    state.renderer.render = state.originalRender
  }

  if (state.mapObject) state.mapObject.visible = true
  if (state.arrowObject) state.arrowObject.visible = true
  for (const bObj of state.hiddenBlockerObjects) {
    if (bObj) bObj.visible = true
  }
  state.hiddenBlockerObjects = []

  state.renderer = null
  state.originalRender = null
  state.renderWrapper = null
  state.renderingMinimap = false
  state.mapObject = null
  state.arrowObject = null
}

const createMinimapCamera = (sourceCamera: any) => {
  if (!sourceCamera?.clone) return null
  const cam = sourceCamera.clone(false)
  cam.parent = null
  cam.matrixAutoUpdate = true
  cam.matrixWorldAutoUpdate = true
  cam.position.set(0, 0, 0)
  cam.scale.set(1, 1, 1)
  cam.quaternion.identity()
  cam.up.set(0, 1, 0)
  cam.clearViewOffset?.()
  if ('zoom' in cam) cam.zoom = 1
  if ('fov' in cam) cam.fov = 50
  if ('near' in cam) cam.near = 0.1
  if ('far' in cam) cam.far = 1000
  return cam
}

const renderMinimapPass = (
  renderer: any,
  scene: any,
  sourceCamera: any,
  originalRender: any
) => {
  if (!sourceCamera) return

  const prevAutoClear = renderer.autoClear
  const prevScissorTest = renderer.getScissorTest?.() ?? false
  const prevBackground = scene.background
  const prevAlpha = renderer.getClearAlpha?.() ?? 0
  const prevColor: any = {
    isColor: true,
    r: 0,
    g: 0,
    b: 0,
    copy(c: any) {
      this.r = c.r
      this.g = c.g
      this.b = c.b
      return this
    },
  }
  renderer.getClearColor?.(prevColor)

  const rt = renderer.getRenderTarget?.() ?? null
  const pr = rt ? 1 : (renderer.getPixelRatio?.() || 1)
  const rawW = rt?.width ?? renderer.domElement?.width ?? window.innerWidth
  const rawH = rt?.height ?? renderer.domElement?.height ?? window.innerHeight

  const fullW = Math.max(0, Math.floor(rawW / pr))
  const fullH = Math.max(0, Math.floor(rawH / pr))
  const miniH = Math.max(0, Math.floor(fullH * MINIMAP_HEIGHT_RATIO))
  if (fullW === 0 || miniH === 0) return

  try {
    if (!state.miniCamera) {
      state.miniCamera = createMinimapCamera(sourceCamera)
      if (!state.miniCamera) return
    }

    let px = state.displayPos.x
    let py = state.displayPos.y
    let pz = state.displayPos.z
    let fx = state.smoothDir.x
    let fz = state.smoothDir.z

    if (!state.smoothReady) {
      if (!state.rawCamPos) state.rawCamPos = sourceCamera.position.clone()
      if (!state.rawCamDir) state.rawCamDir = sourceCamera.position.clone()
      sourceCamera.getWorldPosition(state.rawCamPos)
      sourceCamera.getWorldDirection(state.rawCamDir)
      px = state.rawCamPos.x
      py = state.rawCamPos.y
      pz = state.rawCamPos.z
      const len = Math.hypot(state.rawCamDir.x, state.rawCamDir.z)
      fx = len > 0.0001 ? state.rawCamDir.x / len : 0
      fz = len > 0.0001 ? state.rawCamDir.z / len : -1
    }

    const alt = Math.max(2, state.minimapHeight)
    state.miniCamera.position.set(
      px - fx * alt * 0.45,
      py + alt,
      pz - fz * alt * 0.45
    )
    state.miniCamera.lookAt(px + fx * 2.0, py, pz + fz * 2.0)
    state.miniCamera.updateMatrix()
    state.miniCamera.updateMatrixWorld(true)

    if ('aspect' in state.miniCamera) {
      state.miniCamera.aspect = fullW / miniH
    }
    state.miniCamera.updateProjectionMatrix?.()

    if (state.mapObject) state.mapObject.visible = true
    if (state.arrowObject) state.arrowObject.visible = false
    for (const a of state.trailArrows) a.visible = false
    if (state.routeLineMesh) state.routeLineMesh.visible = state.currentWaypoints.length >= 2

    scene.background = null
    renderer.autoClear = false
    renderer.setScissorTest(true)
    renderer.setScissor(0, 0, fullW, miniH)
    renderer.setViewport(0, 0, fullW, miniH)
    renderer.setClearColor(0x1f242d, 1)
    renderer.clear(true, true, false)

    originalRender(scene, state.miniCamera)

    // Coloca o marcador HTML exatamente sobre a posição do utilizador no
    // chão (mesma altura da linha do percurso).
    if (state.userPinEl) {
      const floorY = (state.navGrid ? state.navGrid.floorY : 0) + 0.14
      const p = state.miniCamera.position.clone().set(px, floorY, pz)
      p.project(state.miniCamera)
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
        const leftPct = Math.min(100, Math.max(0, ((p.x + 1) / 2) * 100))
        const bottomPct = Math.min(100, Math.max(0, ((p.y + 1) / 2) * 100))
        state.userPinEl.style.left = `${leftPct.toFixed(2)}%`
        state.userPinEl.style.bottom = `${bottomPct.toFixed(2)}%`
      }
    }
  } finally {
    scene.background = prevBackground
    renderer.autoClear = prevAutoClear
    renderer.setClearColor?.(prevColor, prevAlpha)
    renderer.setScissorTest?.(prevScissorTest)
    renderer.setScissor(0, 0, fullW, fullH)
    renderer.setViewport(0, 0, fullW, fullH)

    if (state.mapObject) state.mapObject.visible = false
    if (state.routeLineMesh) state.routeLineMesh.visible = false
    if (state.arrowObject) state.arrowObject.visible = !state.exitReached && !state.trailActive
    state.trailArrows.forEach((a, i) => {
      a.visible = i < state.trailShown && !state.exitReached
    })
  }
}

// Limita a resolução de renderização a MAX_PIXEL_RATIO em ecrãs de alta
// densidade (ex.: Pixel 10 Pro XL), reduzindo bastante o trabalho da GPU.
// Se o motor do 8th Wall voltar a redimensionar o canvas acima do limite,
// desiste após algumas tentativas para não "lutar" com ele a cada frame.
const capRendererPixelRatio = (renderer: any) => {
  if (!renderer || state.pixelRatioCapGaveUp) return
  const canvas = renderer.domElement
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return
  const effective = canvas.width / canvas.clientWidth
  if (effective <= MAX_PIXEL_RATIO + 0.05) return

  if (state.pixelRatioCapAttempts >= 3) {
    state.pixelRatioCapGaveUp = true
    console.warn('[navegacao-ar] o motor redimensiona o canvas; limite de resolução não aplicado')
    return
  }
  state.pixelRatioCapAttempts += 1
  renderer.setPixelRatio?.(MAX_PIXEL_RATIO)
  renderer.setSize?.(canvas.clientWidth, canvas.clientHeight, false)
  console.log('[navegacao-ar] resolução limitada', {
    antes: effective.toFixed(2),
    depois: MAX_PIXEL_RATIO,
    canvas: `${canvas.width}x${canvas.height}`,
  })
}

const installRendererHook = (world: any) => {
  const renderer = world.three?.renderer
  const scene = world.three?.scene
  if (!renderer || !scene) return

  if (state.renderer && state.renderer !== renderer) {
    restoreRenderer()
  }
  if (state.renderer === renderer && state.renderWrapper) return

  const originalRender = renderer.render.bind(renderer)

  const renderWrapper = (renderScene: any, camera: any) => {
    const activeCam = world.three?.activeCamera
    if (
      state.renderingMinimap ||
      renderScene !== world.three?.scene ||
      (activeCam && camera !== activeCam)
    ) {
      originalRender(renderScene, camera)
      return
    }

    state.mapObject = state.mapEntity
      ? world.three?.entityToObject?.get(state.mapEntity)
      : null
    state.arrowObject = state.arrowEntity
      ? world.three?.entityToObject?.get(state.arrowEntity)
      : null

    for (const bObj of state.hiddenBlockerObjects) {
      if (bObj) bObj.visible = false
    }

    if (state.mapObject) state.mapObject.visible = false
    if (state.routeLineMesh) state.routeLineMesh.visible = false
    if (state.arrowObject) state.arrowObject.visible = !state.exitReached && !state.trailActive
    originalRender(renderScene, camera)

    state.renderingMinimap = true
    try {
      renderMinimapPass(renderer, renderScene, camera, originalRender)
    } finally {
      state.renderingMinimap = false
    }
  }

  state.renderer = renderer
  state.originalRender = originalRender
  state.renderWrapper = renderWrapper
  renderer.render = renderWrapper
}

// -----------------------------------------------------------------------------
// Movimento de Teste no PC
// -----------------------------------------------------------------------------

const updateKeyboardMovement = (world: any, cameraEntity: any) => {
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
  if (len === 0) return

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
  const pos = ecs.Position.get(world, cameraEntity)
  ecs.Position.set(world, cameraEntity, {
    x: pos.x + (fx * inF + rx * inR) * step,
    y: pos.y,
    z: pos.z + (fz * inF + rz * inR) * step,
  })
}

// -----------------------------------------------------------------------------
// Componente ECS Principal
// -----------------------------------------------------------------------------

ecs.registerComponent({
  name: 'navegacao-ar',

  schema: {
    camara: ecs.eid,
    mapa3D: ecs.eid,
    setaAR: ecs.eid,
    grupoBloqueios: ecs.eid,
    alvo1: ecs.eid,
    nomeAlvo1: ecs.string,
    alvo2: ecs.eid,
    nomeAlvo2: ecs.string,
    alvo3: ecs.eid,
    nomeAlvo3: ecs.string,
    alvo4: ecs.eid,
    nomeAlvo4: ecs.string,
    alvo5: ecs.eid,
    nomeAlvo5: ecs.string,
    alvoSaida: ecs.eid,
    nomeAlvoSaida: ecs.string,
    distanciaSeta: ecs.f32,
    alturaSeta: ecs.f32,
    offsetRotacaoSeta: ecs.f32,
    inclinacaoSeta: ecs.f32,
    pulsarSeta: ecs.f32,
    rastoSetas: ecs.boolean,
    setasMax: ecs.f32,
    setasMin: ecs.f32,
    espacamentoSetas: ecs.f32,
    inicioRasto: ecs.f32,
    distanciaSetasMax: ecs.f32,
    alturaRasto: ecs.f32,
    distanciaVerde: ecs.f32,
    distanciaChegada: ecs.f32,
    modoPassos: ecs.boolean,
    comprimentoPasso: ecs.f32,
    sensibilidadePasso: ecs.f32,
    alturaMinimap: ecs.f32,
    suavizacao: ecs.f32,
  },

  schemaDefaults: {
    nomeAlvo1: 'Kinder',
    nomeAlvo2: 'Gucci',
    nomeAlvo3: 'Toblerone',
    nomeAlvo4: 'Chanel',
    nomeAlvo5: 'Bacalhoa',
    nomeAlvoSaida: 'Saída',
    distanciaSeta: 1.6,
    alturaSeta: -0.35,
    offsetRotacaoSeta: 0,
    inclinacaoSeta: 35,
    pulsarSeta: 0.08,
    rastoSetas: true,
    setasMax: 10,
    setasMin: 2,
    espacamentoSetas: 0.8,
    inicioRasto: 1.5,
    distanciaSetasMax: 20,
    alturaRasto: -0.3,
    distanciaVerde: 4,
    distanciaChegada: 1.5,
    modoPassos: false,
    comprimentoPasso: 0.7,
    sensibilidadePasso: 0.6,
    alturaMinimap: 12,
    suavizacao: 6,
  },

  add: (world, component) => {
    // Ponto de partida = posição da câmara definida no editor (lida antes de o
    // tracking AR passar a controlar a câmara).
    state.startPos = null
    state.startOffset = {x: 0, z: 0}
    state.startLocked = false
    state.startTickAt = 0
    state.trackingEverNormal = false
    try {
      const cam = component.schema.camara
      if (cam) {
        const p = ecs.Position.get(world, cam)
        if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
          state.startPos = {x: p.x, z: p.z}
          console.log('[navegacao-ar] ponto de partida (editor):', p.x.toFixed(2), p.z.toFixed(2))
        }
      }
    } catch (err) {
      console.warn('[navegacao-ar] não foi possível ler a posição inicial da câmara', err)
    }
    state.urlItems = parseUrlProducts()
    state.selectedStopIndex = 0
    state.checkedInKeys.clear()
    state.exitReached = false
    state.lastStopsSignature = ''
    state.lastRenderedCardKey = ''
    state.miniCamera = null
    state.rawCamPos = null
    state.rawCamDir = null
    state.smoothReady = false
    state.smoothDist = -1
    state.lastTickTime = performance.now()
    state.currentDirMode = ''
    state.lastDirLabel = ''
    state.navGrid = null
    state.lastGridBuildTime = 0
    state.mapSeenAt = 0
    state.lastPathCalcTime = 0
    state.lastPathStopKey = ''
    state.currentWaypoints = []
    state.routeVisualDirty = true
    state.routeVisualFrom = {x: Infinity, z: Infinity}
    state.currentRouteDistance = 0
    state.hiddenBlockerObjects = []
    state.pdrReady = false
    state.pendingSteps = 0
    state.stepCount = 0
    state.stepArmed = true
    state.stepFiltered = 0
    state.gravEst = null
    installKeyboard()
    createUI()
  },

  remove: (world) => {
    removeKeyboard()
    removeTrackingListener()
    stopStepListener()
    disposeArrowTrail()
    restoreRenderer()
    disposeMinimapRouteVisual(world)
    removeUI()
  },

  tick: (world, component) => {
    const {
      camara,
      mapa3D,
      setaAR,
      grupoBloqueios,
      alvo1,
      nomeAlvo1,
      alvo2,
      nomeAlvo2,
      alvo3,
      nomeAlvo3,
      alvo4,
      nomeAlvo4,
      alvo5,
      nomeAlvo5,
      alvoSaida,
      nomeAlvoSaida,
      distanciaSeta,
      alturaSeta,
      offsetRotacaoSeta,
      inclinacaoSeta,
      pulsarSeta,
      rastoSetas,
      setasMax,
      setasMin,
      espacamentoSetas,
      inicioRasto,
      distanciaSetasMax,
      alturaRasto,
      distanciaVerde,
      distanciaChegada,
      modoPassos,
      comprimentoPasso,
      sensibilidadePasso,
      alturaMinimap,
      suavizacao,
    } = component.schema

    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0.001, (now - state.lastTickTime) / 1000))
    state.lastTickTime = now

    state.mapEntity = mapa3D
    state.arrowEntity = setaAR
    state.blockersGroupEntity = grupoBloqueios
    state.minimapHeight = Math.max(2, alturaMinimap || 12)

    installRendererHook(world)
    capRendererPixelRatio(world.three?.renderer)

    const currentMapObj = mapa3D ? world.three?.entityToObject?.get?.(mapa3D) : null
    if (currentMapObj) {
      state.mapObject = currentMapObj
    }

    // Grelha de navegação construída UMA só vez. Percorrer os ~311k
    // triângulos do mapa bloqueia a página, por isso espera-se que o modelo
    // esteja carregado e estável (MAP_SETTLE_MS) e constrói-se uma vez. Até lá a
    // rota é uma linha reta até ao alvo.
    if (state.mapObject && !state.navGrid) {
      if (!state.mapSeenAt) {
        let hasMesh = false
        state.mapObject.traverse((n: any) => {
          if (n.isMesh) hasMesh = true
        })
        if (hasMesh) state.mapSeenAt = now
      } else if (now - state.mapSeenAt >= MAP_SETTLE_MS) {
        const built = rebuildNavigationGrid(world, state.mapObject, grupoBloqueios)
        if (built) {
          state.lastGridBuildTime = now
          state.lastPathCalcTime = 0
        } else {
          state.mapSeenAt = now // tenta de novo mais tarde
        }
      }
    }

    // 1. Mapear os 5 alvos de produto ligados no Inspector
    const sceneTargets: {id: string; eid: any; name: string}[] = []
    if (alvo1) sceneTargets.push({id: 'alvo1', eid: alvo1, name: nomeAlvo1 || 'Kinder'})
    if (alvo2) sceneTargets.push({id: 'alvo2', eid: alvo2, name: nomeAlvo2 || 'Gucci'})
    if (alvo3) sceneTargets.push({id: 'alvo3', eid: alvo3, name: nomeAlvo3 || 'Toblerone'})
    if (alvo4) sceneTargets.push({id: 'alvo4', eid: alvo4, name: nomeAlvo4 || 'Chanel'})
    if (alvo5) sceneTargets.push({id: 'alvo5', eid: alvo5, name: nomeAlvo5 || 'Bacalhoa'})

    if (sceneTargets.length === 0 && !alvoSaida) return

    // 2. Construir lista de paragens (produtos do URL ou fallback + Saída no final)
    const stops: ActiveStop[] = []
    if (state.urlItems && state.urlItems.length > 0 && sceneTargets.length > 0) {
      state.urlItems.forEach((item, idx) => {
        const searchKey = normalizeKey(item.target || item.brand || '')
        const matched =
          sceneTargets.find((t, tIdx) => {
            const normName = normalizeKey(t.name)
            return (
              searchKey === normName ||
              searchKey === t.id ||
              searchKey === String(tIdx + 1) ||
              (searchKey.length > 0 && normName.includes(searchKey))
            )
          }) || sceneTargets[idx % sceneTargets.length]

        stops.push({
          key: `${matched.id}_${idx}`,
          eid: matched.eid,
          brand: item.brand || matched.name,
          product: item.product || item.name || matched.name,
          image: item.image || item.img || '',
          isExit: false,
        })
      })
    } else {
      sceneTargets.forEach((t) => {
        stops.push({
          key: t.id,
          eid: t.eid,
          brand: t.name,
          product: `Secção ${t.name}`,
          image: '',
          isExit: false,
        })
      })
    }

    // Acrescenta automaticamente a Saída como destino final do percurso
    if (alvoSaida) {
      stops.push({
        key: 'saida_final',
        eid: alvoSaida,
        brand: nomeAlvoSaida || 'Saída',
        product: 'Dirija-se à saída da loja',
        image: '',
        isExit: true,
      })
    }

    state.stops = stops
    syncDropdownOptions()

    const activeStop = stops[state.selectedStopIndex] || stops[0]

    // Mostra apenas o modelo 3D do ponto alvo atualmente ativo (produto ou saída)
    sceneTargets.forEach((t) => {
      const obj = world.three?.entityToObject?.get(t.eid)
      if (obj) obj.visible = t.eid === activeStop.eid
    })
    if (alvoSaida) {
      const exitObj = world.three?.entityToObject?.get(alvoSaida)
      if (exitObj) exitObj.visible = alvoSaida === activeStop.eid
    }

    if (!camara || !activeStop) return

    updateKeyboardMovement(world, camara)

    const targetPos = ecs.math.vec3.zero()
    world.transform.getWorldPosition(activeStop.eid, targetPos)

    // 3. Ler posição e direção brutas da câmara
    let rawX = 0
    let rawY = 0
    let rawZ = 0
    let rawFx = 0
    let rawFz = -1

    const activeThreeCam = world.three?.activeCamera
    if (activeThreeCam) {
      if (!state.rawCamPos) state.rawCamPos = activeThreeCam.position.clone()
      if (!state.rawCamDir) state.rawCamDir = activeThreeCam.position.clone()

      activeThreeCam.getWorldPosition(state.rawCamPos)
      activeThreeCam.getWorldDirection(state.rawCamDir)

      rawX = state.rawCamPos.x
      rawY = state.rawCamPos.y
      rawZ = state.rawCamPos.z

      const dirLen = Math.hypot(state.rawCamDir.x, state.rawCamDir.z)
      if (dirLen > 0.0001) {
        rawFx = state.rawCamDir.x / dirLen
        rawFz = state.rawCamDir.z / dirLen
      }
    } else {
      const ecsPos = ecs.math.vec3.zero()
      world.transform.getWorldPosition(camara, ecsPos)
      rawX = ecsPos.x
      rawY = ecsPos.y
      rawZ = ecsPos.z
    }

    // 4. Suavização exponencial + deadzone
    const smoothSpeed = Math.max(1, suavizacao || 6)
    const posAlpha = 1 - Math.exp(-smoothSpeed * dt)
    const rotAlpha = 1 - Math.exp(-(smoothSpeed * 1.25) * dt)

    installTrackingListener(world)

    // Posição real da câmara (referencial do tracking): é onde a seta AR é
    // desenhada, independentemente do modo.
    const camRealX = rawX
    const camRealZ = rawZ

    // 4-. Alinhamento ao ponto de partida do editor. Enquanto o tracking
    // arranca/calibra, a posição fica presa ao ponto de partida (a diferença
    // é guardada como offset). Fixa-se quando o tracking fica "normal", ao fim
    // de START_LOCK_MAX_MS, ou logo que se usem as teclas no simulador.
    if (!state.startTickAt) state.startTickAt = now
    if (state.startPos && !state.startLocked) {
      const anyKey = !!(keys.w || keys.a || keys.s || keys.d || keys.q || keys.e ||
        keys.arrowup || keys.arrowdown || keys.arrowleft || keys.arrowright)
      state.startOffset = {x: state.startPos.x - rawX, z: state.startPos.z - rawZ}
      const settled = now - state.startTickAt >= START_SETTLE_MS
      if (anyKey || (settled && (state.trackingEverNormal || now - state.startTickAt >= START_LOCK_MAX_MS))) {
        state.startLocked = true
        console.log('[navegacao-ar] alinhado ao ponto de partida; offset',
          state.startOffset.x.toFixed(2), state.startOffset.z.toFixed(2))
      }
    }
    rawX += state.startOffset.x
    rawZ += state.startOffset.z

    state.stepThreshold = Math.max(0.15, sensibilidadePasso || 0.6)

    // 4a. Modo passos: a posição de navegação vem dos passos contados, não do
    // SLAM. O rumo continua a ser o da câmara.
    const stepMode = resolveStepMode(modoPassos)
    if (stepMode !== state.stepModeActive) {
      state.stepModeActive = stepMode
      state.pdrReady = false
      console.log('[navegacao-ar] modo de posição:', stepMode ? 'passos' : 'SLAM')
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
      }
      // Simulador: as teclas WASD movem a câmara; esse movimento é aplicado
      // diretamente, para se poder testar sem acelerómetro.
      const keyMove = !!(keys.w || keys.a || keys.s || keys.d ||
        keys.arrowup || keys.arrowdown || keys.arrowleft || keys.arrowright)
      if (keyMove) {
        state.pdrPos.x += rawX - state.pdrLastCam.x
        state.pdrPos.z += rawZ - state.pdrLastCam.z
      }
      state.pdrLastCam = {x: rawX, z: rawZ}

      if (state.pendingSteps > 0) {
        const stepLen = Math.max(0.3, comprimentoPasso || 0.7)
        state.pdrPos.x += rawFx * stepLen * state.pendingSteps
        state.pdrPos.z += rawFz * stepLen * state.pendingSteps
        state.pendingSteps = 0
        updateStepUi()
      }
      rawX = state.pdrPos.x
      rawZ = state.pdrPos.z
    }

    const fltX = rawX
    const fltY = rawY
    const fltZ = rawZ

    if (!state.smoothReady) {
      state.smoothPos = {x: rawX, y: rawY, z: rawZ}
      state.smoothDir = {x: rawFx, z: rawFz}
      const distFront = distanciaSeta || 1.6
      const yOff = alturaSeta ?? -0.35
      state.smoothArrowPos = {
        x: rawX + rawFx * distFront,
        y: rawY + yOff,
        z: rawZ + rawFz * distFront,
      }
      const initOffsetRad = ((offsetRotacaoSeta || 0) * Math.PI) / 180
      state.smoothYaw = Math.atan2(
        targetPos.x - rawX,
        targetPos.z - rawZ
      ) + initOffsetRad
      state.smoothReady = true
      state.smoothReadyAt = now
    } else {
      const moveDelta = Math.hypot(fltX - state.smoothPos.x, fltZ - state.smoothPos.z)
      if (moveDelta > POS_DEADZONE) {
        state.smoothPos.x += (fltX - state.smoothPos.x) * posAlpha
        state.smoothPos.z += (fltZ - state.smoothPos.z) * posAlpha
      }
      state.smoothPos.y += (fltY - state.smoothPos.y) * (posAlpha * 0.5)

      // Suavização por ângulo (não por vetor): lerp entre vetores quase
      // opostos quase não roda no início e demorava segundos a alinhar.
      const curYaw = Math.atan2(state.smoothDir.x, state.smoothDir.z)
      const rawYaw = Math.atan2(rawFx, rawFz)
      const jump = Math.abs(normalizeAngle(rawYaw - curYaw))
      // No arranque a pose real da câmara (XR/simulador) só chega após alguns
      // frames; e um salto > 90° num frame não é uma rotação humana. Em ambos
      // os casos alinha de imediato em vez de suavizar.
      const settling = now - state.smoothReadyAt < START_SETTLE_MS
      const newYaw = settling || jump > Math.PI / 2
        ? rawYaw
        : lerpAngle(curYaw, rawYaw, rotAlpha)
      state.smoothDir.x = Math.sin(newYaw)
      state.smoothDir.z = Math.cos(newYaw)
      if (settling) {
        state.smoothPos = {x: rawX, y: rawY, z: rawZ}
      }
    }

    const fx = state.smoothDir.x
    const fz = state.smoothDir.z

    const camX = state.smoothPos.x
    const camY = state.smoothPos.y
    const camZ = state.smoothPos.z
    const offRoute = state.currentWaypoints.length >= 2
      ? projectOntoPath(state.currentWaypoints, {x: camX, z: camZ}).dist
      : Infinity
    state.displayPos = {x: camX, y: camY, z: camZ}

    // 5. Calcular caminho A* contornando os Bloqueios e paredes do mapa.
    // A rota é mantida estável: só é recalculada ao mudar de alvo, ao sair da
    // rota, ou periodicamente.
    const stopKey = `${activeStop.key}_${targetPos.x.toFixed(2)}_${targetPos.z.toFixed(2)}`

    if (
      stopKey !== state.lastPathStopKey ||
      now - state.lastPathCalcTime > REPATH_INTERVAL_MS ||
      offRoute > OFF_ROUTE_REPATH
    ) {
      state.lastPathStopKey = stopKey
      state.lastPathCalcTime = now

      const pathResult = computePathAStar(
        state.navGrid,
        {x: camX, z: camZ},
        {x: targetPos.x, z: targetPos.z}
      )
      state.currentWaypoints = pathResult.points
      state.routeVisualDirty = true
    }

    // Parte da rota que falta percorrer, a partir da posição atual
    let remainingPath: WorldPoint[] = state.currentWaypoints
    if (state.currentWaypoints.length >= 2) {
      const proj = projectOntoPath(state.currentWaypoints, {x: camX, z: camZ})
      remainingPath = [{x: camX, z: camZ}, ...state.currentWaypoints.slice(proj.segIndex + 1)]
    }
    state.currentRouteDistance = pathLength(remainingPath)

    // Linha do minimapa ancorada à posição atual do utilizador: o primeiro
    // ponto do caminho é substituído pela posição em tempo real, para a linha
    // partir sempre do utilizador até ao destino sem atraso.
    if (
      state.currentWaypoints.length >= 2 &&
      (state.routeVisualDirty ||
        Math.hypot(camX - state.routeVisualFrom.x, camZ - state.routeVisualFrom.z) > 0.03)
    ) {
      state.routeVisualDirty = false
      state.routeVisualFrom = {x: camX, z: camZ}
      updateMinimapRouteVisual(world, remainingPath)
      if (!state.routeLineMesh) state.routeVisualDirty = true
    }

    const nextTurnPoint = getSteeringWaypoint(remainingPath, 1.45)

    // Rasto de setas ao longo do percurso. A posição de navegação pode estar
    // deslocada do referencial do tracking (alinhamento ao ponto de partida /
    // modo passos), por isso os pontos da rota são convertidos de volta.
    let trailDrawn = false
    if (setaAR && rastoSetas !== false && !state.trailFailed) { try {
      const routeLeft = state.currentRouteDistance > 0
        ? state.currentRouteDistance
        : Math.hypot(targetPos.x - camX, targetPos.z - camZ)
      const greenAt = distanciaVerde ?? 4
      const nMax = Math.max(1, Math.round(setasMax || 10))
      const nMin = Math.max(1, Math.min(nMax, Math.round(setasMin || 2)))
      const farAt = Math.max(greenAt + 1, distanciaSetasMax || 20)
      const f = Math.min(1, Math.max(0, (routeLeft - greenAt) / (farAt - greenAt)))
      const count = Math.round(nMin + (nMax - nMin) * f)
      // O rasto é preso à câmara real: o início do percurso (posição de
      // navegação) corresponde exatamente à posição real da câmara.
      const offX = camRealX - camX
      const offZ = camRealZ - camZ
      const trailPath = remainingPath.length >= 2
        ? remainingPath
        : [{x: camX, z: camZ}, {x: targetPos.x, z: targetPos.z}]
      trailDrawn = updateArrowTrail(world, trailPath, {
        count,
        start: inicioRasto ?? 1.5,
        spacing: espacamentoSetas || 0.8,
        offX,
        offZ,
        y: camY + (alturaRasto ?? -0.3),
        pitchRad: (-(inclinacaoSeta ?? 35) * Math.PI) / 180,
        yawOffset: ((offsetRotacaoSeta || 0) * Math.PI) / 180,
        pulseAmp: pulsarSeta ?? 0.08,
        now,
        green: routeLeft <= greenAt,
      })
    } catch (err) {
      // Uma falha no rasto nunca deve parar a experiência: volta à seta única
      console.error('[navegacao-ar] rasto de setas desativado devido a erro:', err)
      state.trailFailed = true
      trailDrawn = false
      try { disposeArrowTrail() } catch { /* ignora */ }
    } } else if (state.trailArrows.length) {
      hideArrowTrail()
    }
    state.trailActive = trailDrawn

    // 6. Posicionar e rodar a seta 3D na direção do próximo ponto livre
    if (setaAR) {
      const distFront = distanciaSeta || 1.6
      const yOffset = alturaSeta ?? -0.35

      // Ancorada à posição REAL da câmara (sem atraso), para nunca ficar para
      // trás ao andar depressa. A suavização mantém-se apenas na direção do
      // olhar (smoothDir) e na altura, o que evita tremer ao rodar o telemóvel.
      state.smoothArrowPos.x = camRealX + fx * distFront
      state.smoothArrowPos.y += (camY + yOffset - state.smoothArrowPos.y) * posAlpha
      state.smoothArrowPos.z = camRealZ + fz * distFront


      // A direção é medida a partir da câmara (origem do caminho A*), não da
      // posição da seta: a seta está ~distFront à frente, por isso o ponto de
      // lookahead fica muitas vezes ao lado/atrás dela, o que a fazia rodar
      // de lado. Se o lookahead estiver demasiado perto, usa o alvo.
      let toNextX = nextTurnPoint.x - camX
      let toNextZ = nextTurnPoint.z - camZ
      if (Math.hypot(toNextX, toNextZ) < 0.3) {
        toNextX = targetPos.x - camX
        toNextZ = targetPos.z - camZ
      }
      const offsetRad = ((offsetRotacaoSeta || 0) * Math.PI) / 180
      const targetYaw = Math.atan2(toNextX, toNextZ) + offsetRad

      state.smoothYaw = lerpAngle(state.smoothYaw, targetYaw, rotAlpha)

      // Pulso para a frente/trás na direção apontada: o movimento torna a
      // direção legível mesmo quando a seta é vista de trás.
      const pulseAmp = pulsarSeta ?? 0.08
      const pulse = pulseAmp > 0 ? Math.sin((now / 1000) * Math.PI * 2 * 0.9) * pulseAmp : 0
      const arYaw = state.smoothYaw
      ecs.Position.set(world, setaAR, {
        x: state.smoothArrowPos.x + Math.sin(arYaw) * pulse,
        y: state.smoothArrowPos.y,
        z: state.smoothArrowPos.z + Math.cos(arYaw) * pulse,
      })

      // Yaw (Y) * Pitch (X): levanta a ponta para que a face superior fique
      // virada para a câmara, em vez de ser vista de perfil.
      const pitchRad = (-(inclinacaoSeta ?? 35) * Math.PI) / 180
      const sy = Math.sin(arYaw / 2)
      const cy = Math.cos(arYaw / 2)
      const sx = Math.sin(pitchRad / 2)
      const cx = Math.cos(pitchRad / 2)
      ecs.Quaternion.set(world, setaAR, {
        x: cy * sx,
        y: sy * cx,
        z: -sy * sx,
        w: cy * cx,
      })
    }

    // 7. Distância, Check-in no Produto e Chegada à Saída
    const directDist = Math.hypot(targetPos.x - camX, targetPos.z - camZ)
    const rawDist = state.currentRouteDistance > 0 ? state.currentRouteDistance : directDist

    state.smoothDist = state.smoothDist < 0
      ? rawDist
      : state.smoothDist + (rawDist - state.smoothDist) * posAlpha

    const dist = state.smoothDist
    const arrivalLimit = Math.max(0.4, distanciaChegada || 1.5)
    const arrivedNow = directDist <= arrivalLimit || dist <= arrivalLimit

    if (state.distTextEl) {
      const distStr = dist < 10
        ? `${dist.toFixed(1).replace('.', ',')}m`
        : `${Math.round(dist)}m`
      if (state.distTextEl.textContent !== distStr) {
        state.distTextEl.textContent = distStr
      }
    }

    // Seta verde quando está perto do destino
    const greenRange = distanciaVerde ?? 4
    const nearTarget = arrivedNow || dist <= greenRange
    setArrowGreen(state.arrowObject, nearTarget)
    setRouteLineGreen(nearTarget)

    updateCheckinAutoDismiss(world, camX, camZ, now)

    // Dispara Check-in verde (produto) ou Mensagem Final (saída)
    if (arrivedNow) {
      if (activeStop.isExit) {
        if (!state.exitReached) {
          state.exitReached = true
          vibrateDevice()
          showExitFinishedModal()
        }
      } else if (!state.checkedInKeys.has(activeStop.key)) {
        state.checkedInKeys.add(activeStop.key)
        vibrateDevice()
        syncDropdownOptions()
        updateProductCard()
        showProductCheckinTicket(activeStop)
      }
    }

    let nextMode: DirectionMode = state.currentDirMode || 'front'
    let label = 'Siga em Frente'
    let iconRot = 0

    if (arrivedNow) {
      nextMode = 'arrived'
      label = activeStop.isExit ? 'Chegou à Saída' : `Encontrou: ${activeStop.brand}`
    } else {
      const dx = nextTurnPoint.x - camX
      const dz = nextTurnPoint.z - camZ
      const segDist = Math.max(0.0001, Math.hypot(dx, dz))
      const tx = dx / segDist
      const tz = dz / segDist

      const cross = fx * tz - fz * tx
      const dot = fx * tx + fz * tz
      const angleDeg = (Math.atan2(cross, dot) * 180) / Math.PI
      const absAngle = Math.abs(angleDeg)

      const frontLimit = state.currentDirMode === 'front' ? 32 : 22
      const backLimit = state.currentDirMode === 'back' ? 128 : 142

      if (absAngle <= frontLimit) {
        nextMode = 'front'
        label = 'Siga em Frente'
        iconRot = 0
      } else if (absAngle >= backLimit) {
        nextMode = 'back'
        label = 'Dê Meia Volta'
        iconRot = 180
      } else if (angleDeg > 0) {
        nextMode = 'right'
        label = 'Vire à Direita'
        iconRot = 90
      } else {
        nextMode = 'left'
        label = 'Vire à Esquerda'
        iconRot = -90
      }
    }

    if (nextMode !== state.currentDirMode || label !== state.lastDirLabel) {
      state.currentDirMode = nextMode
      state.lastDirLabel = label
      if (state.dirTextEl) state.dirTextEl.textContent = label
      if (state.dirIconEl) state.dirIconEl.innerHTML = getArrowSvg(iconRot, nextMode === 'arrived')
    }
  },
})