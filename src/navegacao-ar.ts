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
const PITCH_LIMIT_DOWN = (70 * Math.PI) / 180 // seta segue o telemóvel até 70° para baixo
const PITCH_LIMIT_UP = (20 * Math.PI) / 180 // ...e até 20° para cima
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
const GRID_CELL_SIZE = 0.2 // grelha mais fina: bloqueios mais detalhados
const OFF_ROUTE_REPATH = 1.8 // m: só recalcula a rota se sair mesmo do corredor
const OFF_ROUTE_COOLDOWN_MS = 800
const QR_SCAN_INTERVAL_MS = 250

// Modo híbrido (SLAM + contagem de passos)
const HYB_FRAME_JUMP = 0.5 // m num só frame: salto de relocalização do SLAM (ignorado)
const HYB_CONFIRM_WINDOW_MS = 800 // janela usada para confirmar que houve deslocação real
const HYB_MIN_RECENT_MOVE = 0.2 // m na janela: abaixo disto o "passo" é abanar no sítio
const HYB_MIN_SCALE = 0.6 // distância por passo limitada a [0.6, 1.5] x comprimentoPasso
const HYB_MAX_SCALE = 1.5
const HYB_IDLE_MS = 1500 // sem passos há mais do que isto: o utilizador está parado
const HYB_NO_STEP_ACCEPT = 1.2 // m em HYB_IDLE_MS sem passos: aceita (passos não detetados)

type DirectionMode = 'arrived' | 'front' | 'right' | 'left' | 'back'

interface UrlProductPayload {
  id?: string
  target?: string
  brand?: string
  product?: string
  name?: string
  image?: string
  img?: string
  imageUrl?: string
}

interface ActiveStop {
  key: string
  eid: any
  brand: string
  product: string
  image: string
  isExit: boolean
}

interface QrStation {
  index: number
  code: string
  label: string
  eid: any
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

// Leitor de QR code
let qrCanvas: HTMLCanvasElement | null = null
let qrCtx: CanvasRenderingContext2D | null = null
let jsQrLoadPromise: Promise<any> | null = null
let qrCapturePending = false
let qrCanvasReady = false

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
  smoothPitch: 0, // inclinação (para cima/baixo) suavizada da câmara, em rad
  smoothYaw: 0,
  smoothReadyAt: 0,
  displayPos: {x: 0, y: 0, z: 0}, // posição usada pelo minimapa
  trackingLimited: false,
  trackingReason: '',
  trackingWorld: null as any,
  trackingBannerEl: null as HTMLDivElement | null,

  // Modo contagem de passos
  stepModeActive: false, // passos ou híbrido (sensores de movimento ligados)
  hybridActive: false,
  // SLAM "contínuo" (sem saltos de relocalização) e histórico recente
  slamCont: {x: 0, z: 0},
  slamLastRaw: null as null | {x: number, z: number},
  slamHist: [] as {t: number, x: number, z: number}[],
  slamAnchor: {x: 0, z: 0}, // posição SLAM no último movimento aceite
  hybridLastStepAt: 0,
  hybridRejected: 0,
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

  // Transformação tracking -> mapa: nav = Rot(navYawFix) * tracking + startOffset.
  // navYawFix só muda com a leitura de um QR code (alinha a direção).
  navYawFix: 0,
  pendingCalib: null as null | {x: number, z: number, yaw: number | null, label: string},

  // Leitor de QR code + estações
  worldRef: null as any,
  qrStations: [] as QrStation[],
  qrDetector: null as any,
  qrScanTimer: 0 as any,
  qrScanBusy: false,
  scannerOpen: false,
  scannerAutoChecked: false,
  // Até ler o primeiro QR code no arranque, a navegação fica em espera
  awaitingStartCalib: false,
  scannerOverlayEl: null as HTMLDivElement | null,
  scannerStep1El: null as HTMLDivElement | null,
  scannerStep2El: null as HTMLDivElement | null,
  scannerQuickBtnsEl: null as HTMLDivElement | null,
  lastQrButtonsSig: '',
  qrBtnEl: null as HTMLButtonElement | null,
  toastEl: null as HTMLDivElement | null,
  toastTimer: 0 as any,
  stepPermBtnEl: null as HTMLButtonElement | null,
  smoothDist: -1,
  lastTickTime: 0,

  // Navegação e Pathfinding com Bloqueios
  navGrid: null as NavGrid | null,
  navGridVersion: 0,
  lastPathGridVersion: -1,

  // Otimização da ordem dos produtos
  optimizedKeyOrder: [] as string[],
  lastRawStopsSignature: '',
  routeOptimizedGridVersion: -1,
  forceReoptimizeAfterQR: false,
  userManuallySelectedStop: false,

  // Image targets (QR codes reconhecidos como imagem)
  imageTargetWorld: null as any,
  lastImageCalibAt: {} as Record<string, number>,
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
  blockersGroupEntity: 0 as any,
  minimapHeight: 12,

  // Paragens, check-ins e conclusão na saída
  urlItems: null as UrlProductPayload[] | null,
  urlBack: '', // link de regresso ao carrinho do site (#data -> urlBack)
  warnedUnmatched: new Set<string>(),
  backBtnEl: null as HTMLButtonElement | null,
  topBackBtnEl: null as HTMLButtonElement | null, // botão "voltar" persistente (topo esquerdo)

  // Botão "Validar e sair" (saltar para a saída) + confirmação
  exitSkipped: false, // o utilizador confirmou "Sim": o botão deixa de aparecer
  skipExitBtnEl: null as HTMLButtonElement | null,
  skipExitConfirmEl: null as HTMLDivElement | null,
  skipExitBtnShown: false,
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

  // Rotação original (do editor) de cada modelo de alvo, para os virar para o utilizador
  targetBaseQuat: new Map<any, {x: number, y: number, z: number, w: number}>(),
  // Posição do modelo do alvo ativo no referencial do tracking (vista AR)
  arTargetPose: null as null | {eid: any, x: number, z: number},

  // Mensagem final de Saída
  exitOverlayEl: null as HTMLDivElement | null,
}

// -----------------------------------------------------------------------------
// Leitura dos Parâmetros do URL (Website -> GitHub Pages)
// -----------------------------------------------------------------------------

