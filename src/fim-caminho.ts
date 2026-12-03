import * as ecs from '@8thwall/ecs'

// -----------------------------------------------------------------------------
// Configuração
// -----------------------------------------------------------------------------

const UI_ID = 'ar-nav-ui'
const MINIMAP_HEIGHT_RATIO = 0.28
const TEST_SPEED = 0.08
const GRID_CELL_SIZE = 0.45
const ARROW_SPACING = 0.85
const REPATH_INTERVAL_MS = 300

type ProductKey = 'kinder' | 'gucci' | 'toblerone'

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

interface ProductDestination {
  key: ProductKey
  name: string
  x: number
  z: number
  anchorX: number
  anchorZ: number
  ready: boolean
}

const PRODUCT_CATALOG: {key: ProductKey; name: string}[] = [
  {key: 'kinder', name: 'Kinder'},
  {key: 'gucci', name: 'Gucci'},
  {key: 'toblerone', name: 'Toblerone'},
]

// -----------------------------------------------------------------------------
// Estado do Módulo
// -----------------------------------------------------------------------------

const keys: Record<string, boolean> = {}

const createInitialProducts = (): ProductDestination[] =>
  PRODUCT_CATALOG.map((p, i) => ({
    key: p.key,
    name: p.name,
    x: (i - 1) * 3.5,
    z: -4.5 - i * 1.5,
    anchorX: (i - 1) * 3.5,
    anchorZ: -4.5 - i * 1.5,
    ready: false,
  }))

const state = {
  miniCamera: null as any,
  miniPosition: null as any,
  miniDirection: null as any,

  renderer: null as any,
  originalRender: null as any,
  renderWrapper: null as any,

  mapEntity: 0 as any,
  mapObject: null as any,
  minimapHeight: 12,
  renderingMinimap: false,

  listenersInstalled: false,
  keyboardMoved: false,
  initialPosition: null as {x: number; y: number; z: number} | null,

  // Navegação
  navBuilt: false,
  navGrid: null as NavGrid | null,
  products: createInitialProducts(),
  selectedKeys: new Set<ProductKey>(),
  routeQueue: [] as ProductDestination[],
  currentStopIndex: 0,
  routeActive: false,
  activeWaypoints: [] as WorldPoint[],
  lastPathTime: 0,
  lastCameraPos: {x: 0, z: 0},

  // Setas 3D e marcador
  arrowMeshes: [] as any[],
  arrowBaseY: [] as number[],
  arrowGeometry: null as any,
  arrowMaterial: null as any,
  beaconMesh: null as any,
  beaconGeometry: null as any,
  beaconMaterial: null as any,
  meshCtor: null as any,

  // Interface (HUD)
  boxOpen: true,
  hudStatusEl: null as HTMLDivElement | null,
  hudSubStatusEl: null as HTMLDivElement | null,
  hudDistanceEl: null as HTMLSpanElement | null,
  hudToggleBtnEl: null as HTMLButtonElement | null,
  selectorBoxEl: null as HTMLDivElement | null,
  productRowsEl: null as HTMLDivElement | null,
  startBtnEl: null as HTMLButtonElement | null,
  toastEl: null as HTMLDivElement | null,
  toastTimeout: 0 as any,
  finishOverlayEl: null as HTMLDivElement | null,
  finishSummaryEl: null as HTMLDivElement | null,
}

// -----------------------------------------------------------------------------
// Controlos de Teclado (para testes no Simulador do PC)
// -----------------------------------------------------------------------------

const clearKeys = () => {
  Object.keys(keys).forEach((k) => {
    keys[k] = false
  })
}

const onKeyDown = (e: KeyboardEvent) => {
  keys[e.key.toLowerCase()] = true
}

const onKeyUp = (e: KeyboardEvent) => {
  keys[e.key.toLowerCase()] = false
}

const onWindowBlur = () => {
  clearKeys()
}

const installKeyboardListeners = () => {
  if (state.listenersInstalled) return
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onWindowBlur)
  state.listenersInstalled = true
}

const removeKeyboardListeners = () => {
  if (!state.listenersInstalled) return
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onWindowBlur)
  state.listenersInstalled = false
  clearKeys()
}

// -----------------------------------------------------------------------------
// Grelha Navegável Automática (a partir do DutyFreeMiniMap.glb)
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

