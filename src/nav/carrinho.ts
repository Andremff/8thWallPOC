import {state} from './estado'
import type {UrlProductPayload} from './tipos'

// -----------------------------------------------------------------------------
// Leitura dos Parâmetros do URL (Website -> GitHub Pages)
// -----------------------------------------------------------------------------

// Formato do site (carrinho): ...#data=<JSON codificado no URL>
//   {"urlBack": "<link de regresso ao carrinho>",
//    "cart": [{"id": "...", "brand": "TOBLERONE", "name": "...", "imageUrl": "..."}]}
// A imagem pode vir como data URI (base64). O "#" não é enviado ao servidor.
export const readHashData = (): any | null => {
  const hash = window.location.hash || ''
  // Extração manual: URLSearchParams converteria "+" em espaço (base64)
  const m = hash.match(/(?:^#|&)data=([^&]*)/)
  if (!m) return null
  try {
    return JSON.parse(decodeURIComponent(m[1]))
  } catch (err) {
    console.warn('[navegacao-ar] "data" no URL não é JSON válido:', err)
    return null
  }
}

export const hasUrlBack = () => /^https?:\/\//i.test(state.urlBack)

export const goBackToCart = () => {
  if (hasUrlBack()) window.location.href = state.urlBack
}

// Botões que levam ao carrinho do site: só aparecem se o URL trouxer urlBack.
// Sem o botão do topo, a barra de navegação ocupa a largura toda (flex).
export const updateBackButton = () => {
  const show = hasUrlBack()
  if (state.backBtnEl) state.backBtnEl.style.display = show ? 'block' : 'none'
  if (state.topBackBtnEl) state.topBackBtnEl.style.display = show ? 'flex' : 'none'
}

// O site pode atualizar o #data sem recarregar a página: volta a ler o carrinho
export const onHashChange = () => {
  state.urlItems = parseUrlProducts()
  state.warnedUnmatched.clear()
  state.checkedInKeys.clear()
  state.exitReached = false
  state.userManuallySelectedStop = false
  state.selectedStopIndex = 0
  state.lastStopsSignature = ''
  state.lastRenderedCardKey = ''
  updateBackButton()
}

export const parseUrlProducts = (): UrlProductPayload[] | null => {
  state.urlBack = ''
  try {
    const data = readHashData()
    if (data && typeof data === 'object') {
      if (typeof data.urlBack === 'string') state.urlBack = data.urlBack
      const cart = Array.isArray(data.cart) ? data.cart : Array.isArray(data) ? data : null
      if (cart && cart.length > 0) {
        console.log('[navegacao-ar] carrinho do URL:', cart.length, 'produtos')
        return cart
      }
    }

    const params = new URLSearchParams(window.location.search)

    const itemsRaw = params.get('items') || params.get('cart')
    if (itemsRaw) {
      const parsed = JSON.parse(itemsRaw)
      if (Array.isArray(parsed) && parsed.length > 0) return parsed
      if (parsed && typeof parsed === 'object') return [parsed]
    }

    const singleTarget = params.get('target')
    const singleBrand = params.get('brand')
    const singleProduct = params.get('product') || params.get('name')
    const singleImage = params.get('image') || params.get('img')

    if (singleTarget || singleBrand || singleProduct) {
      return [
        {
          target: singleTarget || undefined,
          brand: singleBrand || undefined,
          product: singleProduct || undefined,
          image: singleImage || undefined,
        },
      ]
    }
  } catch (err) {
    console.warn('[navegacao-ar] Erro ao ler parâmetros no URL:', err)
  }

  return null
}

export const normalizeKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
