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