const buildNavigationGridAndProducts = (
  world: any,
  mapObj: any,
  linkedEntities: Record<ProductKey, any>
): boolean => {
  if (!mapObj) return false

  mapObj.updateMatrixWorld(true)

  const meshes: any[] = []
  mapObj.traverse((node: any) => {
    if (node.isMesh && node.geometry?.attributes?.position) {
      meshes.push(node)
    }
  })

  if (meshes.length === 0) return false

  // 1. Limites globais e deteção da altura real do chão (maior área horizontal baixa)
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

      // Triângulo horizontal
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
    // O chão está sempre na metade inferior do modelo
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

  const cols = Math.max(6, Math.ceil((maxX - minX) / GRID_CELL_SIZE))
  const rows = Math.max(6, Math.ceil((maxZ - minZ) / GRID_CELL_SIZE))
  const rawBlocked = new Uint8Array(cols * rows)

  const markLineBlocked = (x1: number, z1: number, x2: number, z2: number) => {
    const dist = Math.hypot(x2 - x1, z2 - z1)
    const steps = Math.max(1, Math.ceil(dist / (GRID_CELL_SIZE * 0.4)))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const gx = Math.floor((x1 + (x2 - x1) * t - minX) / GRID_CELL_SIZE)
      const gz = Math.floor((z1 + (z2 - z1) * t - minZ) / GRID_CELL_SIZE)
      if (gx >= 0 && gx < cols && gz >= 0 && gz < rows) {
        rawBlocked[gz * cols + gx] = 1
      }
    }
  }

  // 2. Marca paredes e caixas brancas (à altura de caminhada) como obstáculos
  for (const mesh of meshes) {
    const nameLower = (mesh.name || '').toLowerCase()
    if (
      nameLower.includes('kinder') ||
      nameLower.includes('gucci') ||
      nameLower.includes('toblerone')
    ) {
      continue
    }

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

      if (triMaxY > floorY + 0.2 && triMinY < floorY + 2.2) {
        markLineBlocked(va.x, va.z, vb.x, vb.z)
        markLineBlocked(vb.x, vb.z, vc.x, vc.z)
        markLineBlocked(vc.x, vc.z, va.x, va.z)
      }
    }
  }

  // Margem de 1 célula à volta dos obstáculos para manter as setas no meio dos corredores
  const blocked = new Uint8Array(cols * rows)
  let freeCells = 0
  for (let gz = 0; gz < rows; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      let nearObstacle = false
      for (let dz = -1; dz <= 1 && !nearObstacle; dz++) {
        for (let dx = -1; dx <= 1 && !nearObstacle; dx++) {
          const nx = gx + dx
          const nz = gz + dz
          if (nx >= 0 && nx < cols && nz >= 0 && nz < rows && rawBlocked[nz * cols + nx] === 1) {
            nearObstacle = true
          }
        }
      }
      if (nearObstacle) {
        blocked[gz * cols + gx] = 1
      } else {
        freeCells++
      }
    }
  }

  // Se a margem de 1 célula fechou corredores estreitos, usa os obstáculos exatos sem margem
  const finalBlocked = freeCells < cols * rows * 0.12 ? rawBlocked : blocked

  const grid: NavGrid = {
    minX,
    maxX,
    minZ,
    maxZ,
    floorY,
    cols,
    rows,
    cellSize: GRID_CELL_SIZE,
    blocked: finalBlocked,
  }

  // 3. Determinar posições de Kinder, Gucci e Toblerone
  // Prioridade: (A) Campo no Inspector -> (B) Objeto na cena/GLB com esse nome -> (C) 3 zonas espaçadas no mapa
  const scene = world.three?.scene
  const foundByName = new Map<ProductKey, WorldPoint>()

  if (scene) {
    const tmpPos = mapObj.position.clone()
    scene.traverse((node: any) => {
      const n = (node.name || '').toLowerCase()
      for (const p of PRODUCT_CATALOG) {
        if (!foundByName.has(p.key) && n.includes(p.key)) {
          node.getWorldPosition(tmpPos)
          foundByName.set(p.key, {x: tmpPos.x, z: tmpPos.z})
        }
      }
    })
  }

  // Calcula 3 pontos bem distribuídos dentro da loja como fallback automático
  const spanX = maxX - minX - pad * 2
  const spanZ = maxZ - minZ - pad * 2
  const baseMinX = minX + pad
  const baseMinZ = minZ + pad
  const fallbackTargets: Record<ProductKey, WorldPoint> = {
    kinder: {x: baseMinX + spanX * 0.25, z: baseMinZ + spanZ * 0.30},
    gucci: {x: baseMinX + spanX * 0.72, z: baseMinZ + spanZ * 0.45},
    toblerone: {x: baseMinX + spanX * 0.45, z: baseMinZ + spanZ * 0.78},
  }

  const tmpEcs = ecs.math.vec3.zero()

  state.products = PRODUCT_CATALOG.map((item) => {
    let target: WorldPoint | null = null

    const linkedEid = linkedEntities[item.key]
    if (linkedEid) {
      world.transform.getWorldPosition(linkedEid, tmpEcs)
      target = {x: tmpEcs.x, z: tmpEcs.z}
    } else if (foundByName.has(item.key)) {
      target = foundByName.get(item.key)!
    } else {
      target = fallbackTargets[item.key]
    }

    const walkable = findNearestWalkable(grid, target.x, target.z)
    const anchor = gridToWorld(grid, walkable.gx, walkable.gz)

    return {
      key: item.key,
      name: item.name,
      x: target.x,
      z: target.z,
      anchorX: anchor.x,
      anchorZ: anchor.z,
      ready: true,
    }
  })

  state.navGrid = grid
  state.navBuilt = true
  renderProductRows()
  return true
}

// -----------------------------------------------------------------------------
// Pathfinding A* + Otimização da Ordem entre Kinder, Gucci e Toblerone
// -----------------------------------------------------------------------------

