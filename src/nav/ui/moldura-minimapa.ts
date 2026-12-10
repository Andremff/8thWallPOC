import {MINIMAP_HEIGHT_RATIO} from '../constantes'
import {state} from '../estado'
import {showSkipExitConfirm} from './fluxo'

// -----------------------------------------------------------------------------
// Moldura do minimapa, marcador do utilizador e botão "Validar e sair".
// -----------------------------------------------------------------------------

export const buildMinimapFrame = (root: HTMLDivElement) => {
  // 6. Moldura do Minimapa 3D (28% inferiores) + marcador do utilizador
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

  // Posicionado a cada frame (renderMinimapPass) projetando a posição real do
  // utilizador com a câmara do minimapa, para coincidir com o início da linha.
  const userPin = document.createElement('div')
  userPin.setAttribute('aria-hidden', 'true')
  userPin.style.cssText = `
    position: absolute;
    left: 50%;
    bottom: 50%;
    width: 24px;
    height: 24px;
    transform: translate(-50%, 50%);
    pointer-events: none;
    z-index: 2;
  `
  state.userPinEl = userPin
  userPin.innerHTML = `
    <svg width="24" height="24" viewBox="0 0 24 24" style="display: block; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.8));">
      <polygon points="12,2 21,21 12,16 3,21" fill="#f5c518" stroke="#111111" stroke-width="2"/>
    </svg>
  `
  minimapFrame.appendChild(userPin)

  // Botão "Validar e sair" na parte de baixo do minimapa
  state.skipExitBtnEl = document.createElement('button')
  state.skipExitBtnEl.type = 'button'
  state.skipExitBtnEl.style.cssText = `
    display: none;
    position: absolute;
    left: 50%;
    bottom: max(6px, env(safe-area-inset-bottom));
    transform: translateX(-50%);
    z-index: 3;
    align-items: center;
    gap: 6px;
    padding: 5px 14px;
    border: 0;
    border-radius: 999px;
    background: rgba(28, 28, 30, 0.92);
    color: #ffffff;
    font-family: inherit;
    font-size: 13px;
    font-weight: 400;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    pointer-events: auto;
    cursor: pointer;
    touch-action: manipulation;
  `
  state.skipExitBtnEl.innerHTML = `
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"
      stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8"/>
      <path d="M10 12h10"/>
      <path d="M17 8l4 4-4 4"/>
    </svg>
    <span>Validar e sair</span>
  `
  state.skipExitBtnEl.addEventListener('click', showSkipExitConfirm)
  minimapFrame.appendChild(state.skipExitBtnEl)
  root.appendChild(minimapFrame)
}
