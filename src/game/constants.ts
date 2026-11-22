/**
 * 全局数值与视觉常量。
 * 所有可调参数集中在这里，方便后续做数值实验。
 */

/** 棋盘边长（格） */
export const GRID = 17;

/** 单格像素尺寸 */
export const CELL = 44;

/** 棋盘像素边长 */
export const BOARD = GRID * CELL;

/** 画布逻辑尺寸 */
export const VIEW = { width: 900, height: 900 } as const;

/** 棋盘左上角在画布中的位置 */
export const BOARD_ORIGIN = {
  x: (VIEW.width - BOARD) / 2,
  y: (VIEW.height - BOARD) / 2 + 12,
} as const;

/** 移动速度上限（格 / 秒） */
export const SPEED = 7;

/** 普通 AI 的移动速度（格 / 秒） */
export const AI_SPEED = 3.2;

/** 简单 AI 的移动速度（格 / 秒），更慢 */
export const AI_SPEED_EASY = 2.2;

/** 普通 AI 的决策间隔（毫秒） */
export const AI_THINK_MS = 80;

/** 简单 AI 的决策间隔（毫秒），更迟钝 */
export const AI_THINK_MS_EASY = 240;

/** AI 面对不确定格子时，先原地观察多久再赌（毫秒） */
export const AI_RISK_WAIT_MS = 2400;

/** 未探明格的探索读条（毫秒） */
export const DIG_MS = 350;

/** 标记的冷却（毫秒），防止八个方向乱点 */
export const MARK_COOLDOWN = 1000;

/** 配色：暗色扁平风 */
export const COLORS = {
  // 未探明格：明显更亮、有边框，像一块块没挖开的砖
  tileClosed: 0x2b3a4a,
  tileClosedEdge: 0x4a6480,
  // 已探明格：接近背景色，像被挖空的洞
  tileOpen: 0x0f161d,
  tileOpenEdge: 0x1b2530,
  tileBoom: 0x2a1116,
  tileBoomEdge: 0x532029,
  player: 0x6ee7ff,
  playerGlow: 0x2ec4e6,
  spark: 0xffd166,
  flash: 0xffffff,
  danger: 0xff4d4d,
  hpOn: 0x4ade80,
  hpOff: 0x1f2b38,
  text: '#e6edf3',
  textDim: '#7d8b99',
  number: [
    '#4a5a6a',
    '#5aa9e6',
    '#4ecdc4',
    '#ffd166',
    '#ff9f68',
    '#ff6b6b',
    '#c084fc',
    '#f472b6',
    '#f8fafc',
  ],
} as const;

/** 玩家配色：0 = 人类，1..3 = AI */
export const PLAYER_COLORS = [0x6ee7ff, 0xff6b6b, 0x4ade80, 0xc084fc] as const;

/** 把格子坐标换算成屏幕中心点 */
export function cellCenter(gx: number, gy: number): { x: number; y: number } {
  return {
    x: BOARD_ORIGIN.x + gx * CELL + CELL / 2,
    y: BOARD_ORIGIN.y + gy * CELL + CELL / 2,
  };
}