const hasLineOfSight = (grid: NavGrid, a: GridCell, b: GridCell): boolean => {
  const dist = Math.hypot(b.gx - a.gx, b.gz - a.gz)
  const steps = Math.max(1, Math.ceil(dist * 3))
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

const findPathAStar = (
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
      pts[pts.length - 1] = {x: goalWorld.x, z: goalWorld.z}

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

const optimizeProductOrder = (
  grid: NavGrid | null,
  startPos: WorldPoint,
  chosen: ProductDestination[]
): ProductDestination[] => {
  if (chosen.length <= 1) return [...chosen]

  const n = chosen.length
  const nodes: WorldPoint[] = [startPos, ...chosen.map((c) => ({x: c.anchorX, z: c.anchorZ}))]
  const distMat: number[][] = Array.from({length: n + 1}, () => Array(n + 1).fill(0))

  for (let i = 0; i <= n; i++) {
    for (let j = i + 1; j <= n; j++) {
      const d = findPathAStar(grid, nodes[i], nodes[j]).distance
      distMat[i][j] = d
      distMat[j][i] = d
    }
  }

  // Testa todas as permutações possíveis (para 2 ou 3 produtos é instantâneo e 100% ótimo)
  let bestOrder: number[] = []
  let bestCost = Infinity
  const used = new Uint8Array(n + 1)
  const seq: number[] = []

  const search = (last: number, cost: number) => {
    if (cost >= bestCost) return
    if (seq.length === n) {
      bestCost = cost
      bestOrder = [...seq]
      return
    }
    for (let next = 1; next <= n; next++) {
      if (used[next]) continue
      used[next] = 1
      seq.push(next)
      search(next, cost + distMat[last][next])
      seq.pop()
      used[next] = 0
    }
  }

  search(0, 0)
  return bestOrder.map((idx) => chosen[idx - 1])
}

// -----------------------------------------------------------------------------
// Setas 3D Dinâmicas (compatível com qualquer versão interna do Three.js)
// -----------------------------------------------------------------------------

const ensureArrowAssets = (world: any): boolean => {
  if (state.arrowGeometry && state.arrowMaterial && state.meshCtor) return true

  const scene = world.three?.scene
  if (!scene) return false

  let sampleMesh: any = null
  scene.traverse((obj: any) => {
    if (!sampleMesh && obj.isMesh && obj.geometry && obj.material) {
      sampleMesh = obj
    }
  })

  if (!sampleMesh) return false

  const MeshCtor = sampleMesh.constructor
  const GeomCtor = sampleMesh.geometry.constructor
  const baseMat = Array.isArray(sampleMesh.material)
    ? sampleMesh.material[0]
    : sampleMesh.material

  if (!MeshCtor || !GeomCtor || !baseMat?.clone) return false

  const makeVec = (x: number, y: number, z: number) =>
    sampleMesh.position.clone().set(x, y, z)

  // Seta 3D em formato chevron a apontar para +Z (usado pelo lookAt)
  const yB = 0.0
  const yT = 0.09
  const tip = [0, 0.40]
  const left = [-0.28, -0.22]
  const notch = [0, -0.07]
  const right = [0.28, -0.22]

  const arrowPoints = [
    // Topo
    makeVec(tip[0], yT, tip[1]), makeVec(left[0], yT, left[1]), makeVec(notch[0], yT, notch[1]),
    makeVec(tip[0], yT, tip[1]), makeVec(notch[0], yT, notch[1]), makeVec(right[0], yT, right[1]),
    // Base
    makeVec(tip[0], yB, tip[1]), makeVec(notch[0], yB, notch[1]), makeVec(left[0], yB, left[1]),
    makeVec(tip[0], yB, tip[1]), makeVec(right[0], yB, right[1]), makeVec(notch[0], yB, notch[1]),
    // Laterais
    makeVec(tip[0], yB, tip[1]), makeVec(left[0], yB, left[1]), makeVec(left[0], yT, left[1]),
    makeVec(tip[0], yB, tip[1]), makeVec(left[0], yT, left[1]), makeVec(tip[0], yT, tip[1]),

    makeVec(right[0], yB, right[1]), makeVec(tip[0], yB, tip[1]), makeVec(tip[0], yT, tip[1]),
    makeVec(right[0], yB, right[1]), makeVec(tip[0], yT, tip[1]), makeVec(right[0], yT, right[1]),

    makeVec(left[0], yB, left[1]), makeVec(notch[0], yB, notch[1]), makeVec(notch[0], yT, notch[1]),
    makeVec(left[0], yB, left[1]), makeVec(notch[0], yT, notch[1]), makeVec(left[0], yT, left[1]),

    makeVec(notch[0], yB, notch[1]), makeVec(right[0], yB, right[1]), makeVec(right[0], yT, right[1]),
    makeVec(notch[0], yB, notch[1]), makeVec(right[0], yT, right[1]), makeVec(notch[0], yT, notch[1]),
  ]

  const arrowGeo = new GeomCtor()
  if (typeof arrowGeo.setFromPoints !== 'function') return false
  arrowGeo.setFromPoints(arrowPoints)
  arrowGeo.computeVertexNormals?.()
  arrowGeo.computeBoundingSphere?.()

  const arrowMat = baseMat.clone()
  arrowMat.map = null
  arrowMat.normalMap = null
  arrowMat.roughnessMap = null
  arrowMat.metalnessMap = null
  arrowMat.aoMap = null
  arrowMat.emissiveMap = null
  arrowMat.alphaMap = null
  arrowMat.vertexColors = false
  arrowMat.transparent = false
  arrowMat.opacity = 1
  arrowMat.side = 2 // DoubleSide (visível de qualquer ângulo)
  arrowMat.color?.setHex?.(0xf5e642)
  arrowMat.emissive?.setHex?.(0xc4aa00)
  if ('emissiveIntensity' in arrowMat) arrowMat.emissiveIntensity = 0.85
  arrowMat.needsUpdate = true

  // Marcador verde invertido sobre o destino atual
  const bBot = 0.20
  const bTop = 0.90
  const r = 0.26
  const beaconPoints = [
    makeVec(0, bBot, 0), makeVec(-r, bTop, -r), makeVec(r, bTop, -r),
    makeVec(0, bBot, 0), makeVec(r, bTop, -r), makeVec(r, bTop, r),
    makeVec(0, bBot, 0), makeVec(r, bTop, r), makeVec(-r, bTop, r),
    makeVec(0, bBot, 0), makeVec(-r, bTop, r), makeVec(-r, bTop, -r),
    makeVec(-r, bTop, -r), makeVec(-r, bTop, r), makeVec(r, bTop, r),
    makeVec(-r, bTop, -r), makeVec(r, bTop, r), makeVec(r, bTop, -r),
  ]

  const beaconGeo = new GeomCtor()
  beaconGeo.setFromPoints(beaconPoints)
  beaconGeo.computeVertexNormals?.()
  beaconGeo.computeBoundingSphere?.()

  const beaconMat = arrowMat.clone()
  beaconMat.color?.setHex?.(0x00ff88)
  beaconMat.emissive?.setHex?.(0x00aa55)
  beaconMat.needsUpdate = true

  const beaconMesh = new MeshCtor(beaconGeo, beaconMat)
  beaconMesh.name = 'NavDestinationBeacon'
  beaconMesh.visible = false
  beaconMesh.frustumCulled = false
  scene.add(beaconMesh)

  state.meshCtor = MeshCtor
  state.arrowGeometry = arrowGeo
  state.arrowMaterial = arrowMat
  state.beaconGeometry = beaconGeo
  state.beaconMaterial = beaconMat
  state.beaconMesh = beaconMesh

  return true
}

const hideAllArrows = () => {
  for (const mesh of state.arrowMeshes) {
    mesh.visible = false
  }
  if (state.beaconMesh) {
    state.beaconMesh.visible = false
  }
}

const disposeArrowAssets = (world: any) => {
  const scene = world?.three?.scene
  for (const mesh of state.arrowMeshes) {
    scene?.remove?.(mesh)
  }
  if (state.beaconMesh) {
    scene?.remove?.(state.beaconMesh)
  }

  state.arrowGeometry?.dispose?.()
  state.arrowMaterial?.dispose?.()
  state.beaconGeometry?.dispose?.()
  state.beaconMaterial?.dispose?.()

  state.arrowMeshes = []
  state.arrowBaseY = []
  state.arrowGeometry = null
  state.arrowMaterial = null
  state.beaconMesh = null
  state.beaconGeometry = null
  state.beaconMaterial = null
  state.meshCtor = null
}

const placeArrowsAlongWaypoints = (
  world: any,
  waypoints: WorldPoint[],
  activeStop: ProductDestination | null
) => {
  if (!ensureArrowAssets(world)) return

  const scene = world.three?.scene
  if (!scene || !activeStop || waypoints.length < 2) {
    hideAllArrows()
    return
  }

  const floorY = state.navGrid ? state.navGrid.floorY : 0
  const arrowY = floorY + 0.18

  const placements: {x: number; z: number; tx: number; tz: number}[] = []
  let carry = 0.5

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i]
    const b = waypoints[i + 1]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    if (len < 0.05) continue

    let d = carry
    while (d <= len - 0.25) {
      const t = d / len
      placements.push({
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        tx: b.x,
        tz: b.z,
      })
      d += ARROW_SPACING
    }

    carry = Math.max(0.2, d - len)
  }

  // Garante pelo menos 1 seta visível mesmo a curta distância
  if (placements.length === 0) {
    const a = waypoints[0]
    const b = waypoints[waypoints.length - 1]
    placements.push({
      x: (a.x + b.x) * 0.5,
      z: (a.z + b.z) * 0.5,
      tx: b.x,
      tz: b.z,
    })
  }

  while (state.arrowMeshes.length < placements.length) {
    const mesh = new state.meshCtor(state.arrowGeometry, state.arrowMaterial)
    mesh.name = `NavArrow_${state.arrowMeshes.length}`
    mesh.frustumCulled = false
    scene.add(mesh)
    state.arrowMeshes.push(mesh)
    state.arrowBaseY.push(arrowY)
  }

  for (let i = 0; i < state.arrowMeshes.length; i++) {
    const mesh = state.arrowMeshes[i]
    if (i < placements.length) {
      const p = placements[i]
      mesh.visible = true
      mesh.position.set(p.x, arrowY, p.z)
      mesh.lookAt(p.tx, arrowY, p.tz)
      state.arrowBaseY[i] = arrowY
    } else {
      mesh.visible = false
    }
  }

  if (state.beaconMesh) {
    state.beaconMesh.visible = true
    state.beaconMesh.position.set(activeStop.anchorX, floorY + 0.12, activeStop.anchorZ)
  }
}

