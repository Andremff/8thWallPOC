import {clamp, extractStableHorizonForward, normalizeAngle, quatAngularDistRad, rotateY} from './matematica'
import type {CalibrationRequest, PendingStep, Quat4, RawCameraPose, SmoothedPose, StepPhase, Vec2} from './tipos'
import {onTrackingStatus} from './tracking'

// -----------------------------------------------------------------------------
// Motor de posicionamento (versão do Diogo): SLAM + passos (PDR)
// -----------------------------------------------------------------------------
// - compensação do braço (a câmara está ~32 cm à frente do corpo)
// - zona morta radial de 18 cm (rodar no sítio / mão a tremer não move)
// - escala do SLAM calibrada com os passos reais
// - saltos de relocalização absorvidos
// - deteção de abanões e rotações rápidas (não contam como passos)
// - passos (PDR) só quando o SLAM está parado ou limitado

// Kinematic & Sensor Constants
const ARM_LEVER_M = 0.32 // camera offset ahead of torso pivot while holding phone in AR
const STATIONARY_DEADBAND_M = 0.18 // 2D radial deadband preventing turn-in-place & hand-sway drift
const START_SETTLE_MS = 900
const START_LOCK_MAX_MS = 8000
const POS_DEADZONE_M = 0.01

// SLAM Continuity + Scale + Teleport Protection
const SLAM_INITIAL_SCALE = 0.4 // balanced conservative indoor responsive starting scale
const SLAM_MIN_SCALE = 0.16
const SLAM_MAX_SCALE = 1.1
const SLAM_UNCALIBRATED_SPEED_MPS = 0.82 // prevents 2m leaps before initial step calibration
const SLAM_MAX_SPEED_MPS = 1.05
const SLAM_TELEPORT_JUMP_M = 0.85 // single-frame discrete relocalization jump (never triggered by fast walk)
const SLAM_TELEPORT_VEL_MPS = 16.0 // explosive velocity guard paired with >0.38m spatial floor
const SLAM_RECOVERY_FRAMES = 5
const SLAM_STAGNATED_VEL_MPS = 0.1

// 3D Rotation Protection + Step Detector (PDR)
const GRAVITY = 9.81
const GRAVITY_ALPHA_FAST = 0.14
const STEP_FILTER_ALPHA = 0.4
const STEP_DEFAULT_THRESHOLD = 0.24
const STEP_MIN_THRESHOLD = 0.21
const STEP_MAX_THRESHOLD = 0.72
const STEP_NEGATIVE_THRESHOLD = -0.13
const STEP_PEAK_TO_VALLEY_MIN = 0.36
const STEP_MIN_DURATION_MS = 115
const STEP_MAX_DURATION_MS = 680
const STEP_MIN_INTERVAL_MS = 350
const STEP_QUEUE_EXPIRY_MS = 1300
const STEP_GLIDE_SPEED_MPS = 0.88

const ROT_LOCK_STEP_DPS = 65 // sustained 3D turn speed above this suppresses steps
const ROT_COOLDOWN_MS = 400
const SHAKE_MAGNITUDE_LIMIT = 2.2
const SHAKE_WINDOW_MS = 600
const SHAKE_DIRECTION_CHANGES = 3
const SHAKE_COOLDOWN_MS = 1100

const MAX_WALK_HEADING_RATE_RAD = (105 * Math.PI) / 180
const MAX_SMOOTH_DIR_RATE_RAD = (340 * Math.PI) / 180

export interface PositioningStepInput {
  rawPose: RawCameraPose
  now: number
  dt: number
  qrAlinharDirecao: boolean
  modoPassos: boolean
  comprimentoPasso: number
  sensibilidadePasso: number
  suavizacao: number
  offsetRotacaoSeta: number
  targetX: number
  targetZ: number
  keyMoveX: number
  keyMoveZ: number
  hasKeyInput: boolean
  frozenByUi: boolean
}

export class PositioningEngine {
  startPos: {x: number; y: number; z: number} | null = null
  startOffset: Vec2 = {x: 0, z: 0}
  startOffsetY = 0
  startOffsetYLocked = false
  startLocked = false
  startTickAt = 0
  trackingEverNormal = false
  trackingLimited = false
  trackingReason = ''

  navYawFix = 0
  pendingCalib: CalibrationRequest | null = null

  // Map-frame coordinates
  camMapPos: Vec2 = {x: 0, z: 0}
  bodySlamPos: Vec2 = {x: 0, z: 0} // body center from SLAM before teleport-absorber
  slamAnchor: Vec2 = {x: 0, z: 0} // radial deadband center in body-SLAM coords
  slamJumpOffset: Vec2 = {x: 0, z: 0} // absorbs discrete SLAM relocalization teleports
  slamScale = SLAM_INITIAL_SCALE
  slamScaleOffset: Vec2 = {x: 0, z: 0} // accumulates (slamScale - 1) * rawMove
  slamMovedInStepWindow = 0
  lastScaleStepCount = 0
  lastScaleStepAt = 0
  calibratedSteps = 0
  lastActiveSlamAt = 0 // last timestamp when healthy visual SLAM moved meaningfully (>0.25 m/s)
  navPos: Vec2 = {x: 0, z: 0} // final fused indoor position (SLAM + PDR correction)
  pdrCorr: Vec2 = {x: 0, z: 0} // integrated PDR-only delta when SLAM was stalled/limited

