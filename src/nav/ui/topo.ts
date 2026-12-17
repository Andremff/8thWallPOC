import {goBackToCart} from '../carrinho'
import {state} from '../estado'
import {requestStepPermission, updateStepUi} from '../passos'
import {openScanner} from '../qr'
import {updateTrackingBanner} from '../tracking'
import {toggleArrowMode, updateTrailButton} from '../trilho'
import {getArrowSvg, selectStop} from './fluxo'

// -----------------------------------------------------------------------------
// Topo: botão "voltar ao carrinho", barra de direção/distância, dropdown do
// alvo, avisos de tracking/passos, botão de QR code e toast.
// -----------------------------------------------------------------------------

export const buildTopBar = (root: HTMLDivElement) => {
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

  // Alterna entre a seta única e o trilho de setas na vista AR
  state.trailBtnEl = document.createElement('button')
  state.trailBtnEl.type = 'button'
  state.trailBtnEl.title = 'Seta única / trilho de setas'
  state.trailBtnEl.setAttribute('aria-label', 'Trilho de setas')
  state.trailBtnEl.innerHTML = `
    <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">
      <path d="M1 12 L5 2 L9 12 M9 12 L13 2 L17 12" fill="none" stroke="currentColor"
        stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`
  state.trailBtnEl.style.cssText = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid rgba(245, 197, 24, 0.6);
    background: rgba(16, 18, 22, 0.82);
    color: #f5c518;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
  `
  state.trailBtnEl.addEventListener('click', () => toggleArrowMode())
  updateTrailButton()

  const subRow = document.createElement('div')
  subRow.style.cssText = 'display: flex; align-items: center; justify-content: center; gap: 8px; max-width: 100%;'
  subRow.append(compactDropdownWrap, state.qrBtnEl, state.trailBtnEl)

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
}
