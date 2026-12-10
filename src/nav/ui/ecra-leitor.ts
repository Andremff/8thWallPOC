import {state} from '../estado'
import {requestStepPermission} from '../passos'
import {showScannerViewfinder} from '../qr'

// -----------------------------------------------------------------------------
// Ecrã inicial ("Tudo pronto…") e leitor de QR code (mira + estações).
// -----------------------------------------------------------------------------

export const buildScannerScreen = (root: HTMLDivElement) => {
  // Ecrã do leitor de QR code (mira transparente sobre a câmara)
  state.scannerOverlayEl = document.createElement('div')
  state.scannerOverlayEl.style.cssText = `
    position: fixed;
    inset: 0;
    z-index: 9995;
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    box-sizing: border-box;
    background: rgba(10, 14, 22, 0.62);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    pointer-events: auto;
    color: #ffffff;
  `

  // Passo 1: ecrã inicial a preto "Tudo pronto para a tua experiência em
  // Realidade Aumentada". O toque no botão serve também para pedir os
  // sensores de movimento (obrigatório no iOS).
  state.scannerStep1El = document.createElement('div')
  state.scannerStep1El.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    z-index: 1;
    box-sizing: border-box;
    padding: 0 14px;
    background: #000000;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
  `
  const step1Icon = document.createElement('div')
  step1Icon.setAttribute('aria-hidden', 'true')
  step1Icon.innerHTML = `
    <svg width="64" height="64" viewBox="0 0 64 64" fill="none"
      stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 18V12a6 6 0 0 1 6-6h6"/>
      <path d="M46 6h6a6 6 0 0 1 6 6v6"/>
      <path d="M58 46v6a6 6 0 0 1-6 6h-6"/>
      <path d="M18 58h-6a6 6 0 0 1-6-6v-6"/>
      <path d="M32 50s-11-11.2-11-20a11 11 0 0 1 22 0c0 8.8-11 20-11 20z"/>
      <circle cx="32" cy="30" r="4"/>
    </svg>
  `
  const step1Title = document.createElement('div')
  step1Title.innerHTML = 'Tudo pronto para<br>a tua experiência em<br>Realidade Aumentada'
  step1Title.style.cssText = `
    margin-top: 72px;
    color: #ffffff;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `
  const startBtn = document.createElement('button')
  startBtn.type = 'button'
  startBtn.textContent = 'Começar a navegação'
  startBtn.style.cssText = `
    width: 100%;
    max-width: 420px;
    margin-top: 56px;
    padding: 11px 18px;
    border: 0;
    border-radius: 999px;
    background: #f9d71c;
    color: #1a1a1a;
    font-family: inherit;
    font-size: 14px;
    font-weight: 400;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `
  startBtn.addEventListener('click', () => {
    if (state.stepPermissionNeeded) requestStepPermission()
    showScannerViewfinder()
  })
  state.scannerStep1El.append(step1Icon, step1Title, startBtn)

  // Passo 2: mira transparente sobre a câmara + botões das estações
  state.scannerStep2El = document.createElement('div')
  state.scannerStep2El.style.cssText = `
    display: none;
    width: 100%;
    max-width: 340px;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 16px;
  `
  const scannerStatus = document.createElement('div')
  scannerStatus.textContent = 'Aponte a câmara para o QR Code mais próximo'
  scannerStatus.style.cssText = `
    padding: 8px 16px;
    border-radius: 999px;
    background: rgba(16, 18, 22, 0.88);
    font-size: 13px;
    font-weight: 700;
    text-align: center;
  `
  const viewfinder = document.createElement('div')
  viewfinder.style.cssText = `
    width: 220px;
    height: 220px;
    border-radius: 22px;
    border: 3px solid #f5c518;
    box-shadow: 0 0 0 2000px rgba(0, 0, 0, 0.35);
    background: transparent;
  `
  state.scannerQuickBtnsEl = document.createElement('div')
  state.scannerQuickBtnsEl.style.cssText = `
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 6px;
    z-index: 2;
  `
  state.lastQrButtonsSig = '-'
  state.scannerStep2El.append(scannerStatus, viewfinder, state.scannerQuickBtnsEl)
  state.scannerOverlayEl.append(state.scannerStep1El, state.scannerStep2El)
  root.appendChild(state.scannerOverlayEl)
}