  lastBodySlamRaw: Vec2 | null = null
  slamRecovering = false
  slamStableFrames = 0
  slamSpeedEma = 0

  // Smoothed 3D rotation rate from camera quaternion + IMU gyro
  lastCamQuat: Quat4 | null = null
  curRotRateDps = 0
  rotRateEmaDps = 0
  lastFastRotAt = 0

  // Smooth display pose
  smoothReady = false
  smoothReadyAt = 0
  smoothPos = {x: 0, y: 0, z: 0}
  smoothDir: Vec2 = {x: 0, z: -1}
  displayPos = {x: 0, y: 0, z: 0}
  camRealPos = {x: 0, y: 1.4, z: 0}
  yawSpikeFrames = 0

  // Pedestrian walking heading & step detector
  pdrHeadingX = 0
  pdrHeadingZ = -1
  pdrHeadingInit = false

  stepModeActive = false
  stepLength = 0.65
  stepThreshold = STEP_DEFAULT_THRESHOLD
  hasLinearAcc = false
  gravEst: {x: number; y: number; z: number} | null = null
  gravMagBaseline = GRAVITY
  stepFiltered = 0
  motionMagnitudeFiltered = 0
  stepPhase: StepPhase = 'waiting'
  stepPeak = 0
  stepPeakAt = 0
  stepValley = 0
  lastMotionSign = 0
  motionDirectionChanges = 0
  shakeWindowStartedAt = 0
  shakeScore = 0
  shakeUntil = 0
  lastStepAt = 0
  lastMotionSampleAt = 0
  wasUnstepped = false
  stepCount = 0
  pendingStepQueue: PendingStep[] = []
  recentStepTimes: number[] = []

  initReady = false

  reset() {
    this.startPos = null
    this.startOffset = {x: 0, z: 0}
    this.startOffsetY = 0
    this.startOffsetYLocked = false
    this.startLocked = false
    this.startTickAt = 0
    this.trackingEverNormal = false
    this.trackingLimited = false
    this.trackingReason = ''

    this.navYawFix = 0
    this.pendingCalib = null

    this.camMapPos = {x: 0, z: 0}
    this.bodySlamPos = {x: 0, z: 0}
    this.slamAnchor = {x: 0, z: 0}
    this.slamJumpOffset = {x: 0, z: 0}
    this.slamScale = SLAM_INITIAL_SCALE
    this.slamScaleOffset = {x: 0, z: 0}
    this.slamMovedInStepWindow = 0
    this.lastScaleStepCount = 0
    this.lastScaleStepAt = 0
    this.calibratedSteps = 0
    this.lastActiveSlamAt = 0
    this.navPos = {x: 0, z: 0}
    this.pdrCorr = {x: 0, z: 0}

    this.lastBodySlamRaw = null
    this.slamRecovering = false
    this.slamStableFrames = 0
    this.slamSpeedEma = 0

    this.lastCamQuat = null
    this.curRotRateDps = 0
    this.rotRateEmaDps = 0
    this.lastFastRotAt = 0

    this.smoothReady = false
    this.smoothReadyAt = 0
    this.smoothPos = {x: 0, y: 0, z: 0}
    this.smoothDir = {x: 0, z: -1}
    this.displayPos = {x: 0, y: 0, z: 0}
    this.camRealPos = {x: 0, y: 1.4, z: 0}
    this.yawSpikeFrames = 0

    this.pdrHeadingX = 0
    this.pdrHeadingZ = -1
    this.pdrHeadingInit = false

    this.stepModeActive = false
    this.stepLength = 0.65
    this.stepThreshold = STEP_DEFAULT_THRESHOLD
    this.hasLinearAcc = false
    this.gravEst = null
    this.gravMagBaseline = GRAVITY
    this.lastStepAt = 0
    this.lastMotionSampleAt = 0
    this.wasUnstepped = false
    this.stepCount = 0
    this.initReady = false
    this.resetStepDetector()
  }

  resetStepDetector() {
    this.stepPhase = 'waiting'
    this.stepPeak = 0
    this.stepPeakAt = 0
    this.stepValley = 0
    this.stepFiltered = 0
    this.motionMagnitudeFiltered = 0
    this.lastMotionSign = 0
    this.motionDirectionChanges = 0
    this.shakeWindowStartedAt = 0
    this.shakeScore = 0
    this.shakeUntil = 0
    this.pendingStepQueue = []
    this.recentStepTimes = []
  }

