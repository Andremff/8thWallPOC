// -----------------------------------------------------------------------------
// Configuração
// -----------------------------------------------------------------------------

export const UI_ID = 'ar-nav-layout'
export const MINIMAP_HEIGHT_RATIO = 0.28
export const TEST_SPEED = 0.08
export const TEST_TURN_SPEED = 0.035 // rad por frame (~2°)
export const START_SETTLE_MS = 1000 // no arranque segue a câmara sem suavização
export const MAP_SETTLE_MS = 1500 // espera do mapa carregado antes de construir a grelha (1x)
export const PITCH_LIMIT_DOWN = (70 * Math.PI) / 180 // seta segue o telemóvel até 70° para baixo
export const PITCH_LIMIT_UP = (20 * Math.PI) / 180 // ...e até 20° para cima
export const MAX_PIXEL_RATIO = 2 // resolução máxima de renderização (ecrãs de alta densidade)

// Modo contagem de passos (pedestrian dead reckoning)
export const GRAVITY = 9.81
export const STEP_MIN_INTERVAL_MS = 300 // passos mais rápidos do que isto são ignorados
export const STEP_SMOOTHING = 0.35 // filtro passa-baixo da aceleração vertical (0..1)
export const GRAVITY_TRACKING = 0.05 // rapidez com que a direção da gravidade é estimada
export const START_LOCK_MAX_MS = 8000 // máximo à espera do tracking "normal" no arranque
export const CHECKIN_AUTO_DISMISS_MS = 10000 // fecha o cartão de chegada após 10 s
export const CHECKIN_DISMISS_DISTANCE = 5 // ...ou quando o utilizador se afasta 5 m do alvo
export const POS_DEADZONE = 0.02
export const GRID_CELL_SIZE = 0.2 // grelha mais fina: bloqueios mais detalhados
export const OFF_ROUTE_REPATH = 1.8 // m: só recalcula a rota se sair mesmo do corredor
export const OFF_ROUTE_COOLDOWN_MS = 800
export const QR_SCAN_INTERVAL_MS = 250

// Modo híbrido (SLAM + contagem de passos)
export const HYB_FRAME_JUMP = 0.5 // m num só frame: salto de relocalização do SLAM (ignorado)
export const HYB_CONFIRM_WINDOW_MS = 800 // janela usada para confirmar que houve deslocação real
export const HYB_MIN_RECENT_MOVE = 0.2 // m na janela: abaixo disto o "passo" é abanar no sítio
export const HYB_MIN_SCALE = 0.6 // distância por passo limitada a [0.6, 1.5] x comprimentoPasso
export const HYB_MAX_SCALE = 1.5
export const HYB_IDLE_MS = 1500 // sem passos há mais do que isto: o utilizador está parado
export const HYB_NO_STEP_ACCEPT = 1.2 // m em HYB_IDLE_MS sem passos: aceita (passos não detetados)
