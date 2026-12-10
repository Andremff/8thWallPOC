import {MINIMAP_HEIGHT_RATIO} from '../constantes'
import {state} from '../estado'
import {getNextRecommendedStopIndex, resetExperience, selectStop} from './fluxo'

// -----------------------------------------------------------------------------
// Cartão do produto atual (acima do minimapa).
// -----------------------------------------------------------------------------

export const buildProductCard = (root: HTMLDivElement) => {
  // 5. Barra de Produto Atual acima do minimapa
  const productCard = document.createElement('div')
  productCard.style.cssText = `
    position: absolute;
    bottom: calc(${MINIMAP_HEIGHT_RATIO * 100}% + 10px);
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 28px);
    max-width: 420px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.96);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
    pointer-events: auto;
  `

  const thumbBox = document.createElement('div')
  thumbBox.style.cssText = `
    width: 52px;
    height: 52px;
    border-radius: 10px;
    background: #f3f4f6;
    overflow: hidden;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid rgba(0, 0, 0, 0.08);
  `

  state.cardImgEl = document.createElement('img')
  state.cardImgEl.style.cssText = 'width: 100%; height: 100%; object-fit: cover; display: none;'

  state.cardImgFallbackEl = document.createElement('div')
  state.cardImgFallbackEl.style.cssText = `
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #fef3c7;
    color: #92400e;
    font-weight: 800;
    font-size: 16px;
  `
  state.cardImgFallbackEl.textContent = 'AR'

  state.cardImgEl.onerror = () => {
    if (state.cardImgEl) state.cardImgEl.style.display = 'none'
    if (state.cardImgFallbackEl) state.cardImgFallbackEl.style.display = 'flex'
  }

  thumbBox.append(state.cardImgEl, state.cardImgFallbackEl)

  const infoCol = document.createElement('div')
  infoCol.style.cssText = 'flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;'

  state.cardBrandEl = document.createElement('div')
  state.cardBrandEl.textContent = 'MARCA'
  state.cardBrandEl.style.cssText = `
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: #111827;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `

  state.cardProductEl = document.createElement('div')
  state.cardProductEl.textContent = 'Nome do produto'
  state.cardProductEl.style.cssText = `
    font-size: 13px;
    font-weight: 500;
    color: #4b5563;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `

  infoCol.append(state.cardBrandEl, state.cardProductEl)

  state.cardNextBtnEl = document.createElement('button')
  state.cardNextBtnEl.type = 'button'
  state.cardNextBtnEl.textContent = 'Próximo'
  state.cardNextBtnEl.style.cssText = `
    flex-shrink: 0;
    padding: 10px 16px;
    border: 0;
    border-radius: 999px;
    background: #f5c518;
    color: #111111;
    font-size: 13px;
    font-weight: 800;
    cursor: pointer;
    touch-action: manipulation;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  `
  state.cardNextBtnEl.addEventListener('click', () => {
    const active = state.stops[state.selectedStopIndex]
    if (active?.isExit) {
      resetExperience()
    } else {
      const nextIdx = getNextRecommendedStopIndex(state.selectedStopIndex)
      selectStop(nextIdx, true)
    }
  })

  productCard.append(thumbBox, infoCol, state.cardNextBtnEl)
  root.appendChild(productCard)
}
