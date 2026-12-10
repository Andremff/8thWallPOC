export type DirectionMode = 'arrived' | 'front' | 'right' | 'left' | 'back'

export interface UrlProductPayload {
  id?: string
  target?: string
  brand?: string
  product?: string
  name?: string
  image?: string
  img?: string
  imageUrl?: string
}

export interface ActiveStop {
  key: string
  eid: any
  brand: string
  product: string
  image: string
  isExit: boolean
}

export interface QrStation {
  index: number
  code: string
  label: string
  eid: any
}

export interface GridCell {
  gx: number
  gz: number
}

export interface WorldPoint {
  x: number
  z: number
}

export interface NavGrid {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  floorY: number
  cols: number
  rows: number
  cellSize: number
  blocked: Uint8Array
}

export interface OrientedBlocker {
  invMatrix: any
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}
