import {goBackToCart, updateBackButton} from '../carrinho'
import {state} from '../estado'
import {resetExperience} from './fluxo'

// -----------------------------------------------------------------------------
// Ecrã final na saída ("O teu percurso termina aqui.").
// -----------------------------------------------------------------------------

export const buildExitScreen = (root: HTMLDivElement) => {
  // 4. Ecrã final ao chegar à Saída: "O teu percurso termina aqui."
  // Fundo preto sólido (como o ecrã inicial), com o botão de pagamento
  // (regressa ao carrinho do site, urlBack) e um botão para recomeçar.
  state.exitOverlayEl = document.createElement('div')
  state.exitOverlayEl.style.cssText = `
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

  const exitIcon = document.createElement('div')
  exitIcon.setAttribute('aria-hidden', 'true')
  exitIcon.innerHTML = `
    <svg width="44" height="52" viewBox="0 0 44 52" fill="none"
      stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M22 49S3 31.5 3 20.5a19 19 0 0 1 38 0C41 31.5 22 49 22 49z"/>
      <path d="M14 21l5.5 5.5L30 16"/>
    </svg>
  `

  const exitTitle = document.createElement('div')
  exitTitle.innerHTML = 'O teu percurso<br>termina aqui.'
  exitTitle.style.cssText = `
    margin-top: 28px;
    font-size: 19px;
    font-weight: 800;
    line-height: 1.3;
  `

  const exitSubtitle = document.createElement('div')
  exitSubtitle.innerHTML = 'Procede ao pagamento<br>para receberes o QR<br>Code de saída.'
  exitSubtitle.style.cssText = `
    margin-top: 26px;
    font-size: 19px;
    font-weight: 300;
    line-height: 1.35;
    letter-spacing: 0.01em;
  `

  const pillBase = `
    width: 100%;
    max-width: 420px;
    padding: 11px 18px;
    border-radius: 999px;
    font-family: inherit;
    font-size: 14px;
    letter-spacing: 0.01em;
    cursor: pointer;
    touch-action: manipulation;
  `

  // "Pagar agora": regressa ao carrinho indicado no URL (#data -> urlBack).
  // Só aparece se o URL trouxer um link http(s) válido.
  state.backBtnEl = document.createElement('button')
  state.backBtnEl.type = 'button'
  state.backBtnEl.textContent = 'Pagar agora'
  state.backBtnEl.style.cssText = `
    ${pillBase}
    display: none;
    margin-top: 56px;
    border: 0;
    background: #f9d71c;
    color: #1a1a1a;
    font-weight: 400;
  `
  state.backBtnEl.addEventListener('click', goBackToCart)

  // Botão secundário: recomeça no leitor de QR code
  const exitRestartBtn = document.createElement('button')
  exitRestartBtn.type = 'button'
  exitRestartBtn.textContent = 'Recomeçar experiência'
  exitRestartBtn.style.cssText = `
    ${pillBase}
    margin-top: 12px;
    border: 1px solid rgba(255, 255, 255, 0.55);
    background: transparent;
    color: #ffffff;
    font-weight: 400;
  `
  exitRestartBtn.addEventListener('click', () => {
    resetExperience()
  })

  // Sem link de pagamento, o botão de recomeçar ocupa o lugar principal
  const syncExitSpacing = () => {
    exitRestartBtn.style.marginTop =
      state.backBtnEl && state.backBtnEl.style.display !== 'none' ? '12px' : '56px'
  }
  updateBackButton()
  syncExitSpacing()
  state.exitSpacingSync = syncExitSpacing

  state.exitOverlayEl.append(exitIcon, exitTitle, exitSubtitle, state.backBtnEl, exitRestartBtn)
  root.appendChild(state.exitOverlayEl)
}
