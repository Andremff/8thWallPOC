import * as ecs from '@8thwall/ecs'
import {updateBackButton} from '../carrinho'
import {CHECKIN_AUTO_DISMISS_MS, CHECKIN_DISMISS_DISTANCE} from '../constantes'
import {state} from '../estado'
import {openScanner} from '../qr'
import type {ActiveStop} from '../tipos'

// -----------------------------------------------------------------------------
// Interface (Topo + Dropdown + Ticket Check-in + Modal Saída + Cartão + Minimapa)
// -----------------------------------------------------------------------------

export const getArrowSvg = (rotationDeg: number, arrived: boolean) => {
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

export const getNextRecommendedStopIndex = (fromIndex: number): number => {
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

export const hideCheckinTicket = () => {
  if (state.checkinOverlayEl) state.checkinOverlayEl.style.display = 'none'
  state.checkinShownAt = 0
  state.checkinStopEid = 0
}

export const hideOverlays = () => {
  hideCheckinTicket()
  if (state.exitOverlayEl) state.exitOverlayEl.style.display = 'none'
}

// "Validar e sair": visível enquanto houver uma Saída configurada, o destino
// atual não for a Saída e o utilizador ainda não tiver confirmado a saída.
export const updateSkipExitButton = () => {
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

export const showSkipExitConfirm = () => {
  if (state.skipExitConfirmEl) state.skipExitConfirmEl.style.display = 'flex'
}

export const hideSkipExitConfirm = () => {
  if (state.skipExitConfirmEl) state.skipExitConfirmEl.style.display = 'none'
}

// "Sim": salta diretamente para a Saída; o botão não volta a aparecer
export const confirmSkipToExit = () => {
  hideSkipExitConfirm()
  const exitIdx = state.stops.findIndex((st) => st.isExit)
  if (exitIdx === -1) return
  state.exitSkipped = true
  selectStop(exitIdx, true)
  updateSkipExitButton()
}

export const showProductCheckinTicket = (stop: ActiveStop) => {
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
export const updateCheckinAutoDismiss = (world: any, camX: number, camZ: number, now: number) => {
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


export const showExitFinishedModal = () => {
  hideCheckinTicket()
  updateBackButton()
  state.exitSpacingSync?.()
  if (state.exitOverlayEl) state.exitOverlayEl.style.display = 'flex'
}

export const selectStop = (index: number, isManual = false) => {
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

export const resetExperience = () => {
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

export const syncDropdownOptions = () => {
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

export const updateProductCard = () => {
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
