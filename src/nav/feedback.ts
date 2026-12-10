// -----------------------------------------------------------------------------
// Feedback: vibração e cor da seta
// -----------------------------------------------------------------------------

export const ARROW_GREEN = 0x22c55e
export const ARROW_GREEN_EMISSIVE = 0x0f7a35

// Vibração do telemóvel (Android/Chrome). O iOS Safari não suporta a
// Vibration API, por isso a chamada é ignorada sem erro.
export const vibrateDevice = (pattern: number | number[] = [180, 90, 180]) => {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern)
    }
  } catch {
    // sem suporte: ignora
  }
}

// Pinta a seta de verde (ou repõe a cor original). Os materiais são clonados
// na primeira utilização para não afetar outros modelos que os partilhem.
export const setArrowGreen = (arrowObj: any, green: boolean) => {
  if (!arrowObj) return
  arrowObj.traverse((obj: any) => {
    if (!obj.isMesh || !obj.material) return
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    if (!obj.userData.navArrowMatCloned) {
      const cloned = mats.map((m: any) => {
        const c = m.clone()
        c.userData.navOrigColor = m.color ? m.color.getHex() : null
        c.userData.navOrigEmissive = m.emissive ? m.emissive.getHex() : null
        return c
      })
      obj.material = Array.isArray(obj.material) ? cloned : cloned[0]
      obj.userData.navArrowMatCloned = true
    }
    const current = Array.isArray(obj.material) ? obj.material : [obj.material]
    current.forEach((m: any) => {
      if (m.userData.navIsGreen === green) return
      m.userData.navIsGreen = green
      if (m.color) m.color.setHex(green ? ARROW_GREEN : m.userData.navOrigColor)
      if (m.emissive) m.emissive.setHex(green ? ARROW_GREEN_EMISSIVE : m.userData.navOrigEmissive)
    })
  })
}