// Formato do site (carrinho): ...#data=<JSON codificado no URL>
//   {"urlBack": "<link de regresso ao carrinho>",
//    "cart": [{"id": "...", "brand": "TOBLERONE", "name": "...", "imageUrl": "..."}]}
// A imagem pode vir como data URI (base64). O "#" não é enviado ao servidor.
const readHashData = (): any | null => {
  const hash = window.location.hash || ''
  // Extração manual: URLSearchParams converteria "+" em espaço (base64)
  const m = hash.match(/(?:^#|&)data=([^&]*)/)
  if (!m) return null
  try {
    return JSON.parse(decodeURIComponent(m[1]))
  } catch (err) {
    console.warn('[navegacao-ar] "data" no URL não é JSON válido:', err)
    return null
  }
}

const hasUrlBack = () => /^https?:\/\//i.test(state.urlBack)

const goBackToCart = () => {
  if (hasUrlBack()) window.location.href = state.urlBack
}

// Botões que levam ao carrinho do site: só aparecem se o URL trouxer urlBack.
// Sem o botão do topo, a barra de navegação ocupa a largura toda (flex).
const updateBackButton = () => {
  const show = hasUrlBack()
  if (state.backBtnEl) state.backBtnEl.style.display = show ? 'block' : 'none'
  if (state.topBackBtnEl) state.topBackBtnEl.style.display = show ? 'flex' : 'none'
}

// O site pode atualizar o #data sem recarregar a página: volta a ler o carrinho
const onHashChange = () => {
  state.urlItems = parseUrlProducts()
  state.warnedUnmatched.clear()
  state.checkedInKeys.clear()
  state.exitReached = false
  state.userManuallySelectedStop = false
  state.selectedStopIndex = 0
  state.lastStopsSignature = ''
  state.lastRenderedCardKey = ''
  updateBackButton()
}

const parseUrlProducts = (): UrlProductPayload[] | null => {
  state.urlBack = ''
  try {
    const data = readHashData()
    if (data && typeof data === 'object') {
      if (typeof data.urlBack === 'string') state.urlBack = data.urlBack
      const cart = Array.isArray(data.cart) ? data.cart : Array.isArray(data) ? data : null
      if (cart && cart.length > 0) {
        console.log('[navegacao-ar] carrinho do URL:', cart.length, 'produtos')
        return cart
      }
    }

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

// Roda um vetor (x, z) por `a` rad no mesmo sentido do yaw = atan2(x, z)
const rotateY = (x: number, z: number, a: number) => {
  const c = Math.cos(a)
  const sn = Math.sin(a)
  return {x: x * c + z * sn, z: -x * sn + z * c}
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

      if (triMaxY > floorY + 0.35 && triMinY < floorY + 2.2) {
        markLineBlocked(va.x, va.z, vb.x, vb.z)
        markLineBlocked(vb.x, vb.z, vc.x, vc.z)
        markLineBlocked(vc.x, vc.z, va.x, va.z)
      }
    }
  }

  // Sem dilatação: com a grelha de 0,2 m as paredes ficam com o contorno real
  const blocked = new Uint8Array(cols * rows)
  blocked.set(mapObstacles)

  const customBlockers = collectOrientedBlockers(world, blockersGroupEid)
  if (customBlockers.length > 0) {
    const testPt = mapObj.position.clone()
    const halfPad = 0.05 // margem mínima: segue a forma exata de cada bloqueio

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
  state.navGridVersion++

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

  const startIdx = start.gz * grid.cols + start.gx
  const goalIdx = goal.gz * grid.cols + goal.gx

  gScore[startIdx] = 0
  fScore[startIdx] = Math.hypot(goal.gx - start.gx, goal.gz - start.gz)

  // Lista aberta como heap binário (com entradas obsoletas ignoradas): muito
  // mais rápido do que procurar o mínimo numa lista, importante com a grelha
  // fina e com o otimizador de rota (várias pesquisas A* seguidas).
  const heapIdx: number[] = []
  const heapF: number[] = []
  const heapPush = (idx: number, f: number) => {
    let i = heapIdx.length
    heapIdx.push(idx)
    heapF.push(f)
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (heapF[parent] <= heapF[i]) break
      ;[heapIdx[parent], heapIdx[i]] = [heapIdx[i], heapIdx[parent]]
      ;[heapF[parent], heapF[i]] = [heapF[i], heapF[parent]]
      i = parent
    }
  }
  const heapPop = (): number => {
    const top = heapIdx[0]
    const lastIdx = heapIdx.pop()!
    const lastF = heapF.pop()!
    if (heapIdx.length > 0) {
      heapIdx[0] = lastIdx
      heapF[0] = lastF
      let i = 0
      const n = heapIdx.length
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let m = i
        if (l < n && heapF[l] < heapF[m]) m = l
        if (r < n && heapF[r] < heapF[m]) m = r
        if (m === i) break
        ;[heapIdx[m], heapIdx[i]] = [heapIdx[i], heapIdx[m]]
        ;[heapF[m], heapF[i]] = [heapF[i], heapF[m]]
        i = m
      }
    }
    return top
  }
  heapPush(startIdx, fScore[startIdx])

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

  while (heapIdx.length > 0) {
    const current = heapPop()
    if (closed[current] === 1) continue // entrada obsoleta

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
        heapPush(nIdx, fScore[nIdx])
      }
    }
  }

  return {
    points: [startWorld, goalWorld],
    distance: Math.hypot(goalWorld.x - startWorld.x, goalWorld.z - startWorld.z),
  }
}

// Ordena os produtos pelo percurso real mais curto (distâncias A*) a partir da
// posição atual até à Saída. Até 7 produtos: procura exaustiva; acima disso:
// vizinho mais próximo + melhoria 2-opt.
const optimizeProductStopsOrder = (
  world: any,
  grid: NavGrid | null,
  startPos: WorldPoint,
  productStops: ActiveStop[],
  exitStop: ActiveStop | null
): string[] => {
  if (productStops.length <= 1) {
    return productStops.map((st) => st.key)
  }

  const tmpVec = ecs.math.vec3.zero()
  const stopPositions: WorldPoint[] = productStops.map((st) => {
    world.transform.getWorldPosition(st.eid, tmpVec)
    return {x: tmpVec.x, z: tmpVec.z}
  })

  let exitPos: WorldPoint | null = null
  if (exitStop) {
    world.transform.getWorldPosition(exitStop.eid, tmpVec)
    exitPos = {x: tmpVec.x, z: tmpVec.z}
  }

  const n = productStops.length
  const nodes: WorldPoint[] = [startPos, ...stopPositions]
  if (exitPos) nodes.push(exitPos)

  const totalNodes = nodes.length
  const distMat: number[][] = Array.from({length: totalNodes}, () => Array(totalNodes).fill(0))
  for (let i = 0; i < totalNodes; i++) {
    for (let j = i + 1; j < totalNodes; j++) {
      const d = computePathAStar(grid, nodes[i], nodes[j]).distance
      distMat[i][j] = d
      distMat[j][i] = d
    }
  }

  const exitIdx = exitPos ? n + 1 : -1

  if (n <= 7) {
    let bestOrder: number[] = []
    let bestScore = Infinity
    const used = new Uint8Array(n + 1)
    const seq: number[] = []

    const backtrack = (lastNode: number, costSoFar: number) => {
      if (costSoFar >= bestScore) return
      if (seq.length === n) {
        const exitLeg = exitIdx !== -1 ? distMat[lastNode][exitIdx] : 0
        const nearStartBias = distMat[0][seq[0]] * 0.05
        const totalScore = costSoFar + exitLeg + nearStartBias
        if (totalScore < bestScore) {
          bestScore = totalScore
          bestOrder = [...seq]
        }
        return
      }
      for (let next = 1; next <= n; next++) {
        if (used[next]) continue
        used[next] = 1
        seq.push(next)
        backtrack(next, costSoFar + distMat[lastNode][next])
        seq.pop()
        used[next] = 0
      }
    }

    backtrack(0, 0)
    return bestOrder.map((idx) => productStops[idx - 1].key)
  }

  const visited = new Uint8Array(n + 1)
  const route: number[] = []
  let curr = 0
  for (let step = 0; step < n; step++) {
    let bestNext = -1
    let bestD = Infinity
    for (let cand = 1; cand <= n; cand++) {
      if (!visited[cand] && distMat[curr][cand] < bestD) {
        bestD = distMat[curr][cand]
        bestNext = cand
      }
    }
    visited[bestNext] = 1
    route.push(bestNext)
    curr = bestNext
  }

  const routeCost = (r: number[]) => {
    let c = distMat[0][r[0]] * 1.05
    for (let i = 0; i < r.length - 1; i++) c += distMat[r[i]][r[i + 1]]
    if (exitIdx !== -1) c += distMat[r[r.length - 1]][exitIdx]
    return c
  }

  let improved = true
  while (improved) {
    improved = false
    for (let i = 0; i < route.length - 1; i++) {
      for (let k = i + 1; k < route.length; k++) {
        const candidate = [
          ...route.slice(0, i),
          ...route.slice(i, k + 1).reverse(),
          ...route.slice(k + 1),
        ]
        if (routeCost(candidate) + 0.01 < routeCost(route)) {
          route.splice(0, route.length, ...candidate)
          improved = true
        }
      }
    }
  }

  return route.map((idx) => productStops[idx - 1].key)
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

type PositionMode = 'slam' | 'passos' | 'hibrido'

// Modo escolhido no editor (modoHibrido tem prioridade sobre modoPassos), com
// override opcional pelo URL: ?modo=hibrido | passos | slam
const resolvePositionMode = (hybrid: boolean, steps: boolean): PositionMode => {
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

// -----------------------------------------------------------------------------
// Leitor de QR Code (BarcodeDetector no Android/Chrome, jsQR no iOS)
// -----------------------------------------------------------------------------
// Cada estação (pontoQR1..4) é uma entidade colocada no editor onde o QR
// físico está afixado. Ao ler o QR, a posição de navegação passa a ser a da
// estação e, se qrAlinharDirecao estiver ligado, a direção passa a ser a do
// eixo -Z da entidade (a direção para onde o utilizador olha ao ler o QR).

const showToast = (msg: string) => {
  const el = state.toastEl
  if (!el) return
  el.textContent = msg
  el.style.display = 'block'
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => {
    if (state.toastEl) state.toastEl.style.display = 'none'
  }, 2400)
}

const loadJsQr = (): Promise<any> => {
  if (typeof (window as any).jsQR === 'function') {
    return Promise.resolve((window as any).jsQR)
  }
  if (jsQrLoadPromise) return jsQrLoadPromise

  const loadScript = (src: string) =>
    new Promise<any>((resolve, reject) => {
      const el = document.createElement('script')
      el.src = src
      el.async = true
      el.onload = () =>
        typeof (window as any).jsQR === 'function'
          ? resolve((window as any).jsQR)
          : reject(new Error('jsQR indisponível'))
      el.onerror = reject
      document.head.appendChild(el)
    })

  jsQrLoadPromise = loadScript('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js')
    .catch(() => loadScript('https://unpkg.com/jsqr@1.4.0/dist/jsQR.js'))
    .catch(() => {
      jsQrLoadPromise = null
      return null
    })

  return jsQrLoadPromise
}

const captureSourceToQrCanvas = (source: HTMLVideoElement | HTMLCanvasElement): boolean => {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  if (!srcW || !srcH) return false

  const maxDim = 640
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH))
  const w = Math.max(1, Math.round(srcW * scale))
  const h = Math.max(1, Math.round(srcH * scale))

  if (!qrCanvas) {
    qrCanvas = document.createElement('canvas')
    qrCtx = qrCanvas.getContext('2d', {willReadFrequently: true})
  }
  if (!qrCtx) return false
  if (qrCanvas.width !== w || qrCanvas.height !== h) {
    qrCanvas.width = w
    qrCanvas.height = h
  }

  try {
    qrCtx.drawImage(source, 0, 0, w, h)
    return true
  } catch {
    return false
  }
}

