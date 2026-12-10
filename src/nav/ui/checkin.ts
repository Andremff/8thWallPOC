import {state} from '../estado'
import {getNextRecommendedStopIndex, selectStop} from './fluxo'

// -----------------------------------------------------------------------------
// Ticket verde de check-in ao chegar a um produto.
// -----------------------------------------------------------------------------

export const buildCheckinTicket = (root: HTMLDivElement) => {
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
}
