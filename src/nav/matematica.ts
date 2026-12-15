import type {Quat4, Vec2, Vec3} from './tipos'

// -----------------------------------------------------------------------------
// Utilitários Matemáticos
// -----------------------------------------------------------------------------

export const normalizeAngle = (angle: number): number => {
  let a = angle
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

// Roda um vetor (x, z) por `a` rad no mesmo sentido do yaw = atan2(x, z)
export const rotateY = (x: number, z: number, a: number) => {
  const c = Math.cos(a)
  const sn = Math.sin(a)
  return {x: x * c + z * sn, z: -x * sn + z * c}
}

export const lerpAngle = (current: number, target: number, alpha: number): number =>
  current + normalizeAngle(target - current) * alpha

export const clamp = (v: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, v))

// Ângulo (rad) entre duas orientações (quaterniões)
export const quatAngularDistRad = (a: Quat4, b: Quat4): number => {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)
  return 2 * Math.acos(clamp(dot, 0, 1))
}

// Direção horizontal estável mesmo com o telemóvel muito inclinado para baixo
// (a ler um QR code) ou para cima: passa a usar o "topo" do ecrã (up3D).
export const extractStableHorizonForward = (fwd3D: Vec3, up3D: Vec3): Vec2 => {
  const fhLen = Math.hypot(fwd3D.x, fwd3D.z)
  if (Math.abs(fwd3D.y) < 0.72 && fhLen > 0.15) {
    return {x: fwd3D.x / fhLen, z: fwd3D.z / fhLen}
  }
  const upSign = fwd3D.y <= 0 ? 1 : -1
  const uhx = up3D.x * upSign
  const uhz = up3D.z * upSign
  const uhLen = Math.hypot(uhx, uhz)
  if (uhLen > 0.15) {
    return {x: uhx / uhLen, z: uhz / uhLen}
  }
  if (fhLen > 1e-4) {
    return {x: fwd3D.x / fhLen, z: fwd3D.z / fhLen}
  }
  return {x: 0, z: -1}
}