// -----------------------------------------------------------------------------
// Interface (Caixinha Kinder / Gucci / Toblerone + Barra de Topo)
// -----------------------------------------------------------------------------

const showToast = (msg: string) => {
  if (!state.toastEl) return
  state.toastEl.textContent = msg
  state.toastEl.style.opacity = '1'
  state.toastEl.style.transform = 'translate(-50%, 0)'

  if (state.toastTimeout) clearTimeout(state.toastTimeout)
  state.toastTimeout = setTimeout(() => {
    if (state.toastEl) {
      state.toastEl.style.opacity = '0'
      state.toastEl.style.transform = 'translate(-50%, -10px)'
    }
  }, 3200)
}

const setSelectorBoxOpen = (open: boolean) => {
  state.boxOpen = open
  if (state.selectorBoxEl) {
    state.selectorBoxEl.style.display = open ? 'flex' : 'none'
  }
}

const renderProductRows = () => {
  if (!state.productRowsEl || !state.startBtnEl || !state.hudToggleBtnEl) return

  const count = state.selectedKeys.size
  state.hudToggleBtnEl.textContent = count > 0 ? `Produtos (${count})` : 'Produtos'

  state.productRowsEl.innerHTML = ''

  for (const product of state.products) {
    const selected = state.selectedKeys.has(product.key)
    const dist = Math.hypot(
      product.anchorX - state.lastCameraPos.x,
      product.anchorZ - state.lastCameraPos.z
    )

    const row = document.createElement('button')
    row.type = 'button'
    row.style.cssText = `
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 11px 14px;
      border-radius: 12px;
      border: 1.5px solid ${selected ? '#f5e642' : 'rgba(255, 255, 255, 0.14)'};
      background: ${selected ? 'rgba(245, 230, 66, 0.18)' : 'rgba(255, 255, 255, 0.06)'};
      color: #ffffff;
      cursor: pointer;
      touch-action: manipulation;
      text-align: left;
    `

    const left = document.createElement('div')
    left.style.cssText = 'display:flex; align-items:center; gap:10px;'

    const box = document.createElement('span')
    box.textContent = selected ? '✓' : ''
    box.style.cssText = `
      width: 22px;
      height: 22px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 900;
      font-size: 14px;
      background: ${selected ? '#f5e642' : 'rgba(255, 255, 255, 0.10)'};
      border: 1px solid ${selected ? '#f5e642' : 'rgba(255, 255, 255, 0.35)'};
      color: #111111;
    `

    const nameEl = document.createElement('span')
    nameEl.textContent = product.name
    nameEl.style.cssText = 'font-size: 15px; font-weight: 700;'

    left.append(box, nameEl)

    const distEl = document.createElement('span')
    distEl.textContent = `~${dist.toFixed(1).replace('.', ',')} m`
    distEl.style.cssText = 'font-size: 12px; font-weight: 700; color: #b6c0ce;'

    row.append(left, distEl)

    row.onclick = () => {
      if (state.selectedKeys.has(product.key)) {
        state.selectedKeys.delete(product.key)
      } else {
        state.selectedKeys.add(product.key)
      }
      renderProductRows()
    }

    state.productRowsEl.appendChild(row)
  }

  state.startBtnEl.disabled = count === 0
  state.startBtnEl.style.opacity = count === 0 ? '0.45' : '1'
  state.startBtnEl.textContent =
    count === 0
      ? 'Escolhe pelo menos 1 produto'
      : count === 1
        ? 'Guiar até 1 produto'
        : `Iniciar rota otimizada (${count})`
}

