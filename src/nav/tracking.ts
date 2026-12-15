import * as ecs from '@8thwall/ecs'
import {state} from './estado'
import {positioning} from './posicionamento'

// -----------------------------------------------------------------------------
// Estado do tracking (reality.trackingstatus)
// -----------------------------------------------------------------------------

export const TRACKING_HINTS: Record<string, string> = {
  INITIALIZING: 'A iniciar… mova o telemóvel lentamente',
  RELOCALIZING: 'A recuperar a posição… aponte para uma zona já vista',
  TOO_MUCH_MOTION: 'Mova o telemóvel mais devagar',
  NOT_ENOUGH_TEXTURE: 'Aponte a câmara para o chão ou para zonas com mais detalhe',
}

export const updateTrackingBanner = () => {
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

export const onTrackingStatus = (event: any) => {
  const d = event?.data ?? event ?? {}
  console.log('[navegacao-ar] trackingstatus', d?.status, d?.reason)
  state.trackingLimited = String(d.status || '').toUpperCase() === 'LIMITED'
  state.trackingReason = String(d.reason || '').toUpperCase()
  positioning.onTrackingStatus(String(d.status || '').toUpperCase(), state.trackingReason)
  updateTrackingBanner()
}

export const removeTrackingListener = () => {
  const w = state.trackingWorld
  if (w?.events?.removeListener) {
    w.events.removeListener(w.events.globalId, ecs.events.REALITY_TRACKING_STATUS, onTrackingStatus)
  }
  state.trackingWorld = null
  state.trackingLimited = false
  state.trackingReason = ''
}

export const installTrackingListener = (world: any) => {
  if (state.trackingWorld === world || !world?.events?.addListener) return
  removeTrackingListener()
  world.events.addListener(world.events.globalId, ecs.events.REALITY_TRACKING_STATUS, onTrackingStatus)
  state.trackingWorld = world
}
