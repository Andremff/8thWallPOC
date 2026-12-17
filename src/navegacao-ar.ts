import * as ecs from '@8thwall/ecs'
import {normalizeKey, onHashChange, parseUrlProducts} from './nav/carrinho'
import {MAP_SETTLE_MS, OFF_ROUTE_COOLDOWN_MS, OFF_ROUTE_REPATH, PITCH_LIMIT_DOWN, PITCH_LIMIT_UP} from './nav/constantes'
import {state} from './nav/estado'
import {setArrowGreen, vibrateDevice} from './nav/feedback'
import {lerpAngle, normalizeAngle, rotateY} from './nav/matematica'
import {capRendererPixelRatio, disposeMinimapRouteVisual, installRendererHook, restoreRenderer, setRouteLineGreen, updateMinimapRouteVisual} from './nav/minimapa'
import {ensureStepSensors, resolvePositionMode, stopStepListener, updateStepUi} from './nav/passos'
import {positioning} from './nav/posicionamento'
import {installImageTargetListener, loadJsQr, openScanner, removeImageTargetListener, stopQrScannerLoop, syncQrQuickButtons} from './nav/qr'
import {computePathAStar, getSteeringWaypoint, optimizeProductStopsOrder, pathLength, projectOntoPath, rebuildNavigationGrid} from './nav/rota'
import {installKeyboard, removeKeyboard, updateKeyboardMovement} from './nav/teclado'
import type {ActiveStop, DirectionMode, QrStation, WorldPoint} from './nav/tipos'
import {installTrackingListener, removeTrackingListener, updateTrackingBanner} from './nav/tracking'
import {disposeArTrail, hideArTrail, resolveArrowMode, setArTrailGreen, updateArTrail, updateTrailButton} from './nav/trilho'
import {getArrowSvg, showExitFinishedModal, showProductCheckinTicket, syncDropdownOptions, updateCheckinAutoDismiss, updateProductCard, updateSkipExitButton} from './nav/ui/fluxo'
import {createUI, removeUI} from './nav/ui/interface'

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
    trilhoSetas: ecs.boolean,
    alturaTrilho: ecs.f32,
    inclinacaoTrilho: ecs.f32,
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
    trilhoSetas: false,
    alturaTrilho: -0.2,
    inclinacaoTrilho: 20,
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
    positioning.reset()
    state.stepModeActive = false
    state.startLocked = false
    state.navYawFix = 0
    state.pendingCalib = null
    state.scannerOpen = false
    state.scannerAutoChecked = false
    state.awaitingStartCalib = false
    state.targetBaseQuat.clear()
    state.arTargetPose = null
    state.slowCamY = null
    state.exitSkipped = false
    state.navGridVersion = 0
    state.lastPathGridVersion = -1
    state.optimizedKeyOrder = []
    state.lastRawStopsSignature = ''
    state.routeOptimizedGridVersion = -1
    state.forceReoptimizeAfterQR = false
    state.userManuallySelectedStop = false
    state.lastImageCalibAt = {}
    state.qrCapturePending = false
    state.qrCanvasReady = false
    if (typeof (window as any).BarcodeDetector !== 'function') {
      void loadJsQr()
    }
    try {
      const cam = component.schema.camara
      if (cam) {
        const p = ecs.Position.get(world, cam)
        if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
          state.startPos = {x: p.x, z: p.z}
          positioning.startPos = {x: p.x, y: Number.isFinite(p.y) ? p.y : 1.38, z: p.z}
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
    state.stepCount = 0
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
    disposeArTrail(world)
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
      trilhoSetas,
      alturaTrilho,
      inclinacaoTrilho,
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

    const kb = updateKeyboardMovement(world, camara)

    const targetPos = ecs.math.vec3.zero()
    world.transform.getWorldPosition(activeStop.eid, targetPos)

    // 3. Ler a pose bruta da câmara (referencial do tracking)
    let rawX = 0
    let rawY = 0
    let rawZ = 0
    let rawPitch = 0 // < 0 = telemóvel apontado para baixo
    let fwd3D = {x: 0, y: 0, z: -1}
    let up3D = {x: 0, y: 1, z: 0}
    let quat = {x: 0, y: 0, z: 0, w: 1}

    const activeThreeCam = world.three?.activeCamera
    if (activeThreeCam) {
      activeThreeCam.updateMatrixWorld?.(true)
      if (!state.rawCamPos) state.rawCamPos = activeThreeCam.position.clone()
      if (!state.rawCamDir) state.rawCamDir = activeThreeCam.position.clone()

      activeThreeCam.getWorldPosition(state.rawCamPos)
      activeThreeCam.getWorldDirection(state.rawCamDir)

      rawX = state.rawCamPos.x
      rawY = state.rawCamPos.y
      rawZ = state.rawCamPos.z

      const d = state.rawCamDir
      const fl = Math.hypot(d.x, d.y, d.z)
      if (fl > 1e-4) fwd3D = {x: d.x / fl, y: d.y / fl, z: d.z / fl}
      rawPitch = Math.atan2(d.y, Math.hypot(d.x, d.z))

      const e = activeThreeCam.matrixWorld?.elements
      if (e && e.length >= 16) {
        const ul = Math.hypot(e[4], e[5], e[6])
        if (ul > 1e-4) up3D = {x: e[4] / ul, y: e[5] / ul, z: e[6] / ul}
      }
      if (typeof activeThreeCam.getWorldQuaternion === 'function') {
        if (!state.rawCamQuat) state.rawCamQuat = activeThreeCam.quaternion.clone()
        activeThreeCam.getWorldQuaternion(state.rawCamQuat)
        quat = {
          x: state.rawCamQuat.x, y: state.rawCamQuat.y, z: state.rawCamQuat.z, w: state.rawCamQuat.w,
        }
      }
    } else {
      const ecsPos = ecs.math.vec3.zero()
      world.transform.getWorldPosition(camara, ecsPos)
      rawX = ecsPos.x
      rawY = ecsPos.y
      rawZ = ecsPos.z
    }

    installTrackingListener(world)

    // 4. Posição no mapa: motor de posicionamento (SLAM + passos), ver
    // nav/posicionamento.ts. Trata o ponto de partida, a calibração por QR
    // code, a fusão SLAM + passos e a suavização.
    if (state.pendingCalib) {
      positioning.pendingCalib = state.pendingCalib
      state.pendingCalib = null
      state.lastPathStopKey = ''
      state.routeVisualDirty = true
      // Nova posição conhecida: volta a otimizar a ordem (se ainda não houve
      // check-ins nem escolhas manuais)
      if (state.checkedInKeys.size === 0 && !state.userManuallySelectedStop) {
        state.forceReoptimizeAfterQR = true
      }
    }

    // Modo: slam (só SLAM) ou SLAM + passos (modoHibrido / modoPassos, ou
    // ?modo=hibrido|passos|slam no URL)
    const stepMode = resolvePositionMode(modoHibrido, modoPassos) !== 'slam'
    if (stepMode !== state.stepModeActive) {
      state.stepModeActive = stepMode
      positioning.stepModeActive = stepMode
      positioning.initReady = false
      positioning.resetStepDetector()
      console.log('[navegacao-ar] modo de posição:', stepMode ? 'SLAM + passos' : 'SLAM')
      if (stepMode) ensureStepSensors()
      else stopStepListener()
      updateTrackingBanner()
      updateStepUi()
    }

    // Teclas do simulador: deslocamento no referencial do mapa
    const keyMove = rotateY(kb.movedX, kb.movedZ, positioning.navYawFix)
    const pose = positioning.step({
      rawPose: {camX: rawX, camY: rawY, camZ: rawZ, fwd3D, up3D, quat},
      now,
      dt,
      qrAlinharDirecao,
      modoPassos: stepMode,
      comprimentoPasso,
      sensibilidadePasso,
      suavizacao,
      offsetRotacaoSeta,
      targetX: targetPos.x,
      targetZ: targetPos.z,
      keyMoveX: keyMove.x,
      keyMoveZ: keyMove.z,
      hasKeyInput: !state.awaitingStartCalib && kb.hasInput,
      frozenByUi: state.awaitingStartCalib || state.scannerOpen || state.exitReached,
    })
    state.navYawFix = positioning.navYawFix
    state.startLocked = positioning.startLocked

    const posAlpha = pose.posAlpha
    const rotAlpha = pose.rotAlpha

    // Posição real da câmara (referencial do tracking): é onde a seta AR é
    // desenhada.
    const camRealX = rawX
    const camRealZ = rawZ

    const fx = pose.fx
    const fz = pose.fz
    const camX = pose.camX
    const camZ = pose.camZ
    // Altura no referencial do tracking (a seta é desenhada nesse referencial)
    const camY = pose.camY - positioning.startOffsetY

    // Arranque ou nova calibração: a seta recomeça à frente da câmara
    if (!state.smoothReady || state.smoothReadyAt !== positioning.smoothReadyAt) {
      const arDir0 = rotateY(fx, fz, -state.navYawFix)
      const distFront = distanciaSeta || 1.6
      const yOff = alturaSeta ?? -0.35
      state.smoothArrowPos = {
        x: camRealX + arDir0.x * distFront,
        y: rawY + yOff,
        z: camRealZ + arDir0.z * distFront,
      }
      const initOffsetRad = ((offsetRotacaoSeta || 0) * Math.PI) / 180
      state.smoothYaw = Math.atan2(targetPos.x - camX, targetPos.z - camZ) + initOffsetRad
      state.smoothReady = true
      state.smoothReadyAt = positioning.smoothReadyAt
    }
    state.smoothDir = {x: fx, z: fz}

    const offRoute = state.currentWaypoints.length >= 2
      ? projectOntoPath(state.currentWaypoints, {x: camX, z: camZ}).dist
      : Infinity
    // Eixo vertical bloqueado. O SLAM deriva lentamente na vertical (a câmara
    // "sobe" com o tempo): o minimapa usava essa altura (afastava-se cada vez
    // mais) e os logos ficavam à altura do editor (pareciam afundar no chão).
    // - minimapa: altura fixa (altura da câmara no editor)
    // - logos AR: acompanham a deriva, medida pela média lenta (~3 s) da altura
    //   do telemóvel face à altura inicial (o tracking "responsive" começa à
    //   altura da câmara do editor). Passadas e movimentos curtos não contam.
    const baseY = positioning.startPos?.y ?? camY
    if (state.slowCamY == null) state.slowCamY = camY
    state.slowCamY += (camY - state.slowCamY) * (1 - Math.exp(-dt / 3))
    const driftY = state.slowCamY - baseY
    state.displayPos = {x: camX, y: baseY, z: camZ}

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

    // Trilho de setas na vista AR (em vez da seta única): mesmo caminho do
    // minimapa; sem rota calculada, linha reta até ao alvo.
    const arrowMode = resolveArrowMode(trilhoSetas)
    if (arrowMode !== state.arrowMode) {
      state.arrowMode = arrowMode
      updateTrailButton()
    }
    if (state.arrowMode === 'trilho') {
      const trailPath = remainingPath.length >= 2
        ? remainingPath
        : [{x: camX, z: camZ}, {x: targetPos.x, z: targetPos.z}]
      updateArTrail(world, trailPath, state.slowCamY ?? camY,
        Number.isFinite(alturaTrilho) ? alturaTrilho : -0.2,
        Number.isFinite(inclinacaoTrilho) ? inclinacaoTrilho : 20)
    } else {
      hideArTrail()
    }

    const nextTurnPoint = getSteeringWaypoint(remainingPath, 1.45)

    // 5a. Posição do modelo do alvo na vista AR: a posição no mapa é
    // convertida para o referencial do tracking com a transformação do motor
    // de posicionamento (fixa enquanto a mão se mexe: o logo não treme).
    let arTX = targetPos.x
    let arTZ = targetPos.z
    if (activeStop?.eid) {
      const ar = positioning.getTargetArWorldXZ(targetPos.x, targetPos.z)
      arTX = ar.x
      arTZ = ar.z
      state.arTargetPose = {eid: activeStop.eid, x: arTX, z: arTZ, dy: driftY}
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
    setArTrailGreen(nearTarget)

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