const startOptimizedRoute = () => {
  if (state.selectedKeys.size === 0) return

  const chosen = state.products.filter((p) => state.selectedKeys.has(p.key))
  const ordered = optimizeProductOrder(state.navGrid, state.lastCameraPos, chosen)

  state.routeQueue = ordered
  state.currentStopIndex = 0
  state.routeActive = true
  state.lastPathTime = 0

  if (state.finishOverlayEl) state.finishOverlayEl.style.display = 'none'
  setSelectorBoxOpen(false)

  const orderLabel = ordered.map((p) => p.name).join(' → ')
  showToast(`Rota otimizada: ${orderLabel}`)
}

const createInterface = () => {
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

  // Barra de topo
  const topBar = document.createElement('div')
  topBar.style.cssText = `
    position: absolute;
    top: max(14px, env(safe-area-inset-top));
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 28px);
    max-width: 440px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 16px;
    color: #ffffff;
    background: rgba(15, 18, 24, 0.92);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(8px);
    pointer-events: auto;
  `

  const statusWrap = document.createElement('div')
  statusWrap.style.cssText = 'min-width: 0; flex: 1;'

  state.hudStatusEl = document.createElement('div')
  state.hudStatusEl.textContent = 'Escolhe os produtos'
  state.hudStatusEl.style.cssText = `
    overflow: hidden;
    font-size: 15px;
    font-weight: 700;
    color: #f5e642;
    text-overflow: ellipsis;
    white-space: nowrap;
  `

  state.hudSubStatusEl = document.createElement('div')
  state.hudSubStatusEl.textContent = 'Kinder · Gucci · Toblerone'
  state.hudSubStatusEl.style.cssText = `
    overflow: hidden;
    font-size: 11px;
    color: #b0b8c4;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-top: 2px;
  `

  statusWrap.append(state.hudStatusEl, state.hudSubStatusEl)

  state.hudDistanceEl = document.createElement('span')
  state.hudDistanceEl.textContent = '-- m'
  state.hudDistanceEl.style.cssText = `
    flex-shrink: 0;
    padding: 5px 10px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
    font-size: 13px;
    font-weight: 800;
  `

  state.hudToggleBtnEl = document.createElement('button')
  state.hudToggleBtnEl.type = 'button'
  state.hudToggleBtnEl.textContent = 'Produtos'
  state.hudToggleBtnEl.style.cssText = `
    flex-shrink: 0;
    padding: 7px 12px;
    border: 0;
    border-radius: 10px;
    background: #f5e642;
    color: #111111;
    font-size: 13px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.hudToggleBtnEl.onclick = () => setSelectorBoxOpen(!state.boxOpen)

  topBar.append(statusWrap, state.hudDistanceEl, state.hudToggleBtnEl)
  root.appendChild(topBar)

  // Caixinha de Seleção dos Produtos (Kinder, Gucci, Toblerone)
  state.selectorBoxEl = document.createElement('div')
  state.selectorBoxEl.style.cssText = `
    position: absolute;
    top: calc(max(14px, env(safe-area-inset-top)) + 68px);
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 28px);
    max-width: 440px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 16px;
    background: rgba(15, 18, 24, 0.95);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(10px);
    pointer-events: auto;
  `

  const boxTitle = document.createElement('div')
  boxTitle.textContent = 'Seleciona os produtos que procuras:'
  boxTitle.style.cssText = 'font-size: 13px; font-weight: 700; color: #d0d7de;'

  state.productRowsEl = document.createElement('div')
  state.productRowsEl.style.cssText = 'display: flex; flex-direction: column; gap: 8px;'

  const actionsRow = document.createElement('div')
  actionsRow.style.cssText = 'display: flex; gap: 8px; margin-top: 2px;'

  const clearBtn = document.createElement('button')
  clearBtn.type = 'button'
  clearBtn.textContent = 'Limpar'
  clearBtn.style.cssText = `
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: transparent;
    color: #d0d7de;
    font-weight: 700;
    font-size: 13px;
    cursor: pointer;
    touch-action: manipulation;
  `
  clearBtn.onclick = () => {
    state.selectedKeys.clear()
    state.routeQueue = []
    state.routeActive = false
    hideAllArrows()
    if (state.hudStatusEl) state.hudStatusEl.textContent = 'Escolhe os produtos'
    if (state.hudSubStatusEl) state.hudSubStatusEl.textContent = 'Kinder · Gucci · Toblerone'
    if (state.hudDistanceEl) state.hudDistanceEl.textContent = '-- m'
    renderProductRows()
  }

  state.startBtnEl = document.createElement('button')
  state.startBtnEl.type = 'button'
  state.startBtnEl.style.cssText = `
    flex: 1;
    padding: 10px 16px;
    border: 0;
    border-radius: 10px;
    background: #00ff88;
    color: #111111;
    font-weight: 800;
    font-size: 14px;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.startBtnEl.onclick = () => startOptimizedRoute()

  actionsRow.append(clearBtn, state.startBtnEl)
  state.selectorBoxEl.append(boxTitle, state.productRowsEl, actionsRow)
  root.appendChild(state.selectorBoxEl)

  // Aviso rápido (Toast)
  state.toastEl = document.createElement('div')
  state.toastEl.style.cssText = `
    position: absolute;
    top: calc(max(14px, env(safe-area-inset-top)) + 68px);
    left: 50%;
    transform: translate(-50%, -10px);
    opacity: 0;
    transition: opacity 0.25s, transform 0.25s;
    background: rgba(10, 14, 20, 0.94);
    border: 1px solid #00ff88;
    color: #00ff88;
    padding: 8px 16px;
    border-radius: 999px;
    font-size: 13px;
    font-weight: 700;
    white-space: nowrap;
    max-width: 90%;
    overflow: hidden;
    text-overflow: ellipsis;
  `
  root.appendChild(state.toastEl)

  // Moldura do Minimapa 3D (28% inferiores) + seta do utilizador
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

  const playerArrow = document.createElement('div')
  playerArrow.setAttribute('aria-hidden', 'true')
  playerArrow.innerHTML = `
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      style="margin-top: 18px; filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.8));"
    >
      <polygon
        points="12,2 21,21 12,16 3,21"
        fill="#f5e642"
        stroke="#111111"
        stroke-width="2"
      />
    </svg>
  `
  minimapFrame.appendChild(playerArrow)
  root.appendChild(minimapFrame)

  // Aviso de Percurso Terminado
  state.finishOverlayEl = document.createElement('div')
  state.finishOverlayEl.style.cssText = `
    display: none;
    position: absolute;
    top: 38%;
    left: 50%;
    width: calc(100% - 48px);
    max-width: 340px;
    box-sizing: border-box;
    transform: translate(-50%, -50%);
    padding: 20px 26px;
    border: 2px solid #00ff88;
    border-radius: 16px;
    background: rgba(10, 14, 20, 0.94);
    color: #ffffff;
    text-align: center;
    pointer-events: auto;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    backdrop-filter: blur(8px);
  `

  const finishTitle = document.createElement('div')
  finishTitle.textContent = 'Percurso terminado!'
  finishTitle.style.cssText = 'margin-bottom: 6px; color: #00ff88; font-size: 22px; font-weight: 800;'

  state.finishSummaryEl = document.createElement('div')
  state.finishSummaryEl.textContent = 'Encontraste todos os produtos selecionados.'
  state.finishSummaryEl.style.cssText = 'margin-bottom: 14px; color: #d0d7de; font-size: 13px;'

  const againBtn = document.createElement('button')
  againBtn.type = 'button'
  againBtn.textContent = 'Escolher novos produtos'
  againBtn.style.cssText = `
    padding: 10px 18px;
    border: 0;
    border-radius: 10px;
    background: #00ff88;
    color: #111111;
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
  `
  againBtn.onclick = () => {
    if (state.finishOverlayEl) state.finishOverlayEl.style.display = 'none'
    state.selectedKeys.clear()
    state.routeQueue = []
    state.routeActive = false
    hideAllArrows()
    renderProductRows()
    setSelectorBoxOpen(true)
  }

  state.finishOverlayEl.append(finishTitle, state.finishSummaryEl, againBtn)
  root.appendChild(state.finishOverlayEl)

  document.body.appendChild(root)
  renderProductRows()
}