  onTrackingStatus(statusUpper: string, reasonUpper: string) {
    const isLimited = statusUpper === 'LIMITED'
    if (isLimited) {
      this.slamStableFrames = 0
      if (this.startLocked && this.smoothReady) {
        this.slamRecovering = true
      }
    }
    if (statusUpper === 'NORMAL') {
      this.trackingEverNormal = true
    }
    this.trackingLimited = isLimited
    this.trackingReason = reasonUpper
  }

  /**
   * Processes one accelerometer sample (from `devicemotion` or synthetic simulation).
   * Returns true if a valid step was enqueued.
   */
  ingestMotionSample(sample: {
    axInclG: number
    ayInclG: number
    azInclG: number
    axLin?: number | null
    ayLin?: number | null
    azLin?: number | null
    rotAlphaDps?: number | null
    rotBetaDps?: number | null
    rotGammaDps?: number | null
    now: number
    blockedByUi: boolean
  }): boolean {
    const {now} = sample
    this.lastMotionSampleAt = now

    if (
      sample.rotAlphaDps != null &&
      sample.rotBetaDps != null &&
      sample.rotGammaDps != null
    ) {
      const rotMag = Math.hypot(sample.rotAlphaDps, sample.rotBetaDps, sample.rotGammaDps)
      if (Number.isFinite(rotMag)) {
        this.rotRateEmaDps += (rotMag - this.rotRateEmaDps) * 0.25
        if (this.rotRateEmaDps > ROT_LOCK_STEP_DPS && rotMag > ROT_LOCK_STEP_DPS) {
          this.lastFastRotAt = now
          this.stepPhase = 'waiting'
          this.stepPeak = 0
        }
      }
    }

    const isRotatingNow =
      this.rotRateEmaDps > ROT_LOCK_STEP_DPS || now - this.lastFastRotAt < ROT_COOLDOWN_MS

    // Compute rotation-invariant vertical bounce from acceleration norm so tilting or
    // twisting the phone never leaks gravity-estimation lag as fake steps.
    const rawMag = Math.hypot(sample.axInclG, sample.ayInclG, sample.azInclG)
    if (!Number.isFinite(rawMag) || rawMag < 0.5) return false

    if (!this.gravEst) {
      this.gravEst = {x: sample.axInclG, y: sample.ayInclG, z: sample.azInclG}
      this.gravMagBaseline = rawMag
      return false
    }

    // Track sensor calibration magnitude slowly (only when stationary/steady)
    if (Math.abs(rawMag - this.gravMagBaseline) < 1.2 && !isRotatingNow) {
      this.gravMagBaseline += (rawMag - this.gravMagBaseline) * 0.02
    }

    const g = this.gravEst
    const gAlpha = isRotatingNow ? 0.28 : GRAVITY_ALPHA_FAST
    g.x += (sample.axInclG - g.x) * gAlpha
    g.y += (sample.ayInclG - g.y) * gAlpha
    g.z += (sample.azInclG - g.z) * gAlpha

    const hasValidLin =
      sample.axLin != null &&
      sample.ayLin != null &&
      sample.azLin != null &&
      Number.isFinite(sample.axLin)

    if (hasValidLin && Math.hypot(sample.axLin!, sample.ayLin!, sample.azLin!) > 0.002) {
      this.hasLinearAcc = true
    }

    const linX = this.hasLinearAcc && hasValidLin ? sample.axLin! : sample.axInclG - g.x
    const linY = this.hasLinearAcc && hasValidLin ? sample.ayLin! : sample.ayInclG - g.y
    const linZ = this.hasLinearAcc && hasValidLin ? sample.azLin! : sample.azInclG - g.z

    if (sample.blockedByUi) {
      this.stepPhase = 'waiting'
      this.stepPeak = 0
      return false
    }

    const vertical = rawMag - this.gravMagBaseline
    const magnitude = Math.hypot(linX, linY, linZ)

    this.stepFiltered += (vertical - this.stepFiltered) * STEP_FILTER_ALPHA
    this.motionMagnitudeFiltered += (magnitude - this.motionMagnitudeFiltered) * 0.25

    const f = this.stepFiltered
    const sign = Math.sign(f)
    if (!this.shakeWindowStartedAt) {
      this.shakeWindowStartedAt = now
    }
    if (
      sign !== 0 &&
      this.lastMotionSign !== 0 &&
      sign !== this.lastMotionSign &&
      Math.abs(f) > 0.22
    ) {
      this.motionDirectionChanges++
    }
    if (sign !== 0) {
      this.lastMotionSign = sign
    }
    if (now - this.shakeWindowStartedAt >= SHAKE_WINDOW_MS) {
      const shaking = this.motionDirectionChanges >= SHAKE_DIRECTION_CHANGES
      this.shakeScore = shaking ? 1 : 0
      if (shaking) {
        this.shakeUntil = now + SHAKE_COOLDOWN_MS
        this.pendingStepQueue = []
        this.recentStepTimes = []
      }
      this.motionDirectionChanges = 0
      this.shakeWindowStartedAt = now
    }

    if (
      this.motionMagnitudeFiltered > SHAKE_MAGNITUDE_LIMIT ||
      this.shakeScore > 0 ||
      now < this.shakeUntil ||
      isRotatingNow
    ) {
      this.stepPhase = 'waiting'
      this.stepPeak = 0
      if (this.motionMagnitudeFiltered > SHAKE_MAGNITUDE_LIMIT || now < this.shakeUntil) {
        this.pendingStepQueue = []
      }
      return false
    }

    const posThreshold = clamp(
      this.stepThreshold || STEP_DEFAULT_THRESHOLD,
      STEP_MIN_THRESHOLD,
      STEP_MAX_THRESHOLD
    )

    if (
      this.stepPhase === 'waiting' &&
      f >= posThreshold &&
      now - this.lastStepAt >= STEP_MIN_INTERVAL_MS
    ) {
      this.stepPhase = 'positivePeak'
      this.stepPeak = f
      this.stepPeakAt = now
      this.stepValley = f
      return false
    }

    if (this.stepPhase !== 'positivePeak') return false

    this.stepPeak = Math.max(this.stepPeak, f)
    this.stepValley = Math.min(this.stepValley, f)

    const duration = now - this.stepPeakAt
    if (duration > STEP_MAX_DURATION_MS) {
      this.stepPhase = 'waiting'
      this.stepPeak = 0
      return false
    }

    if (f <= STEP_NEGATIVE_THRESHOLD && duration >= STEP_MIN_DURATION_MS) {
      const peakToValley = this.stepPeak - this.stepValley
      const requiredAmp = Math.max(STEP_PEAK_TO_VALLEY_MIN, posThreshold * 1.25)

      this.stepPhase = 'waiting'
      this.stepPeak = 0

      if (peakToValley >= requiredAmp) {
        this.lastStepAt = now
        this.stepCount += 1

        this.recentStepTimes.push(now)
        while (this.recentStepTimes.length > 0 && now - this.recentStepTimes[0] > 1600) {
          this.recentStepTimes.shift()
        }

        const hx = this.pdrHeadingInit ? this.pdrHeadingX : this.smoothDir.x
        const hz = this.pdrHeadingInit ? this.pdrHeadingZ : this.smoothDir.z
        const len = clamp(this.stepLength || 0.65, 0.45, 0.95)

        this.pendingStepQueue.push({
          headingX: hx,
          headingZ: hz,
          remaining: len,
          detectedAt: now,
        })
        if (this.pendingStepQueue.length > 3) {
          this.pendingStepQueue.shift()
        }
        return true
      }
    }

    return false
  }

