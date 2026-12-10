import type {ActiveStop, DirectionMode, NavGrid, QrStation, UrlProductPayload, WorldPoint} from './tipos'

export const keys: Record<string, boolean> = {}


export const state = {
  // Leitor de QR code (canvas de captura + jsQR)
  qrCanvas: null as HTMLCanvasElement | null,
  qrCtx: null as CanvasRenderingContext2D | null,
  jsQrLoadPromise: null as Promise<any> | null,
  qrCapturePending: false,
  qrCanvasReady: false,
  exitSpacingSync: null as (() => void) | null,

  renderer: null as any,
  originalRender: null as any,
  renderWrapper: null as any,
  renderingMinimap: false,

  miniCamera: null as any,
  rawCamPos: null as any,
  rawCamDir: null as any,

  // Estado suavizado para estabilidade AR
  smoothReady: false,
  smoothPos: {x: 0, y: 0, z: 0},
  smoothDir: {x: 0, z: -1},
  smoothArrowPos: {x: 0, y: 0, z: 0},
  smoothPitch: 0, // inclinação (para cima/baixo) suavizada da câmara, em rad
  smoothYaw: 0,
  smoothReadyAt: 0,
  displayPos: {x: 0, y: 0, z: 0}, // posição usada pelo minimapa
  trackingLimited: false,
  trackingReason: '',
  trackingWorld: null as any,
  trackingBannerEl: null as HTMLDivElement | null,

  // Modo contagem de passos
  stepModeActive: false, // passos ou híbrido (sensores de movimento ligados)
  hybridActive: false,
  // SLAM "contínuo" (sem saltos de relocalização) e histórico recente
  slamCont: {x: 0, z: 0},
  slamLastRaw: null as null | {x: number, z: number},
  slamHist: [] as {t: number, x: number, z: number}[],
  slamAnchor: {x: 0, z: 0}, // posição SLAM no último movimento aceite
  hybridLastStepAt: 0,
  hybridRejected: 0,
  stepListening: false,
  stepPermissionNeeded: false,
  stepFiltered: 0, // aceleração vertical filtrada (sem gravidade)
  stepArmed: true,
  stepThreshold: 0.6, // m/s² (sensibilidadePasso)
  gravEst: null as null | {x: number, y: number, z: number},
  lastStepAt: 0,
  pendingSteps: 0,
  stepCount: 0,
  pdrReady: false,
  pdrPos: {x: 0, z: 0},
  pdrLastCam: {x: 0, z: 0},
  stepInfoEl: null as HTMLDivElement | null,

  // Ponto de partida (posição da câmara no editor)
  startPos: null as null | {x: number, z: number},
  startOffset: {x: 0, z: 0},
  startLocked: false,
  startTickAt: 0,
  trackingEverNormal: false,

  // Transformação tracking -> mapa: nav = Rot(navYawFix) * tracking + startOffset.
  // navYawFix só muda com a leitura de um QR code (alinha a direção).
  navYawFix: 0,
  pendingCalib: null as null | {x: number, z: number, yaw: number | null, label: string},

  // Leitor de QR code + estações
  worldRef: null as any,
  qrStations: [] as QrStation[],
  qrDetector: null as any,
  qrScanTimer: 0 as any,
  qrScanBusy: false,
  scannerOpen: false,
  scannerAutoChecked: false,
  // Até ler o primeiro QR code no arranque, a navegação fica em espera
  awaitingStartCalib: false,
  scannerOverlayEl: null as HTMLDivElement | null,
  scannerStep1El: null as HTMLDivElement | null,
  scannerStep2El: null as HTMLDivElement | null,
  scannerQuickBtnsEl: null as HTMLDivElement | null,
  lastQrButtonsSig: '',
  qrBtnEl: null as HTMLButtonElement | null,
  toastEl: null as HTMLDivElement | null,
  toastTimer: 0 as any,
  stepPermBtnEl: null as HTMLButtonElement | null,
  smoothDist: -1,
  lastTickTime: 0,

  // Navegação e Pathfinding com Bloqueios
  navGrid: null as NavGrid | null,
  navGridVersion: 0,
  lastPathGridVersion: -1,

  // Otimização da ordem dos produtos
  optimizedKeyOrder: [] as string[],
  lastRawStopsSignature: '',
  routeOptimizedGridVersion: -1,
  forceReoptimizeAfterQR: false,
  userManuallySelectedStop: false,

  // Image targets (QR codes reconhecidos como imagem)
  imageTargetWorld: null as any,
  lastImageCalibAt: {} as Record<string, number>,
  lastGridBuildTime: 0,
  mapSeenAt: 0,
  pixelRatioCapAttempts: 0,
  pixelRatioCapGaveUp: false,
  lastPathCalcTime: 0,
  lastPathStopKey: '',
  currentWaypoints: [] as WorldPoint[],
  currentRouteDistance: 0,
  hiddenBlockerObjects: [] as any[],

  // Linha de rota no Minimapa 3D
  routeLineMesh: null as any,
  routeVisualDirty: true,
  routeVisualFrom: {x: Infinity, z: Infinity} as WorldPoint,
  routeLineGeo: null as any,
  routeLineMat: null as any,

  // Histerese de direção
  currentDirMode: '' as DirectionMode | '',
  lastDirLabel: '',

  mapEntity: 0 as any,
  mapObject: null as any,
  arrowEntity: 0 as any,
  arrowObject: null as any,
  blockersGroupEntity: 0 as any,
  minimapHeight: 12,

  // Paragens, check-ins e conclusão na saída
  urlItems: null as UrlProductPayload[] | null,
  urlBack: '', // link de regresso ao carrinho do site (#data -> urlBack)
  warnedUnmatched: new Set<string>(),
  backBtnEl: null as HTMLButtonElement | null,
  topBackBtnEl: null as HTMLButtonElement | null, // botão "voltar" persistente (topo esquerdo)

  // Botão "Validar e sair" (saltar para a saída) + confirmação
  exitSkipped: false, // o utilizador confirmou "Sim": o botão deixa de aparecer
  skipExitBtnEl: null as HTMLButtonElement | null,
  skipExitConfirmEl: null as HTMLDivElement | null,
  skipExitBtnShown: false,
  stops: [] as ActiveStop[],
  selectedStopIndex: 0,
  checkedInKeys: new Set<string>(),
  exitReached: false,
  lastStopsSignature: '',
  lastRenderedCardKey: '',

  listenersInstalled: false,

  // Elementos UI
  dirIconEl: null as HTMLDivElement | null,
  dirTextEl: null as HTMLDivElement | null,
  distTextEl: null as HTMLSpanElement | null,
  selectEl: null as HTMLSelectElement | null,
  cardImgEl: null as HTMLImageElement | null,
  cardImgFallbackEl: null as HTMLDivElement | null,
  cardBrandEl: null as HTMLDivElement | null,
  cardProductEl: null as HTMLDivElement | null,
  cardNextBtnEl: null as HTMLButtonElement | null,

  // Ticket verde de Check-in no produto
  checkinOverlayEl: null as HTMLDivElement | null,
  checkinProductEl: null as HTMLDivElement | null,
  checkinNextBtnEl: null as HTMLButtonElement | null,
  userPinEl: null as HTMLDivElement | null,
  checkinTimerBarEl: null as HTMLDivElement | null,
  checkinShownAt: 0,
  checkinStopEid: 0 as any,

  // Rotação original (do editor) de cada modelo de alvo, para os virar para o utilizador
  targetBaseQuat: new Map<any, {x: number, y: number, z: number, w: number}>(),
  // Posição do modelo do alvo ativo no referencial do tracking (vista AR)
  arTargetPose: null as null | {eid: any, x: number, z: number},

  // Mensagem final de Saída
  exitOverlayEl: null as HTMLDivElement | null,
}