const removeInterface = () => {
  if (state.toastTimeout) clearTimeout(state.toastTimeout)
  document.getElementById(UI_ID)?.remove()
  state.hudStatusEl = null
  state.hudSubStatusEl = null
  state.hudDistanceEl = null
  state.hudToggleBtnEl = null
  state.selectorBoxEl = null
  state.productRowsEl = null
  state.startBtnEl = null
  state.toastEl = null
  state.finishOverlayEl = null
  state.finishSummaryEl = null
}

// -----------------------------------------------------------------------------
// Minimapa 3D (28% Inferiores) + Câmara AR só com Setas (72% Superiores)
// -----------------------------------------------------------------------------

const restoreMapVisibility = () => {
  if (state.mapObject) {
    state.mapObject.visible = true
  }
  state.mapObject = null
}

const restoreRenderer = () => {
  if (
    state.renderer &&
    state.originalRender &&
    state.renderWrapper &&
    state.renderer.render === state.renderWrapper
  ) {
    state.renderer.render = state.originalRender
  }
  state.renderer = null
  state.originalRender = null
  state.renderWrapper = null
  state.renderingMinimap = false
  restoreMapVisibility()
}

const createMinimapCamera = (sourceCamera: any) => {
  if (!sourceCamera?.clone) return null
  const camera = sourceCamera.clone(false)
  camera.parent = null
  camera.matrixAutoUpdate = true
  camera.matrixWorldAutoUpdate = true
  camera.position.set(0, 0, 0)
  camera.scale.set(1, 1, 1)
  camera.quaternion.identity()
  camera.up.set(0, 1, 0)
  camera.clearViewOffset?.()
  if ('zoom' in camera) camera.zoom = 1
  if ('fov' in camera) camera.fov = 50
  if ('near' in camera) camera.near = 0.1
  if ('far' in camera) camera.far = 1000
  return camera
}