  private pruneExpiredSteps(now: number) {
    while (
      this.pendingStepQueue.length > 0 &&
      now - this.pendingStepQueue[0].detectedAt > STEP_QUEUE_EXPIRY_MS
    ) {
      this.pendingStepQueue.shift()
    }
  }

  private consumeStepQueueDistance(dist: number): number {
    let left = dist
    let consumed = 0
    while (left > 1e-4 && this.pendingStepQueue.length > 0) {
      const step = this.pendingStepQueue[0]
      const used = Math.min(step.remaining, left)
      step.remaining -= used
      left -= used
      consumed += used
      if (step.remaining <= 1e-3) {
        this.pendingStepQueue.shift()
      }
    }
    return consumed
  }

  step(input: PositioningStepInput): SmoothedPose {
    const {rawPose, now, dt} = input
    const safeDt = Math.min(0.1, Math.max(0.001, dt))

    this.stepLength = clamp(input.comprimentoPasso > 0 ? input.comprimentoPasso : 0.65, 0.45, 0.95)
    this.stepThreshold =
      input.sensibilidadePasso > 0 ? input.sensibilidadePasso : STEP_DEFAULT_THRESHOLD
    this.camRealPos = {x: rawPose.camX, y: rawPose.camY, z: rawPose.camZ}

    // Smoothed 3D angular velocity from camera quaternion delta (resists 1-frame hand jitter)
    if (this.lastCamQuat) {
      const angRad = quatAngularDistRad(this.lastCamQuat, rawPose.quat)
      this.curRotRateDps = ((angRad * 180) / Math.PI) / safeDt
    } else {
      this.curRotRateDps = 0
    }
    this.lastCamQuat = {...rawPose.quat}
    const rotEmaAlpha = 1 - Math.exp(-safeDt / 0.14)
    this.rotRateEmaDps += (this.curRotRateDps - this.rotRateEmaDps) * rotEmaAlpha
    if (this.rotRateEmaDps > ROT_LOCK_STEP_DPS && this.curRotRateDps > ROT_LOCK_STEP_DPS) {
      this.lastFastRotAt = now
    }

    const stableHoriz = extractStableHorizonForward(rawPose.fwd3D, rawPose.up3D)

    // 1. Calibration by QR / Image Target
    if (this.pendingCalib) {
      const c = this.pendingCalib
      this.pendingCalib = null
      if (c.yaw != null && input.qrAlinharDirecao !== false) {
        this.navYawFix = normalizeAngle(c.yaw - Math.atan2(stableHoriz.x, stableHoriz.z))
      }
      const rotCam = rotateY(rawPose.camX, rawPose.camZ, this.navYawFix)
      const mapHoriz = rotateY(stableHoriz.x, stableHoriz.z, this.navYawFix)
      // Align body center with station point `c` (so lens is ARM_LEVER ahead or at QR)
      const bodyInitX = rotCam.x - mapHoriz.x * ARM_LEVER_M
      const bodyInitZ = rotCam.z - mapHoriz.z * ARM_LEVER_M
      this.startOffset = {x: c.x - bodyInitX, z: c.z - bodyInitZ}
      this.startOffsetY = (this.startPos?.y ?? 1.38) - rawPose.camY
      this.startOffsetYLocked = true
      this.startLocked = true
      this.initReady = true

      this.bodySlamPos = {x: c.x, z: c.z}
      this.slamAnchor = {x: c.x, z: c.z}
      this.slamJumpOffset = {x: 0, z: 0}
      this.slamScaleOffset = {x: 0, z: 0}
      this.slamMovedInStepWindow = 0
      this.lastScaleStepCount = this.stepCount
      this.lastScaleStepAt = 0
      this.calibratedSteps = 0
      this.lastActiveSlamAt = 0
      this.pdrCorr = {x: 0, z: 0}
      this.navPos = {x: c.x, z: c.z}
      this.lastBodySlamRaw = {x: c.x, z: c.z}
      this.slamStableFrames = SLAM_RECOVERY_FRAMES
      this.slamRecovering = false
      this.slamSpeedEma = 0
      this.pdrHeadingInit = false
      this.smoothReady = false
      this.yawSpikeFrames = 0
      this.resetStepDetector()

      console.log(
        '[navegacao-ar] calibrado em',
        c.label,
        c.x.toFixed(2),
        c.z.toFixed(2),
        'rumo',
        `${((this.navYawFix * 180) / Math.PI).toFixed(1)}°`
      )
    }

    if (!this.startTickAt) this.startTickAt = now
    if (this.startPos && !this.startLocked) {
      const rot0 = rotateY(rawPose.camX, rawPose.camZ, this.navYawFix)
      const mapHoriz0 = rotateY(stableHoriz.x, stableHoriz.z, this.navYawFix)
      const body0X = rot0.x - mapHoriz0.x * ARM_LEVER_M
      const body0Z = rot0.z - mapHoriz0.z * ARM_LEVER_M
      this.startOffset = {x: this.startPos.x - body0X, z: this.startPos.z - body0Z}
      this.startOffsetY = this.startPos.y - rawPose.camY

      const settled = now - this.startTickAt >= START_SETTLE_MS
      if (
        !input.frozenByUi &&
        (input.hasKeyInput ||
          (settled && (this.trackingEverNormal || now - this.startTickAt >= START_LOCK_MAX_MS)))
      ) {
        this.startLocked = true
        this.startOffsetYLocked = true
        console.log(
          '[navegacao-ar] alinhado ao ponto de partida; offset',
          this.startOffset.x.toFixed(2),
          this.startOffset.z.toFixed(2)
        )
      }
    } else if (!this.startOffsetYLocked) {
      this.startOffsetY = (this.startPos?.y ?? 1.38) - rawPose.camY
      this.startOffsetYLocked = true
    }

    // 2. Transform camera pose & body-pivot pose into map frame
    const rotCam = rotateY(rawPose.camX, rawPose.camZ, this.navYawFix)
    this.camMapPos = {x: rotCam.x + this.startOffset.x, z: rotCam.z + this.startOffset.z}

    const mapHoriz = rotateY(stableHoriz.x, stableHoriz.z, this.navYawFix)
    const rawFx = mapHoriz.x
    const rawFz = mapHoriz.z
    const curCamYaw = Math.atan2(rawFx, rawFz)

    // Subtract hand-held arm radius along stable horizon forward so spinning in place keeps torso stationary
    this.bodySlamPos = {
      x: this.camMapPos.x - rawFx * ARM_LEVER_M,
      z: this.camMapPos.z - rawFz * ARM_LEVER_M,
    }

    // Update smooth pedestrian heading only when not shaking or spinning rapidly
    if (!this.pdrHeadingInit) {
      this.pdrHeadingX = rawFx
      this.pdrHeadingZ = rawFz
      this.pdrHeadingInit = true
    } else if (now >= this.shakeUntil && this.rotRateEmaDps < ROT_LOCK_STEP_DPS) {
      const currentHeading = Math.atan2(this.pdrHeadingX, this.pdrHeadingZ)
      const maxChange = MAX_WALK_HEADING_RATE_RAD * safeDt
      const headingError = normalizeAngle(curCamYaw - currentHeading)
      const nextHeading = currentHeading + clamp(headingError, -maxChange, maxChange)
      this.pdrHeadingX = Math.sin(nextHeading)
      this.pdrHeadingZ = Math.cos(nextHeading)
    }

    if (!this.initReady || !this.lastBodySlamRaw) {
      this.lastBodySlamRaw = {...this.bodySlamPos}
      this.slamAnchor = {...this.bodySlamPos}
      this.slamJumpOffset = {x: 0, z: 0}
      this.slamScaleOffset = {x: 0, z: 0}
      this.slamMovedInStepWindow = 0
      this.lastScaleStepCount = this.stepCount
      this.lastScaleStepAt = 0
      this.calibratedSteps = 0
      this.lastActiveSlamAt = 0
      this.pdrCorr = {x: 0, z: 0}
      this.navPos = {...this.bodySlamPos}
      this.slamStableFrames = SLAM_RECOVERY_FRAMES
      this.slamRecovering = false
      this.slamSpeedEma = 0
      this.initReady = true
    }

    // 3. Teleport absorption + 2D spatial deadband + Step-calibrated SLAM scale + PDR fallback
    const dBodyX = this.bodySlamPos.x - this.lastBodySlamRaw.x
    const dBodyZ = this.bodySlamPos.z - this.lastBodySlamRaw.z
    const rawDelta = Math.hypot(dBodyX, dBodyZ)
    this.lastBodySlamRaw = {...this.bodySlamPos}

    // Only reject truly impossible instantaneous teleports (> 0.85m/frame or > 16 m/s over > 0.38m).
    // Continuous or 4x over-scaled walking deltas never trigger `isTeleport` or get locked into `slamRecovering`.
    const isTeleport =
      !input.hasKeyInput &&
      (rawDelta > SLAM_TELEPORT_JUMP_M ||
        (rawDelta > 0.38 && safeDt > 0.004 && rawDelta / safeDt > SLAM_TELEPORT_VEL_MPS))

    if (isTeleport) {
      this.slamJumpOffset.x -= dBodyX
      this.slamJumpOffset.z -= dBodyZ
      this.slamStableFrames = 0
      if (this.startLocked && this.smoothReady) {
        this.slamRecovering = true
      }
    } else if (this.trackingLimited && this.trackingReason === 'RELOCALIZING') {
      this.slamJumpOffset.x -= dBodyX
      this.slamJumpOffset.z -= dBodyZ
      this.slamStableFrames = 0
      this.slamRecovering = true
    } else {
      this.slamStableFrames = Math.min(60, this.slamStableFrames + 1)
      if (this.slamRecovering && this.slamStableFrames >= SLAM_RECOVERY_FRAMES) {
        this.slamRecovering = false
      }
    }

    this.pruneExpiredSteps(now)

    const targetBodyWorldX = this.bodySlamPos.x + this.slamJumpOffset.x
    const targetBodyWorldZ = this.bodySlamPos.z + this.slamJumpOffset.z

    if (input.frozenByUi) {
      this.pendingStepQueue = []
      this.slamSpeedEma = 0
      this.slamMovedInStepWindow = 0
      this.lastScaleStepCount = this.stepCount
      this.slamAnchor = {x: targetBodyWorldX, z: targetBodyWorldZ}
    } else if (input.hasKeyInput) {
      this.slamAnchor.x += input.keyMoveX
      this.slamAnchor.z += input.keyMoveZ
      this.slamJumpOffset = {x: 0, z: 0}
      this.navPos = {
        x: targetBodyWorldX + this.slamScaleOffset.x + this.pdrCorr.x,
        z: targetBodyWorldZ + this.slamScaleOffset.z + this.pdrCorr.z,
      }
    } else {
      const slamHealthy = !isTeleport && !(this.trackingLimited && this.trackingReason === 'RELOCALIZING')

      // Calibrate SLAM world scale against real human steps (~0.65m/step) when walking cleanly
      // (skipping sharp turns or shake bursts so arm arcs do not skew distance scale).
      if (input.modoPassos && this.stepCount > this.lastScaleStepCount) {
        const stepsAdded = this.stepCount - this.lastScaleStepCount
        this.lastScaleStepCount = this.stepCount
        if (
          !this.wasUnstepped &&
          this.lastScaleStepAt > 0 &&
          now - this.lastScaleStepAt <= 2200 &&
          this.slamMovedInStepWindow >= 0.22 &&
          this.rotRateEmaDps < 38
        ) {
          const expectedDist = clamp(stepsAdded * this.stepLength, 0.45, 2.2)
          const targetScale = clamp(
            expectedDist / this.slamMovedInStepWindow,
            SLAM_MIN_SCALE,
            SLAM_MAX_SCALE
          )
          this.slamScale += (targetScale - this.slamScale) * 0.42
          this.calibratedSteps += stepsAdded
        }
        this.slamMovedInStepWindow = 0
        this.lastScaleStepAt = now
      } else if (this.lastScaleStepAt > 0 && now - this.lastScaleStepAt > 2400) {
        this.slamMovedInStepWindow = 0
      }

      // Symmetric 2D radial deadband around `slamAnchor`: sub-18cm turn-in-place sway
      // or hand jitter inside the circle integrates 0 drift while real steps track immediately.
      let appliedSlamDist = 0
      const activelyShaking =
        now < this.shakeUntil || this.motionMagnitudeFiltered > SHAKE_MAGNITUDE_LIMIT
      // When motion sensors are active and no footstep has occurred in the last 1.9s,
      // stretching the arm out (even if `responsive` SLAM exaggerates it to 2m) must not walk meters.
      const unsteppedArmGuard =
        input.modoPassos &&
        this.lastMotionSampleAt > 0 &&
        (this.lastStepAt === 0 || now - this.lastStepAt > 1900)

      if (activelyShaking) {
        this.pendingStepQueue = []
      } else if (unsteppedArmGuard) {
        this.wasUnstepped = true
      } else if (slamHealthy) {
        let curTargetX = targetBodyWorldX
        let curTargetZ = targetBodyWorldZ
        if (this.wasUnstepped) {
          this.wasUnstepped = false
          const bx = curTargetX - this.slamAnchor.x
          const bz = curTargetZ - this.slamAnchor.z
          const bDist = Math.hypot(bx, bz)
          if (bDist > 0.2) {
            const trim = bDist - 0.2
            this.slamJumpOffset.x -= (bx / bDist) * trim
            this.slamJumpOffset.z -= (bz / bDist) * trim
            curTargetX = this.bodySlamPos.x + this.slamJumpOffset.x
            curTargetZ = this.bodySlamPos.z + this.slamJumpOffset.z
          }
        }
        const offX = curTargetX - this.slamAnchor.x
        const offZ = curTargetZ - this.slamAnchor.z
        const offDist = Math.hypot(offX, offZ)

        if (offDist > 0.06 && this.pendingStepQueue.length > 0) {
          const st0 = this.pendingStepQueue[0]
          if (offX * st0.headingX + offZ * st0.headingZ < -0.05) {
            this.pendingStepQueue = []
          }
        }

        if (offDist > STATIONARY_DEADBAND_M) {
          const rawAdvance = offDist - STATIONARY_DEADBAND_M
          const speedCap =
            this.calibratedSteps < 2 ? SLAM_UNCALIBRATED_SPEED_MPS : SLAM_MAX_SPEED_MPS
          const dirX = offX / offDist
          const dirZ = offZ / offDist
          this.slamAnchor.x += dirX * rawAdvance
          this.slamAnchor.z += dirZ * rawAdvance

          const scaledAdvance = Math.min(rawAdvance * this.slamScale, speedCap * safeDt)
          this.slamScaleOffset.x += dirX * (scaledAdvance - rawAdvance)
          this.slamScaleOffset.z += dirZ * (scaledAdvance - rawAdvance)

          if (this.lastScaleStepAt > 0 && now - this.lastScaleStepAt <= 2200) {
            this.slamMovedInStepWindow += rawAdvance
          }

          appliedSlamDist = scaledAdvance
          if (this.pendingStepQueue.length > 0) {
            this.consumeStepQueueDistance(appliedSlamDist)
          }
        }
      }

      const instVel = slamHealthy ? appliedSlamDist / safeDt : 0
      if (!this.trackingLimited && instVel > 0.25) {
        this.lastActiveSlamAt = now
      }
      const velAlpha = 1 - Math.exp(-7 * safeDt)
      this.slamSpeedEma += (instVel - this.slamSpeedEma) * velAlpha

      // PDR fallback: engages immediately under LIMITED tracking, or under NORMAL tracking
      // only when SLAM has remained genuinely stagnant across a full step expiry window.
      if (
        input.modoPassos &&
        !activelyShaking &&
        this.pendingStepQueue.length > 0 &&
        this.rotRateEmaDps < ROT_LOCK_STEP_DPS &&
        now - this.lastFastRotAt >= ROT_COOLDOWN_MS
      ) {
        while (this.recentStepTimes.length > 0 && now - this.recentStepTimes[0] > 1600) {
          this.recentStepTimes.shift()
        }
        // Require at least 2 consecutive rhythmic steps in 1.6s so a single wrist bump/shake never moves meters
        const confirmedCadence = this.recentStepTimes.length >= 2
        const slamStagnated =
          this.trackingLimited ||
          (this.slamSpeedEma < SLAM_STAGNATED_VEL_MPS &&
            (this.lastActiveSlamAt === 0 || now - this.lastActiveSlamAt >= STEP_QUEUE_EXPIRY_MS))
        if (confirmedCadence && slamStagnated) {
          const boost = 1 + (this.pendingStepQueue.length - 1) * 0.25
          let budget = Math.max(0, STEP_GLIDE_SPEED_MPS * boost * safeDt - appliedSlamDist)
          while (budget > 1e-4 && this.pendingStepQueue.length > 0) {
            const st = this.pendingStepQueue[0]
            const use = Math.min(st.remaining, budget)
            this.pdrCorr.x += st.headingX * use
            this.pdrCorr.z += st.headingZ * use
            st.remaining -= use
            budget -= use
            if (st.remaining <= 1e-3) {
              this.pendingStepQueue.shift()
            }
          }
        }
      }

      this.navPos = {
        x: this.slamAnchor.x + this.slamScaleOffset.x + this.pdrCorr.x,
        z: this.slamAnchor.z + this.slamScaleOffset.z + this.pdrCorr.z,
      }
    }

    // 4. Smooth exponential filtering for minimap & UI
    const smoothSpeed = Math.max(1, input.suavizacao || 6)
    const posAlpha = 1 - Math.exp(-smoothSpeed * safeDt)
    const rotAlpha = 1 - Math.exp(-(smoothSpeed * 1.25) * safeDt)

    const fltX = this.navPos.x
    const fltY = rawPose.camY + this.startOffsetY
    const fltZ = this.navPos.z

    if (!this.smoothReady) {
      this.smoothPos = {x: fltX, y: fltY, z: fltZ}
      this.smoothDir = {x: rawFx, z: rawFz}
      this.smoothReady = true
      this.smoothReadyAt = now
    } else {
      const moveDelta = Math.hypot(fltX - this.smoothPos.x, fltZ - this.smoothPos.z)
      if (moveDelta > POS_DEADZONE_M) {
        this.smoothPos.x += (fltX - this.smoothPos.x) * posAlpha
        this.smoothPos.z += (fltZ - this.smoothPos.z) * posAlpha
      }
      this.smoothPos.y += (fltY - this.smoothPos.y) * (posAlpha * 0.4)

      const curYaw = Math.atan2(this.smoothDir.x, this.smoothDir.z)
      const diffYaw = normalizeAngle(curCamYaw - curYaw)
      const absJump = Math.abs(diffYaw)
      const settling = now - this.smoothReadyAt < START_SETTLE_MS

      let newYaw = curYaw
      if (settling) {
        newYaw = curCamYaw
        this.yawSpikeFrames = 0
      } else if (absJump > Math.PI * 0.75 && this.yawSpikeFrames < 3) {
        this.yawSpikeFrames += 1
        newYaw = curYaw
      } else {
        this.yawSpikeFrames = 0
        const maxStep = MAX_SMOOTH_DIR_RATE_RAD * safeDt
        newYaw = normalizeAngle(curYaw + clamp(diffYaw * rotAlpha, -maxStep, maxStep))
      }

      this.smoothDir.x = Math.sin(newYaw)
      this.smoothDir.z = Math.cos(newYaw)
      if (settling) {
        this.smoothPos = {x: fltX, y: fltY, z: fltZ}
      }
    }

    this.displayPos = {...this.smoothPos}

    return {
      camX: this.smoothPos.x,
      camY: this.smoothPos.y,
      camZ: this.smoothPos.z,
      camRealX: rawPose.camX,
      camRealY: rawPose.camY,
      camRealZ: rawPose.camZ,
      camRealFx: stableHoriz.x,
      camRealFz: stableHoriz.z,
      camFwd3D: rawPose.fwd3D,
      camUp3D: rawPose.up3D,
      fx: this.smoothDir.x,
      fz: this.smoothDir.z,
      posAlpha,
      rotAlpha,
    }
  }

  /**
   * Computes a static physical AR-world XZ anchor for a map target without referencing
   * `camRealPos` or `slamAnchor` deadband, so logos remain 100% rigid in AR space while the
   * user's hand moves (zero wobble/drift near targets).
   */
  getTargetArWorldXZ(targetMapX: number, targetMapZ: number): Vec2 {
    const corrX = this.slamJumpOffset.x + this.slamScaleOffset.x + this.pdrCorr.x
    const corrZ = this.slamJumpOffset.z + this.slamScaleOffset.z + this.pdrCorr.z
    return rotateY(
      targetMapX - this.startOffset.x - corrX,
      targetMapZ - this.startOffset.z - corrZ,
      -this.navYawFix
    )
  }
}

// Instância partilhada pelo componente, sensores, tracking e leitor de QR
export const positioning = new PositioningEngine()
