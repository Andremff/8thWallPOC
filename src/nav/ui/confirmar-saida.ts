import {state} from '../estado'
import {confirmSkipToExit, hideSkipExitConfirm} from './fluxo'

// -----------------------------------------------------------------------------
// Confirmação do "Validar e sair" (fundo preto sólido).
// -----------------------------------------------------------------------------

export const buildSkipExitConfirm = (root: HTMLDivElement) => {
  // Confirmação: fundo preto sólido (como os ecrãs inicial e final)
  state.skipExitConfirmEl = document.createElement('div')
  state.skipExitConfirmEl.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    z-index: 9996;
    box-sizing: border-box;
    padding: 0 14px;
    background: #000000;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    color: #ffffff;
    pointer-events: auto;
  `
  const confirmIcon = document.createElement('div')
  confirmIcon.setAttribute('aria-hidden', 'true')
  confirmIcon.innerHTML = `
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none"
      stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 5h5l4.5 19h19L35 11H11"/>
      <path d="M13 17h21"/>
      <circle cx="15" cy="32" r="2.5"/>
      <circle cx="29" cy="32" r="2.5"/>
    </svg>
  `
  const confirmText1 = document.createElement('div')
  confirmText1.innerHTML = 'Ainda não passou por<br>todos os produtos<br>indicados.'
  confirmText1.style.cssText = `
    margin-top: 28px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const confirmText2 = document.createElement('div')
  confirmText2.innerHTML = 'Tem a certeza que<br>quer sair da loja?'
  confirmText2.style.cssText = `
    margin-top: 24px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const confirmPill = `
    width: 100%;
    max-width: 420px;
    padding: 11px 18px;
    border: 0;
    border-radius: 999px;
    font-family: inherit;
    font-size: 14px;
    font-weight: 400;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `
  const confirmYes = document.createElement('button')
  confirmYes.type = 'button'
  confirmYes.textContent = 'Sim'
  confirmYes.style.cssText = `${confirmPill} margin-top: 48px; background: #f9d71c; color: #1a1a1a;`
  confirmYes.addEventListener('click', confirmSkipToExit)
  const confirmNo = document.createElement('button')
  confirmNo.type = 'button'
  confirmNo.textContent = 'Não'
  confirmNo.style.cssText = `${confirmPill} margin-top: 12px; background: #f2f2f2; color: #1a1a1a;`
  confirmNo.addEventListener('click', hideSkipExitConfirm)
  state.skipExitConfirmEl.append(confirmIcon, confirmText1, confirmText2, confirmYes, confirmNo)
  root.appendChild(state.skipExitConfirmEl)
}
