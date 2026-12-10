import * as ecs from '@8thwall/ecs'
import {normalizeKey} from './carrinho'
import {QR_SCAN_INTERVAL_MS} from './constantes'
import {state} from './estado'
import {vibrateDevice} from './feedback'
import {requestStepPermission} from './passos'
import type {QrStation} from './tipos'

// -----------------------------------------------------------------------------
// Leitor de QR Code (BarcodeDetector no Android/Chrome, jsQR no iOS)
// -----------------------------------------------------------------------------
// Cada estação (pontoQR1..4) é uma entidade colocada no editor onde o QR
// físico está afixado. Ao ler o QR, a posição de navegação passa a ser a da
// estação e, se qrAlinharDirecao estiver ligado, a direção passa a ser a do
// eixo -Z da entidade (a direção para onde o utilizador olha ao ler o QR).

export const showToast = (msg: string) => {
  const el = state.toastEl
  if (!el) return
  el.textContent = msg
  el.style.display = 'block'
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => {
    if (state.toastEl) state.toastEl.style.display = 'none'
  }, 2400)
}

export const loadJsQr = (): Promise<any> => {
  if (typeof (window as any).jsQR === 'function') {
    return Promise.resolve((window as any).jsQR)
  }
  if (state.jsQrLoadPromise) return state.jsQrLoadPromise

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

  state.jsQrLoadPromise = loadScript('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js')
    .catch(() => loadScript('https://unpkg.com/jsqr@1.4.0/dist/jsQR.js'))
    .catch(() => {
      state.jsQrLoadPromise = null
      return null
    })

  return state.jsQrLoadPromise
}

export const captureSourceToQrCanvas = (source: HTMLVideoElement | HTMLCanvasElement): boolean => {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  if (!srcW || !srcH) return false

  const maxDim = 640
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH))
  const w = Math.max(1, Math.round(srcW * scale))
  const h = Math.max(1, Math.round(srcH * scale))

  if (!state.qrCanvas) {
    state.qrCanvas = document.createElement('canvas')
    state.qrCtx = state.qrCanvas.getContext('2d', {willReadFrequently: true})
  }
  if (!state.qrCtx) return false
  if (state.qrCanvas.width !== w || state.qrCanvas.height !== h) {
    state.qrCanvas.width = w
    state.qrCanvas.height = h
  }

  try {
    state.qrCtx.drawImage(source, 0, 0, w, h)
    return true
  } catch {
    return false
  }
}

export const matchStationByText = (rawText: string): QrStation | null => {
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
export const getStationPose = (world: any, station: QrStation) => {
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

export const stopQrScannerLoop = () => {
  if (state.qrScanTimer) {
    clearInterval(state.qrScanTimer)
    state.qrScanTimer = 0
  }
  state.qrScanBusy = false
  state.qrCapturePending = false
  state.qrCanvasReady = false
}

export const closeScanner = () => {
  state.scannerOpen = false
  stopQrScannerLoop()
  if (state.scannerOverlayEl) state.scannerOverlayEl.style.display = 'none'
}

// station = null -> "começar na entrada" (ponto de partida do editor)
export const calibrateAtStation = (station: QrStation | null) => {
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

export const startQrScannerLoop = () => {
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
      } else if (state.qrCanvasReady && state.qrCanvas) {
        state.qrCanvasReady = false
        hasFrame = true
      } else {
        state.qrCapturePending = true
        return
      }
      if (!hasFrame || !state.qrCanvas || !state.qrCtx) return

      // Android / Chrome: BarcodeDetector nativo
      if (state.qrDetector) {
        const codes = await state.qrDetector.detect(state.qrCanvas)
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

      const imgData = state.qrCtx.getImageData(0, 0, state.qrCanvas.width, state.qrCanvas.height)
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
export const IMG_FOUND_EVT = (ecs.events as any)?.REALITY_IMAGE_FOUND || 'reality.imagefound'
export const IMAGE_RECALIB_COOLDOWN_MS = 5000

export const onImageTargetFound = (event: any) => {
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

export const removeImageTargetListener = () => {
  const w = state.imageTargetWorld
  if (w?.events?.removeListener) {
    w.events.removeListener(w.events.globalId, IMG_FOUND_EVT, onImageTargetFound)
  }
  state.imageTargetWorld = null
}

export const installImageTargetListener = (world: any) => {
  if (state.imageTargetWorld === world || !world?.events?.addListener) return
  removeImageTargetListener()
  world.events.addListener(world.events.globalId, IMG_FOUND_EVT, onImageTargetFound)
  state.imageTargetWorld = world
}

// Passo 2: mira do leitor sobre a câmara + botões das estações
export const showScannerViewfinder = () => {
  if (state.scannerStep1El) state.scannerStep1El.style.display = 'none'
  if (state.scannerStep2El) state.scannerStep2El.style.display = 'flex'
  startQrScannerLoop()
}

// startScreen = true: ecrã inicial "Localizar na Loja" (passo 1), como no
// arranque. Caso contrário abre logo a mira (botão QR durante a navegação).
export const openScanner = (startScreen = false) => {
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

export const syncQrQuickButtons = () => {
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