const matchStationByText = (rawText: string): QrStation | null => {
  const norm = normalizeKey(rawText)
  if (!norm || state.qrStations.length === 0) return null

  let paramToken = ''
  try {
    if (rawText.includes('://') || rawText.includes('?')) {
      const u = new URL(rawText, window.location.origin)
      paramToken = normalizeKey(
        u.searchParams.get('qr') || u.searchParams.get('pos') || u.searchParams.get('start') || ''
      )
    }
  } catch {
    // ignora
  }

  for (const st of state.qrStations) {
    const codeNorm = normalizeKey(st.code)
    const labelNorm = normalizeKey(st.label)
    const slotId = `qr${st.index + 1}`
    if (
      norm === codeNorm ||
      norm === labelNorm ||
      norm === slotId ||
      (paramToken && (paramToken === codeNorm || paramToken === slotId)) ||
      (codeNorm.length >= 2 && norm.includes(codeNorm))
    ) {
      return st
    }
  }
  return null
}

// Posição e direção (yaw = atan2(x, z) do eixo -Z) da entidade da estação
const getStationPose = (world: any, station: QrStation) => {
  const p = ecs.math.vec3.zero()
  world.transform.getWorldPosition(station.eid, p)

  let q: any = null
  const obj = world.three?.entityToObject?.get(station.eid)
  if (obj && typeof obj.getWorldQuaternion === 'function') {
    obj.updateMatrixWorld?.(true)
    q = obj.quaternion.clone()
    obj.getWorldQuaternion(q)
  } else {
    try {
      q = ecs.Quaternion.get(world, station.eid)
    } catch {
      q = null
    }
  }

  let yaw: number | null = null
  if (q) {
    const x = q.x || 0
    const y = q.y || 0
    const z = q.z || 0
    const w = q.w ?? 1
    const fx = -2 * (x * z + w * y)
    const fz = -(1 - 2 * (x * x + y * y))
    if (Math.hypot(fx, fz) > 1e-4) yaw = Math.atan2(fx, fz)
  }
  return {x: p.x, z: p.z, yaw}
}

const stopQrScannerLoop = () => {
  if (state.qrScanTimer) {
    clearInterval(state.qrScanTimer)
    state.qrScanTimer = 0
  }
  state.qrScanBusy = false
  qrCapturePending = false
  qrCanvasReady = false
}

const closeScanner = () => {
  state.scannerOpen = false
  stopQrScannerLoop()
  if (state.scannerOverlayEl) state.scannerOverlayEl.style.display = 'none'
}

// station = null -> "começar na entrada" (ponto de partida do editor)
const calibrateAtStation = (station: QrStation | null) => {
  const world = state.worldRef
  if (station && world) {
    const pose = getStationPose(world, station)
    state.pendingCalib = {x: pose.x, z: pose.z, yaw: pose.yaw, label: station.label}
    state.awaitingStartCalib = false
    vibrateDevice([120])
    showToast(`Posição: ${station.label} ✓`)
  } else if (state.startPos && state.startLocked) {
    // Já em navegação: volta a colocar o utilizador no ponto de partida
    state.pendingCalib = {x: state.startPos.x, z: state.startPos.z, yaw: null, label: 'entrada'}
    showToast('Posição: entrada ✓')
  }
  // (no arranque, sem QR, o alinhamento normal ao ponto de partida continua)
  closeScanner()
}