const renderMinimap = (
  renderer: any,
  scene: any,
  sourceCamera: any,
  originalRender: any
) => {
  if (!sourceCamera) return

  const previousAutoClear = renderer.autoClear
  const previousScissorTest = renderer.getScissorTest?.() ?? false
  const previousBackground = scene.background
  const previousAlpha = renderer.getClearAlpha?.() ?? 0

  const previousColor: any = {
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
  renderer.getClearColor?.(previousColor)

  const renderTarget = renderer.getRenderTarget?.() ?? null
  const pixelRatio = renderTarget ? 1 : (renderer.getPixelRatio?.() || 1)
  const rawWidth = renderTarget?.width ?? renderer.domElement?.width ?? window.innerWidth
  const rawHeight = renderTarget?.height ?? renderer.domElement?.height ?? window.innerHeight

  const fullWidth = Math.max(0, Math.floor(rawWidth / pixelRatio))
  const fullHeight = Math.max(0, Math.floor(rawHeight / pixelRatio))
  const minimapHeight = Math.max(0, Math.floor(fullHeight * MINIMAP_HEIGHT_RATIO))

  if (fullWidth === 0 || minimapHeight === 0) return

  try {
    if (!state.miniCamera) {
      state.miniCamera = createMinimapCamera(sourceCamera)
      if (!state.miniCamera) return
      state.miniPosition = sourceCamera.position.clone()
      state.miniDirection = sourceCamera.position.clone()
    }

    sourceCamera.getWorldPosition(state.miniPosition)
    sourceCamera.getWorldDirection(state.miniDirection)

    const dirLen = Math.hypot(state.miniDirection.x, state.miniDirection.z)
    const forwardX = dirLen > 0.0001 ? state.miniDirection.x / dirLen : 0
    const forwardZ = dirLen > 0.0001 ? state.miniDirection.z / dirLen : -1

    const height = Math.max(2, state.minimapHeight)

    state.miniCamera.position.set(
      state.miniPosition.x - forwardX * height * 0.45,
      state.miniPosition.y + height,
      state.miniPosition.z - forwardZ * height * 0.45
    )

    state.miniCamera.lookAt(
      state.miniPosition.x + forwardX * 2.0,
      state.miniPosition.y,
      state.miniPosition.z + forwardZ * 2.0
    )

    state.miniCamera.updateMatrix()
    state.miniCamera.updateMatrixWorld(true)

    if ('aspect' in state.miniCamera) {
      state.miniCamera.aspect = fullWidth / minimapHeight
    }
    state.miniCamera.updateProjectionMatrix?.()

    if (state.mapObject) {
      state.mapObject.visible = true
    }

    scene.background = null
    renderer.autoClear = false
    renderer.setScissorTest(true)
    renderer.setScissor(0, 0, fullWidth, minimapHeight)
    renderer.setViewport(0, 0, fullWidth, minimapHeight)
    renderer.setClearColor(0x1f242d, 1)
    renderer.clear(true, true, false)

    originalRender(scene, state.miniCamera)
  } catch (error) {
    console.warn('[fim-caminho] Erro ao renderizar minimapa:', error)
  } finally {
    scene.background = previousBackground
    renderer.autoClear = previousAutoClear
    renderer.setClearColor?.(previousColor, previousAlpha)
    renderer.setScissorTest?.(previousScissorTest)
    renderer.setScissor(0, 0, fullWidth, fullHeight)
    renderer.setViewport(0, 0, fullWidth, fullHeight)

    if (state.mapObject) {
      state.mapObject.visible = false
    }
  }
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
    const activeCamera = world.three?.activeCamera

    if (
      state.renderingMinimap ||
      renderScene !== world.three?.scene ||
      (activeCamera && camera !== activeCamera)
    ) {
      originalRender(renderScene, camera)
      return
    }

    const currentMapObject = state.mapEntity
      ? world.three?.entityToObject?.get(state.mapEntity)
      : null

    if (currentMapObject) {
      state.mapObject = currentMapObject
    }

    // Passagem 1: Câmara AR real apenas com as setas 3D (esconde o mapa)
    if (state.mapObject) {
      state.mapObject.visible = false
    }

    originalRender(renderScene, camera)

    // Passagem 2: Minimapa 3D nos 28% inferiores (mapa + setas)
    state.renderingMinimap = true
    try {
      renderMinimap(renderer, renderScene, camera, originalRender)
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
// Movimento de Teste no PC (WASD / Setas)
// -----------------------------------------------------------------------------

const updateKeyboardMovement = (world: any, cameraEntity: any) => {
  const pos = ecs.Position.get(world, cameraEntity)

  if (!state.initialPosition) {
    state.initialPosition = {x: pos.x, y: pos.y, z: pos.z}
  }

  let mx = 0
  let mz = 0

  if (keys.w || keys.arrowup) mz -= 1
  if (keys.s || keys.arrowdown) mz += 1
  if (keys.a || keys.arrowleft) mx -= 1
  if (keys.d || keys.arrowright) mx += 1

  const len = Math.hypot(mx, mz)
  if (len === 0) return

  ecs.Position.set(world, cameraEntity, {
    x: pos.x + (mx / len) * TEST_SPEED,
    y: pos.y,
    z: pos.z + (mz / len) * TEST_SPEED,
  })
  state.keyboardMoved = true
}

// -----------------------------------------------------------------------------
// Reset de Estado
// -----------------------------------------------------------------------------

const resetRuntimeState = () => {
  state.miniCamera = null
  state.miniPosition = null
  state.miniDirection = null
  state.mapEntity = 0 as any
  state.mapObject = null
  state.minimapHeight = 12
  state.renderingMinimap = false
  state.keyboardMoved = false
  state.initialPosition = null

  state.navBuilt = false
  state.navGrid = null
  state.products = createInitialProducts()
  state.selectedKeys.clear()
  state.routeQueue = []
  state.currentStopIndex = 0
  state.routeActive = false
  state.activeWaypoints = []
  state.lastPathTime = 0
  state.boxOpen = true
}

// -----------------------------------------------------------------------------
// Componente ECS Principal
// -----------------------------------------------------------------------------

ecs.registerComponent({
  name: 'fim-caminho',

  schema: {
    camara: ecs.eid,
    mapa3D: ecs.eid,
    pontoKinder: ecs.eid,
    pontoGucci: ecs.eid,
    pontoToblerone: ecs.eid,
    distancia: ecs.f32,
    alturaMinimap: ecs.f32,
  },

  schemaDefaults: {
    distancia: 1.5,
    alturaMinimap: 12,
  },

  data: {
    terminado: ecs.boolean,
  },

  add: (_world, component) => {
    resetRuntimeState()
    installKeyboardListeners()
    createInterface()
    component.data.terminado = false
  },

  remove: (world) => {
    removeKeyboardListeners()
    restoreRenderer()
    disposeArrowAssets(world)
    removeInterface()
    resetRuntimeState()
  },

  tick: (world, component) => {
    const {
      camara,
      mapa3D,
      pontoKinder,
      pontoGucci,
      pontoToblerone,
      distancia,
      alturaMinimap,
    } = component.schema

    state.mapEntity = mapa3D
    state.minimapHeight = Math.max(2, alturaMinimap || 12)

    installRendererHook(world)

    const currentMapObj = mapa3D ? world.three?.entityToObject?.get?.(mapa3D) : null
    if (currentMapObj) {
      state.mapObject = currentMapObj
    }

    // Constrói a grelha do mapa e posiciona Kinder / Gucci / Toblerone assim que o .glb carregar
    if (!state.navBuilt && state.mapObject) {
      buildNavigationGridAndProducts(world, state.mapObject, {
        kinder: pontoKinder,
        gucci: pontoGucci,
        toblerone: pontoToblerone,
      })
    }

    if (!camara) return

    updateKeyboardMovement(world, camara)

    const ecsCamPos = ecs.math.vec3.zero()
    world.transform.getWorldPosition(camara, ecsCamPos)
    const camX = state.miniPosition ? state.miniPosition.x : ecsCamPos.x
    const camZ = state.miniPosition ? state.miniPosition.z : ecsCamPos.z
    state.lastCameraPos = {x: camX, z: camZ}

    // Animação suave nas setas e marcador de destino
    const now = performance.now()
    const timeSec = now * 0.004
    for (let i = 0; i < state.arrowMeshes.length; i++) {
      const m = state.arrowMeshes[i]
      if (m.visible) {
        m.position.y = state.arrowBaseY[i] + Math.sin(timeSec - i * 0.6) * 0.04
      }
    }
    if (state.beaconMesh && state.beaconMesh.visible) {
      state.beaconMesh.rotation.y += 0.045
    }

    if (!state.routeActive || state.routeQueue.length === 0) return

    const activeStop = state.routeQueue[state.currentStopIndex]
    if (!activeStop) return

    const moved = Math.hypot(
      camX - (state.activeWaypoints[0]?.x ?? camX),
      camZ - (state.activeWaypoints[0]?.z ?? camZ)
    )

    // Recalcula o caminho A* pelos corredores e atualiza as setas 3D
    if (now - state.lastPathTime > REPATH_INTERVAL_MS || moved > 0.5) {
      state.lastPathTime = now
      const path = findPathAStar(
        state.navGrid,
        {x: camX, z: camZ},
        {x: activeStop.anchorX, z: activeStop.anchorZ}
      )
      state.activeWaypoints = path.points
      placeArrowsAlongWaypoints(world, state.activeWaypoints, activeStop)

      const remainingNames = state.routeQueue
        .slice(state.currentStopIndex)
        .map((s) => s.name)
        .join(' → ')

      if (state.hudStatusEl) {
        state.hudStatusEl.textContent =
          `${state.currentStopIndex + 1}/${state.routeQueue.length} · Ir para ${activeStop.name}`
      }
      if (state.hudSubStatusEl) {
        state.hudSubStatusEl.textContent = `Rota: ${remainingNames}`
      }
      if (state.hudDistanceEl) {
        state.hudDistanceEl.textContent = `${path.distance.toFixed(1).replace('.', ',')} m`
      }
    }

    // Verifica chegada ao produto atual
    const distToStop = Math.hypot(camX - activeStop.anchorX, camZ - activeStop.anchorZ)
    const threshold = Math.max(0.4, distancia || 1.5)

    if (distToStop <= threshold) {
      const foundName = activeStop.name
      state.currentStopIndex++

      if (state.currentStopIndex < state.routeQueue.length) {
        const nextStop = state.routeQueue[state.currentStopIndex]
        state.lastPathTime = 0
        showToast(`✔ Encontraste ${foundName}! Próximo: ${nextStop.name}`)
      } else {
        state.routeActive = false
        component.data.terminado = true
        hideAllArrows()

        if (state.hudStatusEl) state.hudStatusEl.textContent = 'Percurso terminado'
        if (state.hudSubStatusEl) state.hudSubStatusEl.textContent = 'Todos os produtos recolhidos'
        if (state.hudDistanceEl) state.hudDistanceEl.textContent = '0,0 m'

        if (state.finishSummaryEl) {
          const allNames = state.routeQueue.map((s) => s.name).join(' → ')
          state.finishSummaryEl.textContent = `Rota concluída: ${allNames}`
        }
        if (state.finishOverlayEl) {
          state.finishOverlayEl.style.display = 'block'
        }
      }
    }
  },
})
