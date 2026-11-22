/**
 * 棋盘纯逻辑层：不依赖 Phaser，可在 Node 里直接跑单元测试。
 * 规则见 docs/设计文档.md。
 */

export interface Board {
  /** 边长（格） */
  size: number;
  /** 1 = 有雷 */
  bombs: Uint8Array;
  /** 1 = 已翻开 */
  opened: Uint8Array;
}

export type Rng = () => number;

/** 闭区间矩形，用于出生安全区 */
export interface SafeRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** mulberry32：可复现的伪随机数，方便回放与调试 */
export function rngFromSeed(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function idx(size: number, x: number, y: number): number {
  return y * size + x;
}

export function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

export function inSafeZone(zones: SafeRect[], x: number, y: number): boolean {
  return zones.some((z) => x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1);
}

export function manhattan(x1: number, y1: number, x2: number, y2: number): number {
  return Math.abs(x1 - x2) + Math.abs(y1 - y2);
}

/**
 * 生成棋盘：雷数精确守恒，且不会落在安全区内。
 * 若可用格子不足，则尽可能布雷（不抛异常，方便调参时观察）。
 */
export function createBoard(
  size: number,
  bombCount: number,
  rng: Rng = Math.random,
  safeZones: SafeRect[] = [],
): Board {
  const total = size * size;
  const bombs = new Uint8Array(total);
  const opened = new Uint8Array(total);

  const candidates: number[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!inSafeZone(safeZones, x, y)) candidates.push(idx(size, x, y));
    }
  }

  const count = Math.min(bombCount, candidates.length);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(rng() * (candidates.length - i));
    const tmp = candidates[i];
    candidates[i] = candidates[j];
    candidates[j] = tmp;
    bombs[candidates[i]] = 1;
  }

  return { size, bombs, opened };
}

/** 遍历 8 邻域（自动跳过越界） */
export function forEachNeighbor(
  size: number,
  x: number,
  y: number,
  fn: (nx: number, ny: number) => void,
): void {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (inBounds(size, nx, ny)) fn(nx, ny);
    }
  }
}

/** 该格 8 邻域内的雷数（0-8），即「读数」 */
export function bombsAround(board: Board, x: number, y: number): number {
  let n = 0;
  forEachNeighbor(board.size, x, y, (nx, ny) => {
    if (board.bombs[idx(board.size, nx, ny)] === 1) n++;
  });
  return n;
}

export interface OpenResult {
  opened: boolean;
  bomb: boolean;
  reading: number;
}

/** 翻开一格。踩雷也会被记录为已翻开，具体惩罚由上层规则决定。 */
export function openCell(board: Board, x: number, y: number): OpenResult {
  if (!inBounds(board.size, x, y)) {
    return { opened: false, bomb: false, reading: 0 };
  }
  const i = idx(board.size, x, y);
  if (board.opened[i] === 1) {
    return { opened: false, bomb: board.bombs[i] === 1, reading: bombsAround(board, x, y) };
  }
  board.opened[i] = 1;
  const bomb = board.bombs[i] === 1;
  return { opened: true, bomb, reading: bomb ? 0 : bombsAround(board, x, y) };
}

/** 统计已翻开的格子数 */
export function openedCount(board: Board): number {
  let n = 0;
  for (let i = 0; i < board.opened.length; i++) if (board.opened[i] === 1) n++;
  return n;
}

/** 统计剩余雷数 */
export function bombCount(board: Board): number {
  let n = 0;
  for (let i = 0; i < board.bombs.length; i++) if (board.bombs[i] === 1) n++;
  return n;
}

/**
 * 十字爆炸伤害：站在炸弹同一行或同一列、且曼哈顿距离 ≤ radius 时受伤。
 * 中心 centerDamage，每远一格 -1，最低 1（长程只是蹭伤，不会超神）。
 */
export function blastDamage(
  bx: number,
  by: number,
  cx: number,
  cy: number,
  radius: number,
  centerDamage = 4,
): number {
  if (bx !== cx && by !== cy) return 0;
  const d = manhattan(bx, by, cx, cy);
  if (d > radius) return 0;
  return Math.max(1, centerDamage - d);
}

export interface ReshuffleResult {
  /** 本次收回并准备重撒的雷数 */
  collected: number;
  /** 实际成功放回的雷数 */
  placed: number;
  /** 实际落点（格子索引），用于精确作废周边读数 */
  placedAt: number[];
}

/**
 * 以 (cx, cy) 为中心的 radius 半径方形内打乱雷。
 * - 雷数守恒（尽可能放回同样的数量）
 * - 只落在未探明、且不被 isExcluded 排除的格子里
 * - 局部放不下时，差额溢出到全图
 * - 绝不放进已翻开格
 */
export function reshuffleAround(
  board: Board,
  cx: number,
  cy: number,
  radius: number,
  rng: Rng,
  isExcluded: (x: number, y: number) => boolean,
  isFixed: (x: number, y: number) => boolean = () => false,
): ReshuffleResult {
  const s = board.size;
  const x0 = Math.max(0, cx - radius);
  const x1 = Math.min(s - 1, cx + radius);
  const y0 = Math.max(0, cy - radius);
  const y1 = Math.min(s - 1, cy + radius);

  // 1. 收回方形内的雷（isFixed 的雷原地不动，避免「标记跟着雷丢」）
  let collected = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = idx(s, x, y);
      if (board.bombs[i] === 1 && !isFixed(x, y)) {
        board.bombs[i] = 0;
        collected++;
      }
    }
  }

  // 2. 方形内的候选落点
  const local: number[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = idx(s, x, y);
      if (board.opened[i] === 0 && !isExcluded(x, y) && !isFixed(x, y)) local.push(i);
    }
  }

  // 3. 先在方形内放回
  const placedAt: number[] = [];
  const localPlaced = Math.min(collected, local.length);
  for (let n = 0; n < localPlaced; n++) {
    const j = n + Math.floor(rng() * (local.length - n));
    const tmp = local[n];
    local[n] = local[j];
    local[j] = tmp;
    board.bombs[local[n]] = 1;
    placedAt.push(local[n]);
  }

  let remaining = collected - localPlaced;

  // 4. 不够就溢出到全图未探明格
  if (remaining > 0) {
    const global: number[] = [];
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const i = idx(s, x, y);
        if (board.opened[i] === 0 && board.bombs[i] === 0 && !isExcluded(x, y) && !isFixed(x, y)) {
          global.push(i);
        }
      }
    }
    const g = Math.min(remaining, global.length);
    for (let n = 0; n < g; n++) {
      const j = n + Math.floor(rng() * (global.length - n));
      const tmp = global[n];
      global[n] = global[j];
      global[j] = tmp;
      board.bombs[global[n]] = 1;
      placedAt.push(global[n]);
    }
    remaining -= g;
  }

  return { collected, placed: collected - remaining, placedAt };
}