const startQrScannerLoop = () => {
  stopQrScannerLoop()

  const DetectorCtor = (window as any).BarcodeDetector
  if (typeof DetectorCtor === 'function' && !state.qrDetector) {
    try {
      state.qrDetector = new DetectorCtor({formats: ['qr_code']})
    } catch {
      state.qrDetector = null
    }
  }
  if (!state.qrDetector) {
    void loadJsQr()
  }

  state.qrScanTimer = setInterval(async () => {
    if (!state.scannerOpen || state.qrScanBusy) return
    state.qrScanBusy = true
    try {
      // Fonte da imagem: o <video> da câmara, ou o canvas do renderer
      // (capturado logo após a renderização, ver installRendererHook)
      let videoSource: HTMLVideoElement | null = null
      const videos = document.querySelectorAll('video')
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i]
        if (!v.paused && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
          videoSource = v
          break
        }
      }

      let hasFrame = false
      if (videoSource) {
        hasFrame = captureSourceToQrCanvas(videoSource)
      } else if (qrCanvasReady && qrCanvas) {
        qrCanvasReady = false
        hasFrame = true
      } else {
        qrCapturePending = true
        return
      }
      if (!hasFrame || !qrCanvas || !qrCtx) return

      // Android / Chrome: BarcodeDetector nativo
      if (state.qrDetector) {
        const codes = await state.qrDetector.detect(qrCanvas)
        for (const code of codes || []) {
          const raw = String(code.rawValue || '').trim()
          const matched = raw ? matchStationByText(raw) : null
          if (matched) {
            calibrateAtStation(matched)
            return
          }
        }
        return
      }

      // iOS (Safari / Chrome iOS) e restantes: jsQR
      const jsQR = typeof (window as any).jsQR === 'function'
        ? (window as any).jsQR
        : await loadJsQr()
      if (!jsQR) return

      const imgData = qrCtx.getImageData(0, 0, qrCanvas.width, qrCanvas.height)
      const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
        inversionAttempts: 'attemptBoth',
      })
      const raw = String(decoded?.data || '').trim()
      const matched = raw ? matchStationByText(raw) : null
      if (matched) calibrateAtStation(matched)
    } catch {
      // frame ocupado: tenta no ciclo seguinte
    } finally {
      state.qrScanBusy = false
    }
  }, QR_SCAN_INTERVAL_MS)
}

// Image targets: os QR codes também podem ser registados no 8th Wall como
// image targets com o mesmo nome da estação (qr1, qr2...). Ao serem
// reconhecidos pela câmara, calibram a posição mesmo sem o leitor aberto.
const IMG_FOUND_EVT = (ecs.events as any)?.REALITY_IMAGE_FOUND || 'reality.imagefound'
const IMAGE_RECALIB_COOLDOWN_MS = 5000

const onImageTargetFound = (event: any) => {
  const d = event?.data ?? event ?? {}
  const name = String(d.name || '')
  const matched = matchStationByText(name)
  console.log('[navegacao-ar] image target encontrado:', name, matched ? `-> ${matched.label}` : '(sem estação)')
  if (!matched) return
  const now = performance.now()
  const last = state.lastImageCalibAt[matched.code] || 0
  if (now - last < IMAGE_RECALIB_COOLDOWN_MS) return
  state.lastImageCalibAt[matched.code] = now
  calibrateAtStation(matched)
}

const removeImageTargetListener = () => {
  const w = state.imageTargetWorld
  if (w?.events?.removeListener) {
    w.events.removeListener(w.events.globalId, IMG_FOUND_EVT, onImageTargetFound)
  }
  state.imageTargetWorld = null
}

const installImageTargetListener = (world: any) => {
  if (state.imageTargetWorld === world || !world?.events?.addListener) return
  removeImageTargetListener()
  world.events.addListener(world.events.globalId, IMG_FOUND_EVT, onImageTargetFound)
  state.imageTargetWorld = world
}

// Passo 2: mira do leitor sobre a câmara + botões das estações
const showScannerViewfinder = () => {
  if (state.scannerStep1El) state.scannerStep1El.style.display = 'none'
  if (state.scannerStep2El) state.scannerStep2El.style.display = 'flex'
  startQrScannerLoop()
}

// startScreen = true: ecrã inicial "Localizar na Loja" (passo 1), como no
// arranque. Caso contrário abre logo a mira (botão QR durante a navegação).
const openScanner = (startScreen = false) => {
  if (state.qrStations.length === 0) {
    showToast('Nenhum ponto QR configurado')
    return
  }
  state.scannerOpen = true
  if (state.scannerOverlayEl) state.scannerOverlayEl.style.display = 'flex'
  if (startScreen) {
    stopQrScannerLoop()
    if (state.scannerStep1El) state.scannerStep1El.style.display = 'flex'
    if (state.scannerStep2El) state.scannerStep2El.style.display = 'none'
  } else {
    showScannerViewfinder()
  }
}

const syncQrQuickButtons = () => {
  const wrap = state.scannerQuickBtnsEl
  if (state.qrBtnEl) state.qrBtnEl.style.display = state.qrStations.length > 0 ? 'inline-flex' : 'none'
  if (!wrap) return

  const sig = state.qrStations.map((st) => `${st.code}:${st.label}`).join('|')
  if (sig === state.lastQrButtonsSig) return
  state.lastQrButtonsSig = sig

  wrap.innerHTML = ''
  const makeBtn = (text: string, onClick: () => void, primary = false) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = text
    btn.style.cssText = `
      padding: 8px 12px;
      border: 1px solid rgba(255, 255, 255, 0.28);
      border-radius: 999px;
      background: ${primary ? '#f5c518' : 'rgba(16, 18, 22, 0.78)'};
      color: ${primary ? '#111111' : '#ffffff'};
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      touch-action: manipulation;
    `
    btn.addEventListener('click', () => {
      // Um toque do utilizador: aproveita para pedir os sensores no iOS
      if (state.stepPermissionNeeded) requestStepPermission()
      onClick()
    })
    wrap.appendChild(btn)
  }
  // Botões manuais (útil no simulador ou se a leitura falhar)
  state.qrStations.forEach((st) => makeBtn(st.label, () => calibrateAtStation(st)))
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

// "Validar e sair": visível enquanto houver uma Saída configurada, o destino
// atual não for a Saída e o utilizador ainda não tiver confirmado a saída.
const updateSkipExitButton = () => {
  const active = state.stops[state.selectedStopIndex]
  const hasExit = state.stops.some((st) => st.isExit)
  const show =
    hasExit &&
    !!active &&
    !active.isExit &&
    !state.exitSkipped &&
    !state.exitReached &&
    !state.awaitingStartCalib &&
    !state.scannerOpen
  if (show === state.skipExitBtnShown) return
  state.skipExitBtnShown = show
  if (state.skipExitBtnEl) state.skipExitBtnEl.style.display = show ? 'inline-flex' : 'none'
  if (!show && state.skipExitConfirmEl) state.skipExitConfirmEl.style.display = 'none'
}

const showSkipExitConfirm = () => {
  if (state.skipExitConfirmEl) state.skipExitConfirmEl.style.display = 'flex'
}

const hideSkipExitConfirm = () => {
  if (state.skipExitConfirmEl) state.skipExitConfirmEl.style.display = 'none'
}

