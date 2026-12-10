import * as ecs from '@8thwall/ecs'
import {GRID_CELL_SIZE} from './constantes'
import {state} from './estado'
import type {ActiveStop, GridCell, NavGrid, OrientedBlocker, WorldPoint} from './tipos'

// -----------------------------------------------------------------------------
// Grelha Navegável + Bloqueios Manuais + Pathfinding A*
// -----------------------------------------------------------------------------

export const worldToGrid = (grid: NavGrid, x: number, z: number): GridCell => ({
  gx: Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.minX) / grid.cellSize))),
  gz: Math.max(0, Math.min(grid.rows - 1, Math.floor((z - grid.minZ) / grid.cellSize))),
})

export const gridToWorld = (grid: NavGrid, gx: number, gz: number): WorldPoint => ({
  x: grid.minX + (gx + 0.5) * grid.cellSize,
  z: grid.minZ + (gz + 0.5) * grid.cellSize,
})

export const isWalkable = (grid: NavGrid, gx: number, gz: number): boolean => {
  if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) return false
  return grid.blocked[gz * grid.cols + gx] === 0
}

export const findNearestWalkable = (grid: NavGrid, wx: number, wz: number): GridCell => {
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

export const collectOrientedBlockers = (world: any, blockersGroupEid: any): OrientedBlocker[] => {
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

export const rebuildNavigationGrid = (world: any, mapObj: any, blockersGroupEid: any): boolean => {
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

export const hasLineOfSight = (grid: NavGrid, a: GridCell, b: GridCell): boolean => {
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

export const smoothPath = (grid: NavGrid, cells: GridCell[]): WorldPoint[] => {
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

export const computePathAStar = (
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
export const optimizeProductStopsOrder = (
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

export const getSteeringWaypoint = (waypoints: WorldPoint[], lookaheadDist = 1.4): WorldPoint => {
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
export const projectOntoPath = (points: WorldPoint[], p: WorldPoint) => {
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

export const pathLength = (points: WorldPoint[]): number => {
  let total = 0
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z)
  }
  return total
}
