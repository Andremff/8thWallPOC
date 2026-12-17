import {MAX_PIXEL_RATIO, MINIMAP_HEIGHT_RATIO} from './constantes'
import {state} from './estado'
import {ARROW_GREEN, ARROW_GREEN_EMISSIVE} from './feedback'
import {captureSourceToQrCanvas} from './qr'
import type {WorldPoint} from './tipos'
import {singleArrowVisible, trailVisible} from './trilho'

// -----------------------------------------------------------------------------
// Linha Amarela do Percurso no Minimapa 3D
// -----------------------------------------------------------------------------

export const updateMinimapRouteVisual = (world: any, waypoints: WorldPoint[]) => {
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

export const ROUTE_YELLOW = 0xf5c518
export const ROUTE_YELLOW_EMISSIVE = 0xd9a400

// Linha do minimapa verde quando o utilizador está perto do destino
export const setRouteLineGreen = (green: boolean) => {
  const mat = state.routeLineMat
  if (!mat || mat.userData.navIsGreen === green) return
  mat.userData.navIsGreen = green
  mat.color?.setHex?.(green ? ARROW_GREEN : ROUTE_YELLOW)
  mat.emissive?.setHex?.(green ? ARROW_GREEN_EMISSIVE : ROUTE_YELLOW_EMISSIVE)
}

export const disposeMinimapRouteVisual = (world: any) => {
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
// Minimapa 3D (Mapa + Linha do Caminho no Minimapa; Seta Flutuante na Câmara AR)
// -----------------------------------------------------------------------------

export const restoreRenderer = () => {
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

export const createMinimapCamera = (sourceCamera: any) => {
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

export const renderMinimapPass = (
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
    if (state.arTrailMesh) state.arTrailMesh.visible = false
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
    if (state.arrowObject) state.arrowObject.visible = singleArrowVisible()
    if (state.arTrailMesh) state.arTrailMesh.visible = trailVisible()
  }
}

// Limita a resolução de renderização a MAX_PIXEL_RATIO em ecrãs de alta
// densidade (ex.: Pixel 10 Pro XL), reduzindo bastante o trabalho da GPU.
// Se o motor do 8th Wall voltar a redimensionar o canvas acima do limite,
// desiste após algumas tentativas para não "lutar" com ele a cada frame.
export const capRendererPixelRatio = (renderer: any) => {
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

export const installRendererHook = (world: any) => {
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
    if (state.arrowObject) state.arrowObject.visible = singleArrowVisible()
    if (state.arTrailMesh) state.arTrailMesh.visible = trailVisible()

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
    let shiftDY = 0
    let shiftDZ = 0
    const applyTargetShift = (obj: any, dx: number, dy: number, dz: number) => {
      if (obj.matrixAutoUpdate !== false) {
        obj.position.x += dx
        obj.position.y += dy
        obj.position.z += dz
      } else {
        obj.matrix.elements[12] += dx
        obj.matrix.elements[13] += dy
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
        shiftDY = Number.isFinite(tPose.dy) ? tPose.dy : 0
        shiftDZ = tPose.z - wp.z
        if (Math.abs(shiftDX) > 1e-4 || Math.abs(shiftDY) > 1e-4 || Math.abs(shiftDZ) > 1e-4) {
          shiftedTarget = tObj
          applyTargetShift(tObj, shiftDX, shiftDY, shiftDZ)
        }
      }
    }
    try {
      originalRender(renderScene, camera)
    } finally {
      if (shiftedTarget) applyTargetShift(shiftedTarget, -shiftDX, -shiftDY, -shiftDZ)
    }

    // Leitor de QR sem <video> acessível: captura o canvas logo após a
    // renderização da câmara (antes do minimapa ser desenhado por cima)
    if (state.scannerOpen && state.qrCapturePending && !renderer.getRenderTarget?.()) {
      state.qrCapturePending = false
      state.qrCanvasReady = captureSourceToQrCanvas(renderer.domElement)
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