// "Sim": salta diretamente para a Saída; o botão não volta a aparecer
const confirmSkipToExit = () => {
  hideSkipExitConfirm()
  const exitIdx = state.stops.findIndex((st) => st.isExit)
  if (exitIdx === -1) return
  state.exitSkipped = true
  selectStop(exitIdx, true)
  updateSkipExitButton()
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

let exitSpacingSync: (() => void) | null = null

const showExitFinishedModal = () => {
  hideCheckinTicket()
  updateBackButton()
  exitSpacingSync?.()
  if (state.exitOverlayEl) state.exitOverlayEl.style.display = 'flex'
}

const selectStop = (index: number, isManual = false) => {
  if (state.stops.length === 0) return
  // Escolha manual: a ordem otimizada deixa de reorganizar as paragens
  if (isManual) state.userManuallySelectedStop = true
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
  state.exitSkipped = false
  hideSkipExitConfirm()
  state.lastStopsSignature = ''
  state.lastRenderedCardKey = ''
  state.userManuallySelectedStop = false
  state.optimizedKeyOrder = []
  state.routeOptimizedGridVersion = -1
  state.forceReoptimizeAfterQR = true
  selectStop(0)
  syncDropdownOptions()

  // Recomeça no leitor de QR code (ecrã inicial), como no arranque: a
  // navegação fica em espera até ser lido um QR
  if (state.qrStations.length > 0) {
    state.awaitingStartCalib = true
    openScanner(true)
  }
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

  // Linha do topo: botão "voltar ao carrinho" + barra de navegação
  const topRow = document.createElement('div')
  topRow.style.cssText = `
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
  `
  state.topBackBtnEl = document.createElement('button')
  state.topBackBtnEl.type = 'button'
  state.topBackBtnEl.title = 'Voltar ao carrinho'
  state.topBackBtnEl.setAttribute('aria-label', 'Voltar ao carrinho')
  state.topBackBtnEl.style.cssText = `
    display: none;
    flex-shrink: 0;
    width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    align-items: center;
    justify-content: center;
    background: rgba(16, 18, 22, 0.92);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    pointer-events: auto;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.topBackBtnEl.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"
      stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M19 12H5"/>
      <path d="M11 6l-6 6 6 6"/>
    </svg>
  `
  state.topBackBtnEl.addEventListener('click', goBackToCart)

  // 1. Barra de navegação (direção + distância real pelo corredor)
  const topBar = document.createElement('div')
  topBar.style.cssText = `
    flex: 1;
    min-width: 0;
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
  topRow.append(state.topBackBtnEl, topBar)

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
      selectStop(idx, true)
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

  // Botão discreto para ler um QR code de posição (ao lado do alvo)
  state.qrBtnEl = document.createElement('button')
  state.qrBtnEl.type = 'button'
  state.qrBtnEl.textContent = 'QR'
  state.qrBtnEl.title = 'Ler QR code de posição'
  state.qrBtnEl.style.cssText = `
    display: none;
    align-items: center;
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid rgba(245, 197, 24, 0.6);
    background: rgba(16, 18, 22, 0.82);
    color: #f5c518;
    font-size: 11px;
    font-weight: 800;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
  `
  state.qrBtnEl.addEventListener('click', () => {
    if (state.stepPermissionNeeded) requestStepPermission()
    openScanner()
  })

  const subRow = document.createElement('div')
  subRow.style.cssText = 'display: flex; align-items: center; justify-content: center; gap: 8px; max-width: 100%;'
  subRow.append(compactDropdownWrap, state.qrBtnEl)

  state.toastEl = document.createElement('div')
  state.toastEl.style.cssText = `
    display: none;
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(22, 163, 74, 0.94);
    color: #ffffff;
    font-size: 12px;
    font-weight: 700;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  `

  topStack.append(
    topRow,
    subRow,
    state.toastEl,
    state.trackingBannerEl,
    state.stepInfoEl,
    state.stepPermBtnEl
  )
  root.appendChild(topStack)

  // Ecrã do leitor de QR code (mira transparente sobre a câmara)
  state.scannerOverlayEl = document.createElement('div')
  state.scannerOverlayEl.style.cssText = `
    position: fixed;
    inset: 0;
    z-index: 9995;
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    box-sizing: border-box;
    background: rgba(10, 14, 22, 0.62);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    pointer-events: auto;
    color: #ffffff;
  `

  // Passo 1: ecrã inicial a preto "Tudo pronto para a tua experiência em
  // Realidade Aumentada". O toque no botão serve também para pedir os
  // sensores de movimento (obrigatório no iOS).
  state.scannerStep1El = document.createElement('div')
  state.scannerStep1El.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    z-index: 1;
    box-sizing: border-box;
    padding: 0 14px;
    background: #000000;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
  `
  const step1Icon = document.createElement('div')
  step1Icon.setAttribute('aria-hidden', 'true')
  step1Icon.innerHTML = `
    <svg width="64" height="64" viewBox="0 0 64 64" fill="none"
      stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 18V12a6 6 0 0 1 6-6h6"/>
      <path d="M46 6h6a6 6 0 0 1 6 6v6"/>
      <path d="M58 46v6a6 6 0 0 1-6 6h-6"/>
      <path d="M18 58h-6a6 6 0 0 1-6-6v-6"/>
      <path d="M32 50s-11-11.2-11-20a11 11 0 0 1 22 0c0 8.8-11 20-11 20z"/>
      <circle cx="32" cy="30" r="4"/>
    </svg>
  `
  const step1Title = document.createElement('div')
  step1Title.innerHTML = 'Tudo pronto para<br>a tua experiência em<br>Realidade Aumentada'
  step1Title.style.cssText = `
    margin-top: 72px;
    color: #ffffff;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const startBtn = document.createElement('button')
  startBtn.type = 'button'
  startBtn.textContent = 'Começar a navegação'
  startBtn.style.cssText = `
    width: 100%;
    max-width: 420px;
    margin-top: 56px;
    padding: 11px 18px;
    border: 0;
    border-radius: 999px;
    background: #f9d71c;
    color: #1a1a1a;
    font-family: inherit;
    font-size: 14px;
    font-weight: 400;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `
  startBtn.addEventListener('click', () => {
    if (state.stepPermissionNeeded) requestStepPermission()
    showScannerViewfinder()
  })
  state.scannerStep1El.append(step1Icon, step1Title, startBtn)

  // Passo 2: mira transparente sobre a câmara + botões das estações
  state.scannerStep2El = document.createElement('div')
  state.scannerStep2El.style.cssText = `
    display: none;
    width: 100%;
    max-width: 340px;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 16px;
  `
  const scannerStatus = document.createElement('div')
  scannerStatus.textContent = 'Aponte a câmara para o QR Code mais próximo'
  scannerStatus.style.cssText = `
    padding: 8px 16px;
    border-radius: 999px;
    background: rgba(16, 18, 22, 0.88);
    font-size: 13px;
    font-weight: 700;
    text-align: center;
  `
  const viewfinder = document.createElement('div')
  viewfinder.style.cssText = `
    width: 220px;
    height: 220px;
    border-radius: 22px;
    border: 3px solid #f5c518;
    box-shadow: 0 0 0 2000px rgba(0, 0, 0, 0.35);
    background: transparent;
  `
  state.scannerQuickBtnsEl = document.createElement('div')
  state.scannerQuickBtnsEl.style.cssText = `
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 6px;
    z-index: 2;
  `
  state.lastQrButtonsSig = '-'
  state.scannerStep2El.append(scannerStatus, viewfinder, state.scannerQuickBtnsEl)
  state.scannerOverlayEl.append(state.scannerStep1El, state.scannerStep2El)
  root.appendChild(state.scannerOverlayEl)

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
    selectStop(nextIdx, true)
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

  // 4. Ecrã final ao chegar à Saída: "O teu percurso termina aqui."
  // Fundo preto sólido (como o ecrã inicial), com o botão de pagamento
  // (regressa ao carrinho do site, urlBack) e um botão para recomeçar.
  state.exitOverlayEl = document.createElement('div')
  state.exitOverlayEl.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    z-index: 9996;
    box-sizing: border-box;
    padding: 0 14px;
    background: #000000;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    color: #ffffff;
    pointer-events: auto;
  `

  const exitIcon = document.createElement('div')
  exitIcon.setAttribute('aria-hidden', 'true')
  exitIcon.innerHTML = `
    <svg width="44" height="52" viewBox="0 0 44 52" fill="none"
      stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M22 49S3 31.5 3 20.5a19 19 0 0 1 38 0C41 31.5 22 49 22 49z"/>
      <path d="M14 21l5.5 5.5L30 16"/>
    </svg>
  `

  const exitTitle = document.createElement('div')
  exitTitle.innerHTML = 'O teu percurso<br>termina aqui.'
  exitTitle.style.cssText = `
    margin-top: 28px;
    font-size: 19px;
    font-weight: 800;
    line-height: 1.3;
  `

  const exitSubtitle = document.createElement('div')
  exitSubtitle.innerHTML = 'Procede ao pagamento<br>para receberes o QR<br>Code de saída.'
  exitSubtitle.style.cssText = `
    margin-top: 26px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `

  const pillBase = `
    width: 100%;
    max-width: 420px;
    padding: 11px 18px;
    border-radius: 999px;
    font-family: inherit;
    font-size: 14px;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `

  // "Pagar agora": regressa ao carrinho indicado no URL (#data -> urlBack).
  // Só aparece se o URL trouxer um link http(s) válido.
  state.backBtnEl = document.createElement('button')
  state.backBtnEl.type = 'button'
  state.backBtnEl.textContent = 'Pagar agora'
  state.backBtnEl.style.cssText = `
    ${pillBase}
    display: none;
    margin-top: 56px;
    border: 0;
    background: #f9d71c;
    color: #1a1a1a;
    font-weight: 400;
  `
  state.backBtnEl.addEventListener('click', goBackToCart)

  // Botão secundário: recomeça no leitor de QR code
  const exitRestartBtn = document.createElement('button')
  exitRestartBtn.type = 'button'
  exitRestartBtn.textContent = 'Recomeçar experiência'
  exitRestartBtn.style.cssText = `
    ${pillBase}
    margin-top: 12px;
    border: 1px solid rgba(255, 255, 255, 0.55);
    background: transparent;
    color: #ffffff;
    font-weight: 400;
  `
  exitRestartBtn.addEventListener('click', () => {
    resetExperience()
  })

  // Sem link de pagamento, o botão de recomeçar ocupa o lugar principal
  const syncExitSpacing = () => {
    exitRestartBtn.style.marginTop =
      state.backBtnEl && state.backBtnEl.style.display !== 'none' ? '12px' : '56px'
  }
  updateBackButton()
  syncExitSpacing()
  exitSpacingSync = syncExitSpacing

  state.exitOverlayEl.append(exitIcon, exitTitle, exitSubtitle, state.backBtnEl, exitRestartBtn)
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
      selectStop(nextIdx, true)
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

  // Botão "Validar e sair" na parte de baixo do minimapa
  state.skipExitBtnEl = document.createElement('button')
  state.skipExitBtnEl.type = 'button'
  state.skipExitBtnEl.style.cssText = `
    display: none;
    position: absolute;
    left: 50%;
    bottom: max(6px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    z-index: 3;
    align-items: center;
    gap: 6px;
    padding: 5px 14px;
    border: 0;
    border-radius: 999px;
    background: rgba(28, 28, 30, 0.92);
    color: #ffffff;
    font-family: inherit;
    font-size: 13px;
    font-weight: 400;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    pointer-events: auto;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.skipExitBtnEl.innerHTML = `
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"
      stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8"/>
      <path d="M10 12h10"/>
      <path d="M17 8l4 4-4 4"/>
    </svg>
    <span>Validar e sair</span>
  `
  state.skipExitBtnEl.addEventListener('click', showSkipExitConfirm)
  minimapFrame.appendChild(state.skipExitBtnEl)
  root.appendChild(minimapFrame)

  // Confirmação: fundo preto sólido (como os ecrãs inicial e final)
  state.skipExitConfirmEl = document.createElement('div')
  state.skipExitConfirmEl.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    z-index: 9996;
    box-sizing: border-box;
    padding: 0 14px;
    background: #000000;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    color: #ffffff;
    pointer-events: auto;
  `
  const confirmIcon = document.createElement('div')
  confirmIcon.setAttribute('aria-hidden', 'true')
  confirmIcon.innerHTML = `
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none"
      stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 5h5l4.5 19h19L35 11H11"/>
      <path d="M13 17h21"/>
      <circle cx="15" cy="32" r="2.5"/>
      <circle cx="29" cy="32" r="2.5"/>
    </svg>
  `
  const confirmText1 = document.createElement('div')
  confirmText1.innerHTML = 'Ainda não passou por<br>todos os produtos<br>indicados.'
  confirmText1.style.cssText = `
    margin-top: 28px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const confirmText2 = document.createElement('div')
  confirmText2.innerHTML = 'Tem a certeza que<br>quer sair da loja?'
  confirmText2.style.cssText = `
    margin-top: 24px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const confirmPill = `
    width: 100%;
    max-width: 420px;
    padding: 11px 18px;
    border: 0;
    border-radius: 999px;
    font-family: inherit;
    font-size: 14px;
    font-weight: 400;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `
  const confirmYes = document.createElement('button')
  confirmYes.type = 'button'
  confirmYes.textContent = 'Sim'
  confirmYes.style.cssText = `${confirmPill} margin-top: 48px; background: #f9d71c; color: #1a1a1a;`
  confirmYes.addEventListener('click', confirmSkipToExit)
  const confirmNo = document.createElement('button')
  confirmNo.type = 'button'
  confirmNo.textContent = 'Não'
  confirmNo.style.cssText = `${confirmPill} margin-top: 12px; background: #f2f2f2; color: #1a1a1a;`
  confirmNo.addEventListener('click', hideSkipExitConfirm)
  state.skipExitConfirmEl.append(confirmIcon, confirmText1, confirmText2, confirmYes, confirmNo)
  root.appendChild(state.skipExitConfirmEl)

  document.body.appendChild(root)
}

const removeUI = () => {
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastTimer = 0
  document.getElementById(UI_ID)?.remove()
  state.toastEl = null
  state.qrBtnEl = null
  state.scannerOverlayEl = null
  state.scannerStep1El = null
  state.scannerStep2El = null
  state.scannerQuickBtnsEl = null
  state.lastQrButtonsSig = ''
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
  state.backBtnEl = null
  state.topBackBtnEl = null
  state.skipExitBtnEl = null
  state.skipExitConfirmEl = null
  state.skipExitBtnShown = false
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
    if (state.arrowObject) {
      state.arrowObject.visible = !state.exitReached && !state.scannerOpen && !state.awaitingStartCalib
    }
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
    if (state.arrowObject) {
      state.arrowObject.visible = !state.exitReached && !state.scannerOpen && !state.awaitingStartCalib
    }

    // O modelo do alvo está no referencial do mapa; a câmara AR está no do
    // tracking. Só durante a renderização AR, o modelo é colocado na posição
    // equivalente no referencial do tracking (o minimapa continua a vê-lo no
    // sítio do editor).
    // O deslocamento é aplicado como diferença em relação à posição atual no
    // mundo, e funciona quer o objeto use position (matrixAutoUpdate) quer o
    // motor lhe escreva a matriz diretamente (matrixAutoUpdate = false; nesse
    // caso alterar position não tinha efeito e o modelo ficava no sítio do
    // editor, ex.: depois de recomeçar a experiência noutro ponto da loja).
    let shiftedTarget: any = null
    let shiftDX = 0
    let shiftDZ = 0
    const applyTargetShift = (obj: any, dx: number, dz: number) => {
      if (obj.matrixAutoUpdate !== false) {
        obj.position.x += dx
        obj.position.z += dz
      } else {
        obj.matrix.elements[12] += dx
        obj.matrix.elements[14] += dz
      }
      obj.updateMatrixWorld?.(true)
    }
    const tPose = state.arTargetPose
    if (tPose) {
      const tObj = world.three?.entityToObject?.get(tPose.eid)
      if (tObj && tObj.matrixWorld && tObj.position?.clone) {
        tObj.updateMatrixWorld?.(true)
        const wp = tObj.position.clone().setFromMatrixPosition(tObj.matrixWorld)
        shiftDX = tPose.x - wp.x
        shiftDZ = tPose.z - wp.z
        if (Math.abs(shiftDX) > 1e-4 || Math.abs(shiftDZ) > 1e-4) {
          shiftedTarget = tObj
          applyTargetShift(tObj, shiftDX, shiftDZ)
        }
      }
    }
    try {
      originalRender(renderScene, camera)
    } finally {
      if (shiftedTarget) applyTargetShift(shiftedTarget, -shiftDX, -shiftDZ)
    }

    // Leitor de QR sem <video> acessível: captura o canvas logo após a
    // renderização da câmara (antes do minimapa ser desenhado por cima)
    if (state.scannerOpen && qrCapturePending && !renderer.getRenderTarget?.()) {
      qrCapturePending = false
      qrCanvasReady = captureSourceToQrCanvas(renderer.domElement)
    }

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

    // Até 4 pontos de QR code espalhados pela loja (posição + direção)
    pontoQR1: ecs.eid,
    nomeQR1: ecs.string,
    pontoQR2: ecs.eid,
    nomeQR2: ecs.string,
    pontoQR3: ecs.eid,
    nomeQR3: ecs.string,
    pontoQR4: ecs.eid,
    nomeQR4: ecs.string,
    qrAlinharDirecao: ecs.boolean,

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
    distanciaVerde: ecs.f32,
    distanciaChegada: ecs.f32,
    alvosVirados: ecs.boolean,
    offsetRotacaoAlvo: ecs.f32,
    modoPassos: ecs.boolean,
    modoHibrido: ecs.boolean,
    comprimentoPasso: ecs.f32,
    sensibilidadePasso: ecs.f32,
    alturaMinimap: ecs.f32,
    suavizacao: ecs.f32,
  },

  schemaDefaults: {
    nomeQR1: 'qr1',
    nomeQR2: 'qr2',
    nomeQR3: 'qr3',
    nomeQR4: 'qr4',
    qrAlinharDirecao: true,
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
    distanciaVerde: 4,
    distanciaChegada: 1.5,
    alvosVirados: true,
    offsetRotacaoAlvo: 0,
    modoPassos: false,
    modoHibrido: true,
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
    state.navYawFix = 0
    state.pendingCalib = null
    state.scannerOpen = false
    state.scannerAutoChecked = false
    state.awaitingStartCalib = false
    state.targetBaseQuat.clear()
    state.arTargetPose = null
    state.exitSkipped = false
    state.navGridVersion = 0
    state.lastPathGridVersion = -1
    state.optimizedKeyOrder = []
    state.lastRawStopsSignature = ''
    state.routeOptimizedGridVersion = -1
    state.forceReoptimizeAfterQR = false
    state.userManuallySelectedStop = false
    state.lastImageCalibAt = {}
    qrCapturePending = false
    qrCanvasReady = false
    if (typeof (window as any).BarcodeDetector !== 'function') {
      void loadJsQr()
    }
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
    state.warnedUnmatched.clear()
    window.removeEventListener('hashchange', onHashChange)
    window.addEventListener('hashchange', onHashChange)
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
    state.hybridRejected = 0
    state.stepArmed = true
    state.stepFiltered = 0
    state.gravEst = null
    installKeyboard()
    createUI()
  },

  remove: (world) => {
    window.removeEventListener('hashchange', onHashChange)
    removeImageTargetListener()
    stopQrScannerLoop()
    state.scannerOpen = false
    removeKeyboard()
    removeTrackingListener()
    stopStepListener()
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
      pontoQR1,
      nomeQR1,
      pontoQR2,
      nomeQR2,
      pontoQR3,
      nomeQR3,
      pontoQR4,
      nomeQR4,
      qrAlinharDirecao,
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
      distanciaVerde,
      distanciaChegada,
      alvosVirados,
      offsetRotacaoAlvo,
      modoPassos,
      modoHibrido,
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
    state.worldRef = world
    installImageTargetListener(world)

    // Estações de QR code ligadas no Inspector
    const stations: QrStation[] = []
    if (pontoQR1) stations.push({index: 0, code: nomeQR1 || 'qr1', label: nomeQR1 || 'QR 1', eid: pontoQR1})
    if (pontoQR2) stations.push({index: 1, code: nomeQR2 || 'qr2', label: nomeQR2 || 'QR 2', eid: pontoQR2})
    if (pontoQR3) stations.push({index: 2, code: nomeQR3 || 'qr3', label: nomeQR3 || 'QR 3', eid: pontoQR3})
    if (pontoQR4) stations.push({index: 3, code: nomeQR4 || 'qr4', label: nomeQR4 || 'QR 4', eid: pontoQR4})
    state.qrStations = stations
    syncQrQuickButtons()
    // Com estações configuradas, o leitor abre automaticamente no arranque
    if (!state.scannerAutoChecked) {
      state.scannerAutoChecked = true
      if (stations.length > 0) {
        state.awaitingStartCalib = true
        openScanner(true)
      }
    }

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

    // 2. Construir lista de paragens (produtos do URL ou fallback + Saída no
    // final), na ordem otimizada pelo percurso real mais curto
    const productStops: ActiveStop[] = []
    if (state.urlItems && state.urlItems.length > 0 && sceneTargets.length > 0) {
      state.urlItems.forEach((item, idx) => {
        // A marca do carrinho (ex.: "TOBLERONE") é comparada com nomeAlvo1..5
        const searchKey = normalizeKey(String(item.target || item.brand || ''))
        const matched = sceneTargets.find((t, tIdx) => {
          const normName = normalizeKey(t.name)
          return (
            searchKey === normName ||
            searchKey === t.id ||
            searchKey === String(tIdx + 1) ||
            (searchKey.length > 0 && (normName.includes(searchKey) || searchKey.includes(normName)))
          )
        })
        if (!matched) {
          // Produto sem secção correspondente na loja: não é inventado um destino
          if (!state.warnedUnmatched.has(searchKey)) {
            state.warnedUnmatched.add(searchKey)
            console.warn('[navegacao-ar] produto sem alvo correspondente:', item.brand, item.name)
          }
          return
        }

        productStops.push({
          key: `${matched.id}_${item.id || idx}`,
          eid: matched.eid,
          brand: item.brand || matched.name,
          product: item.product || item.name || matched.name,
          image: item.imageUrl || item.image || item.img || '',
          isExit: false,
        })
      })
    }
    // Sem produtos (sem URL ou nenhum corresponde): mostra todos os alvos
    if (productStops.length === 0) {
      sceneTargets.forEach((t) => {
        productStops.push({
          key: t.id,
          eid: t.eid,
          brand: t.name,
          product: `Secção ${t.name}`,
          image: '',
          isExit: false,
        })
      })
    }

    const exitStop: ActiveStop | null = alvoSaida
      ? {
          key: 'saida_final',
          eid: alvoSaida,
          brand: nomeAlvoSaida || 'Saída',
          product: 'Dirija-se à saída da loja',
          image: '',
          isExit: true,
        }
      : null

    // Otimiza a ordem: quando a lista muda, após uma leitura de QR, ou quando
    // a grelha fica pronta (desde que ainda não haja check-ins nem escolhas
    // manuais, para não baralhar o percurso a meio)
    const rawStopsSig = `${productStops.map((st) => st.key).join('|')}#${exitStop ? exitStop.eid : ''}`
    const shouldOptimize =
      state.forceReoptimizeAfterQR ||
      rawStopsSig !== state.lastRawStopsSignature ||
      (state.routeOptimizedGridVersion < state.navGridVersion &&
        !state.userManuallySelectedStop &&
        state.checkedInKeys.size === 0)

    if (shouldOptimize) {
      state.forceReoptimizeAfterQR = false
      state.lastRawStopsSignature = rawStopsSig
      state.routeOptimizedGridVersion = state.navGridVersion
      const from: WorldPoint = state.smoothReady
        ? {x: state.displayPos.x, z: state.displayPos.z}
        : (state.startPos ? {x: state.startPos.x, z: state.startPos.z} : {x: 0, z: 0})
      const t0 = performance.now()
      state.optimizedKeyOrder = optimizeProductStopsOrder(
        world,
        state.navGrid,
        from,
        productStops,
        exitStop
      )
      console.log('[navegacao-ar] ordem otimizada:', state.optimizedKeyOrder.join(' > '),
        `(${(performance.now() - t0).toFixed(0)} ms)`)
      state.selectedStopIndex = 0
      state.smoothDist = -1
      state.lastPathStopKey = ''
      state.lastStopsSignature = ''
      state.lastRenderedCardKey = ''
    }

    const orderRank = new Map<string, number>()
    state.optimizedKeyOrder.forEach((k, idx) => orderRank.set(k, idx))
    const orderedProducts = [...productStops].sort((a, b) => {
      const ra = orderRank.has(a.key) ? orderRank.get(a.key)! : 999
      const rb = orderRank.has(b.key) ? orderRank.get(b.key)! : 999
      return ra - rb
    })
    const stops: ActiveStop[] = exitStop ? [...orderedProducts, exitStop] : orderedProducts

    state.stops = stops
    syncDropdownOptions()

    const activeStop = stops[state.selectedStopIndex] || stops[0]
    updateSkipExitButton()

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
    let rawPitch = 0 // < 0 = telemóvel apontado para baixo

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
      rawPitch = Math.atan2(state.rawCamDir.y, dirLen)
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
    // 4-Q. Calibração por QR code: a posição atual passa a ser a da estação
    // (e a direção, se qrAlinharDirecao), ajustando a transformação
    // tracking -> mapa.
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

    state.stepThreshold = Math.max(0.15, sensibilidadePasso || 0.6)

    // 4a. Modo de posição:
    //  - slam:    posição do tracking AR
    //  - passos:  só passos contados (rumo da câmara)
    //  - hibrido: passos confirmados pelo SLAM. Um passo só conta se o SLAM
    //    mostrar deslocação real (abanar o telemóvel no sítio é ignorado); o
    //    SLAM só conta enquanto se anda (a deriva parado é ignorada); a
    //    distância/direção de cada passo vêm do SLAM, limitadas a um intervalo
    //    plausível; saltos de relocalização são ignorados; com tracking
    //    limitado usa só os passos.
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
      state.lastPathGridVersion !== state.navGridVersion ||
      state.currentWaypoints.length < 2 ||
      (offRoute > OFF_ROUTE_REPATH && now - state.lastPathCalcTime > OFF_ROUTE_COOLDOWN_MS)
    ) {
      state.lastPathStopKey = stopKey
      state.lastPathGridVersion = state.navGridVersion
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

    // 5a. Posição do modelo do alvo na vista AR: o vetor utilizador -> alvo no
    // mapa é convertido para o referencial do tracking e somado à câmara real.
    // Em modo SLAM usa-se a posição não suavizada (mapeamento rígido, sem
    // atraso); no modo passos a suavizada (evita saltos a cada passo).
    let arTX = targetPos.x
    let arTZ = targetPos.z
    if (activeStop?.eid) {
      const navX = stepMode ? camX : fltX
      const navZ = stepMode ? camZ : fltZ
      const d = rotateY(targetPos.x - navX, targetPos.z - navZ, -state.navYawFix)
      arTX = camRealX + d.x
      arTZ = camRealZ + d.z
      state.arTargetPose = {eid: activeStop.eid, x: arTX, z: arTZ}
    } else {
      state.arTargetPose = null
    }

    // 5b. Modelo do alvo virado para o utilizador (só em torno do eixo Y, fica
    // na vertical). A rotação do editor é mantida como base: o modelo roda
    // sobre si mesmo para que a sua frente (+Z, ajustável com
    // offsetRotacaoAlvo) aponte para a câmara real.
    if (alvosVirados !== false && activeStop?.eid) {
      const eid = activeStop.eid
      if (!state.targetBaseQuat.has(eid)) {
        const q0 = ecs.Quaternion.get(world, eid)
        state.targetBaseQuat.set(eid, {x: q0.x, y: q0.y, z: q0.z, w: q0.w})
      }
      const base = state.targetBaseQuat.get(eid)!
      const toCamX = camRealX - arTX
      const toCamZ = camRealZ - arTZ
      if (Math.hypot(toCamX, toCamZ) > 0.05) {
        const yaw = Math.atan2(toCamX, toCamZ) + ((offsetRotacaoAlvo || 0) * Math.PI) / 180
        const hy = Math.sin(yaw / 2)
        const hw = Math.cos(yaw / 2)
        // q = rotY(yaw) * base
        ecs.Quaternion.set(world, eid, {
          x: hw * base.x + hy * base.z,
          y: hw * base.y + hy * base.w,
          z: hw * base.z - hy * base.x,
          w: hw * base.w - hy * base.y,
        })
      }
    } else if (alvosVirados === false && state.targetBaseQuat.size > 0) {
      // Desligado no editor: repõe as rotações originais
      state.targetBaseQuat.forEach((q, eid) => ecs.Quaternion.set(world, eid, q))
      state.targetBaseQuat.clear()
    }

    // 6. Posicionar e rodar a seta 3D na direção do próximo ponto livre
    if (setaAR) {
      const distFront = distanciaSeta || 1.6
      const yOffset = alturaSeta ?? -0.35

      // Ancorada à posição REAL da câmara (sem atraso), para nunca ficar para
      // trás ao andar depressa. A suavização mantém-se apenas na direção do
      // olhar (smoothDir) e na altura, o que evita tremer ao rodar o telemóvel.
      // A seta acompanha a inclinação do telemóvel: com o telemóvel apontado
      // para baixo, desce e aproxima-se, ficando sempre no campo de visão
      // (antes ficava à altura dos olhos e saía por cima do ecrã).
      const pitchClamped = Math.max(-PITCH_LIMIT_DOWN, Math.min(PITCH_LIMIT_UP, rawPitch))
      state.smoothPitch += (pitchClamped - state.smoothPitch) * rotAlpha
      const horizDist = distFront * Math.cos(state.smoothPitch)
      const vertDist = distFront * Math.sin(state.smoothPitch)

      // fx/fz estão no referencial do mapa; a seta é desenhada no do tracking
      const arDir = rotateY(fx, fz, -state.navYawFix)
      state.smoothArrowPos.x = camRealX + arDir.x * horizDist
      state.smoothArrowPos.y += (camY + vertDist + yOffset - state.smoothArrowPos.y) * posAlpha
      state.smoothArrowPos.z = camRealZ + arDir.z * horizDist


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
      const arYaw = normalizeAngle(state.smoothYaw - state.navYawFix)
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
    if (arrivedNow && !state.awaitingStartCalib) {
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