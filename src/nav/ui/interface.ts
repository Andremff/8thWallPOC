import {UI_ID} from '../constantes'
import {state} from '../estado'
import {buildProductCard} from './cartao-produto'
import {buildCheckinTicket} from './checkin'
import {buildSkipExitConfirm} from './confirmar-saida'
import {buildScannerScreen} from './ecra-leitor'
import {buildExitScreen} from './ecra-saida'
import {buildMinimapFrame} from './moldura-minimapa'
import {buildTopBar} from './topo'

export const createUI = () => {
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

  buildTopBar(root)
  buildScannerScreen(root)
  buildCheckinTicket(root)
  buildExitScreen(root)
  buildProductCard(root)
  buildMinimapFrame(root)
  buildSkipExitConfirm(root)

  document.body.appendChild(root)
}

export const removeUI = () => {
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastTimer = 0
  document.getElementById(UI_ID)?.remove()
  state.toastEl = null
  state.qrBtnEl = null
  state.trailBtnEl = null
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
