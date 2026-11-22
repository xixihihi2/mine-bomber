/**
 * 一局的运行时状态：棋盘、玩家（人类 + AI）、血量、积分、读数、标记、道具。
 * 纯逻辑，不依赖 Phaser，方便直接跑单元测试。
 */
import {
  blastDamage,
  bombCount,
  bombsAround,
  idx,
  reshuffleAround,
  type Board,
  type ReshuffleResult,
  type Rng,
} from './board.ts';

/** 满血值 */
export const HP_MAX = 10;

/** 踩到雷的中心伤害 */
export const BOMB_DAMAGE = 4;

/** 标错格的惩罚 */
export const WRONG_MARK_HP = 2;
export const WRONG_MARK_POINTS = 2;

/** 爆炸十字半径（每方向 8 格，17×17 下几乎贯穿全图） */
export const BLAST_RADIUS = 8;

/** 打乱方形半径（1 → 3×3） */
export const RESHUFFLE_RADIUS = 1;

/** 积分余额上限 */
export const POINTS_MAX = 30;

/** 道具价格 */
export const COST_BARRIER = 6;
export const COST_BOMB = 8;
export const COST_BOMB_RANDOM = 10;
export const COST_COVER = 25;

/** 「随机加雷」一次撒几颗 */
export const RANDOM_BOMB_COUNT = 4;

/** 「覆盖」的作用半径（1 → 3×3） */
export const COVER_RADIUS = 1;

/** 一局总时长 */
export const MATCH_MS = 5 * 60 * 1000;
/** 多久之后开始塌陷 */
export const COLLAPSE_START_MS = 25 * 1000;
/** 每一圈之间的间隔 */
export const COLLAPSE_INTERVAL_MS = 25 * 1000;
/** 塌陷前的预警时长 */
export const COLLAPSE_WARN_MS = 3000;
/** 塌陷到多大就停手（保住一个 5×5 的决战场） */
export const COLLAPSE_MIN_ARENA = 5;

/** 开局雷密度 */
export const INITIAL_BOMB_RATIO = 0.16;

/** 近战伤害 / 冷却 / 同一目标再次计分的间隔 */
export const MELEE_DAMAGE = 1;
export const MELEE_COOLDOWN_MS = 600;
export const MELEE_SCORE_WINDOW_MS = 3000;

/** 一个玩家（人类或 AI）的运行时状态 */
export interface PlayerState {
  id: number;
  hp: number;
  points: number;
  alive: boolean;
  /** 连续坐标（格单位），cell(x,y) 的中心在 (x+0.5, y+0.5) */
  x: number;
  y: number;
  /** 正在探索的格子 */
  dig: { x: number; y: number; t: number } | null;
  /** 标记冷却（毫秒） */
  markCooldown: number;
  /** 近战冷却（毫秒） */
  meleeCooldown: number;
}

export interface Session {
  board: Board;
  players: PlayerState[];
  /** 已翻开的格子数 */
  revealed: number;
  /** 每个格子的读数：-1 = 未翻开/未知，0..8 */
  readings: Int8Array;
  /** 1 = 读数已失效（打乱/塌陷后），显示为「?」 */
  stale: Uint8Array;
  /** 每个格子的标记归属：-1 = 无，其余为玩家 id */
  marks: Int32Array;
  /** 路障：1 = 不可通行（不挡爆炸） */
  barriers: Uint8Array;
  /** 塌陷：1 = 该格已被移除（不可通行、不可放东西） */
  collapsed: Uint8Array;
  /** 近战计分记录：`攻击者:目标` → 上次计分时间 */
  hitLog: Map<string, number>;
}

export function createSession(
  board: Board,
  spawns: Array<{ x: number; y: number }>,
): Session {
  const n = board.size * board.size;
  return {
    board,
    players: spawns.map((spawn, id) => ({
      id,
      hp: HP_MAX,
      points: 0,
      alive: true,
      x: spawn.x + 0.5,
      y: spawn.y + 0.5,
      dig: null,
      markCooldown: 0,
      meleeCooldown: 0,
    })),
    revealed: 0,
    readings: new Int8Array(n).fill(-1),
    stale: new Uint8Array(n),
    marks: new Int32Array(n).fill(-1),
    barriers: new Uint8Array(n),
    collapsed: new Uint8Array(n),
    hitLog: new Map(),
  };
}

/** 玩家所在的格子 */
export function cellOf(p: PlayerState): { x: number; y: number } {
  return { x: Math.floor(p.x), y: Math.floor(p.y) };
}

export function isOpened(s: Session, x: number, y: number): boolean {
  return s.board.opened[idx(s.board.size, x, y)] === 1;
}

export function hasBomb(s: Session, x: number, y: number): boolean {
  return s.board.bombs[idx(s.board.size, x, y)] === 1;
}

export function isBarrier(s: Session, x: number, y: number): boolean {
  return s.barriers[idx(s.board.size, x, y)] === 1;
}

export function isCollapsed(s: Session, x: number, y: number): boolean {
  return s.collapsed[idx(s.board.size, x, y)] === 1;
}

/** 是否有活着的玩家站在这一格 */
export function anyPlayerAt(s: Session, x: number, y: number): boolean {
  return s.players.some((p) => p.alive && Math.floor(p.x) === x && Math.floor(p.y) === y);
}

export function alivePlayers(s: Session): PlayerState[] {
  return s.players.filter((p) => p.alive);
}

/** 加分，受余额上限约束（溢出丢弃） */
export function awardPoints(p: PlayerState, n: number): void {
  p.points = Math.min(POINTS_MAX, p.points + n);
}

export interface OpenResult {
  reading: number;
  score: number;
}

/** 翻开一个安全格（调用方须先确认无雷）。只有首次翻开加分，分数记在 playerId 名下。 */
export function openSafe(s: Session, playerId: number, x: number, y: number): OpenResult {
  const i = idx(s.board.size, x, y);
  if (s.board.bombs[i] === 1) {
    throw new Error(`openSafe 被用来翻开有雷的格子 (${x}, ${y})`);
  }
  if (s.board.opened[i] === 1) {
    return { reading: s.readings[i], score: 0 };
  }
  s.board.opened[i] = 1;
  s.revealed++;
  awardPoints(s.players[playerId], 1);
  s.readings[i] = bombsAround(s.board, x, y);
  s.stale[i] = 0;
  return { reading: s.readings[i], score: 1 };
}

/** 站在某个已翻开的格子上，刷新它的读数（清扫器行为）。返回新的读数。 */
export function scanCell(s: Session, x: number, y: number): number {
  const i = idx(s.board.size, x, y);
  if (s.board.opened[i] !== 1) return -1;
  s.readings[i] = bombsAround(s.board, x, y);
  s.stale[i] = 0;
  return s.readings[i];
}

export type MarkResult =
  | { kind: 'marked' }
  | { kind: 'cancelled' }
  | { kind: 'no-bomb'; killed: boolean }
  | {
      kind: 'rejected';
      reason: 'opened' | 'occupied' | 'not-adjacent' | 'collapsed' | 'already-marked';
    };

/** 标记一个格子。只有真正有雷的未探明格才能被标记；每人同时只能持有 1 个标记。 */
export function markCell(
  s: Session,
  owner: number,
  x: number,
  y: number,
  adjacent: boolean,
): MarkResult {
  const i = idx(s.board.size, x, y);
  if (!adjacent) return { kind: 'rejected', reason: 'not-adjacent' };
  if (s.collapsed[i] === 1) return { kind: 'rejected', reason: 'collapsed' };
  if (s.board.opened[i] === 1) return { kind: 'rejected', reason: 'opened' };
  if (s.marks[i] === owner) {
    s.marks[i] = -1;
    return { kind: 'cancelled' };
  }
  if (s.marks[i] !== -1) return { kind: 'rejected', reason: 'occupied' };
  // 一人一标记
  for (let k = 0; k < s.marks.length; k++) {
    if (s.marks[k] === owner) return { kind: 'rejected', reason: 'already-marked' };
  }
  if (s.board.bombs[i] === 1) {
    s.marks[i] = owner;
    return { kind: 'marked' };
  }
  const p = s.players[owner];
  p.hp = Math.max(0, p.hp - WRONG_MARK_HP);
  p.points = Math.max(0, p.points - WRONG_MARK_POINTS);
  const killed = p.hp <= 0;
  if (killed) {
    p.alive = false;
    p.dig = null;
  }
  return { kind: 'no-bomb', killed };
}

/** 立刻重算所有已翻开格的读数（打乱 / 塌陷 / 加雷后调用），不再产生「?」 */
export function refreshReadings(s: Session): void {
  const sz = s.board.size;
  for (let i = 0; i < s.readings.length; i++) {
    if (s.board.opened[i] !== 1) continue;
    s.readings[i] = bombsAround(s.board, i % sz, Math.floor(i / sz));
    s.stale[i] = 0;
  }
}

/**
 * 在 (x, y) 引爆一颗雷：移除雷、翻开该格、清除标记、打乱、读数失效。
 * 不负责伤害结算（踩雷 / 引爆的伤害规则不同，由调用方处理）。
 */
export function explodeAt(s: Session, x: number, y: number, rng: Rng): ReshuffleResult {
  const i = idx(s.board.size, x, y);
  s.board.bombs[i] = 0;
  s.board.opened[i] = 1;
  s.marks[i] = -1;
  s.revealed++;

  // 其他已标记的雷原地不动，保证标记永远指向同一颗雷
  const isFixed = (fx: number, fy: number) => s.marks[idx(s.board.size, fx, fy)] !== -1;
  // 塌陷格、以及站着玩家的格子都不能接收新雷
  const isExcluded = (ex: number, ey: number) =>
    s.collapsed[idx(s.board.size, ex, ey)] === 1 || anyPlayerAt(s, ex, ey);

  const rr = reshuffleAround(s.board, x, y, RESHUFFLE_RADIUS, rng, isExcluded, isFixed);
  // 打乱后直接把所有已翻开格的读数刷新成最新值（不再产生「?」）
  refreshReadings(s);
  return rr;
}

/** 某位置 (cx, cy) 的玩家站在炸弹 (bx, by) 十字上时受到的伤害。 */
export function blastDamageTo(bx: number, by: number, cx: number, cy: number): number {
  return blastDamage(bx, by, cx, cy, BLAST_RADIUS, BOMB_DAMAGE);
}

export interface MeleeResult {
  hit: boolean;
  targetId?: number;
  killed?: boolean;
  knockback?: boolean;
}

/**
 * 向 (dx, dy) 方向的相邻格出拳。
 * 命中扣 1 血；击退 1 格（只能推进已翻开、可通行、无人的格子）；同目标 3 秒内只记一次分。
 */
export function meleeAttack(
  s: Session,
  attackerId: number,
  dx: number,
  dy: number,
  now: number,
): MeleeResult {
  const attacker = s.players[attackerId];
  if (!attacker.alive || attacker.meleeCooldown > 0) return { hit: false };
  if (dx === 0 && dy === 0) return { hit: false };

  const a = cellOf(attacker);
  const tx = a.x + dx;
  const ty = a.y + dy;

  const target = s.players.find(
    (q) => q.alive && q.id !== attackerId && Math.floor(q.x) === tx && Math.floor(q.y) === ty,
  );
  if (!target) return { hit: false };

  attacker.meleeCooldown = MELEE_COOLDOWN_MS;
  target.hp = Math.max(0, target.hp - MELEE_DAMAGE);

  const key = `${attackerId}:${target.id}`;
  const last = s.hitLog.get(key) ?? -Infinity;
  if (now - last >= MELEE_SCORE_WINDOW_MS) {
    awardPoints(attacker, 1);
    s.hitLog.set(key, now);
  }

  // 击退：只能推进已翻开、可通行、无人的格子
  const kx = tx + dx;
  const ky = ty + dy;
  let knockback = false;
  if (
    kx >= 0 &&
    ky >= 0 &&
    kx < s.board.size &&
    ky < s.board.size &&
    s.board.opened[idx(s.board.size, kx, ky)] === 1 &&
    s.barriers[idx(s.board.size, kx, ky)] === 0 &&
    s.collapsed[idx(s.board.size, kx, ky)] === 0 &&
    !anyPlayerAt(s, kx, ky)
  ) {
    target.x = kx + 0.5;
    target.y = ky + 0.5;
    target.dig = null;
    knockback = true;
  }

  const killed = target.hp <= 0;
  if (killed) {
    target.alive = false;
    target.dig = null;
  }

  return { hit: true, targetId: target.id, killed, knockback };
}

/**
 * 某一圈塌陷：移除该圈所有格子（雷 / 路障 / 标记一并销毁），
 * 圈内玩家直接淘汰，并让邻格读数失效。
 */
export function collapseRing(
  s: Session,
  ring: number,
): { cells: Array<{ x: number; y: number }>; killed: number[] } {
  const sz = s.board.size;
  const cells: Array<{ x: number; y: number }> = [];
  const killed: number[] = [];

  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      if (Math.min(x, y, sz - 1 - x, sz - 1 - y) !== ring) continue;
      const i = idx(sz, x, y);
      if (s.collapsed[i] === 1) continue;
      if (s.board.opened[i] === 1) s.revealed--;
      s.collapsed[i] = 1;
      s.board.opened[i] = 0;
      s.board.bombs[i] = 0;
      s.barriers[i] = 0;
      s.marks[i] = -1;
      s.readings[i] = -1;
      s.stale[i] = 0;
      cells.push({ x, y });
    }
  }

  // 圈内玩家直接淘汰
  for (const p of s.players) {
    if (!p.alive) continue;
    const c = cellOf(p);
    if (Math.min(c.x, c.y, sz - 1 - c.x, sz - 1 - c.y) === ring) {
      p.alive = false;
      p.hp = 0;
      p.dig = null;
      killed.push(p.id);
    }
  }

  // 塌陷移除了雷，紧挨着的读数直接刷新成最新值
  refreshReadings(s);

  return { cells, killed };
}

/** 格子所属的圈号：0 = 最外圈，越往里越大；中心单格为最大圈号。 */
export function ringOf(size: number, x: number, y: number): number {
  return Math.min(x, y, size - 1 - x, size - 1 - y);
}

// ---------- 道具 ----------

export type ItemKind = 'barrier' | 'bomb' | 'bombRandom' | 'cover';

export type ItemResult =
  | { kind: 'ok'; spent: number; count?: number }
  | { kind: 'refused'; reason: 'poor' | 'adjacent' | 'target' | 'occupied' | 'full' };

export function itemCost(kind: ItemKind): number {
  switch (kind) {
    case 'barrier':
      return COST_BARRIER;
    case 'bomb':
      return COST_BOMB;
    case 'bombRandom':
      return COST_BOMB_RANDOM;
    case 'cover':
      return COST_COVER;
  }
}

export function maxBombs(size: number): number {
  return Math.floor(size * size * 0.25);
}

/** 在未探明、非塌陷、且没有玩家的格子里随机撒 n 颗雷，返回实际撒下的数量。 */
function addRandomBombs(s: Session, n: number): number {
  const sz = s.board.size;
  const room = maxBombs(sz) - bombCount(s.board);
  if (room <= 0) return 0;

  const candidates: number[] = [];
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const i = idx(sz, x, y);
      if (s.board.opened[i] === 1) continue;
      if (s.board.bombs[i] === 1) continue;
      if (s.collapsed[i] === 1) continue;
      if (anyPlayerAt(s, x, y)) continue;
      candidates.push(i);
    }
  }

  const k = Math.min(n, room, candidates.length);
  for (let j = 0; j < k; j++) {
    const r = j + Math.floor(Math.random() * (candidates.length - j));
    const tmp = candidates[j];
    candidates[j] = candidates[r];
    candidates[r] = tmp;
    s.board.bombs[candidates[j]] = 1;
  }
  if (k > 0) refreshReadings(s);
  return k;
}

/**
 * 购买并使用道具。
 * 前三种需要鼠标指向相邻格；「随机加雷」不需要目标。
 * - barrier：已翻开格 → 路障（不可通行、不挡爆炸）
 * - bomb：指定相邻未探明格 → 放一颗雷
 * - bombRandom：全场未探明格随机撒几颗雷（抬高整体危险度）
 * - cover：以点击格为中心的 3×3 范围内，已翻开格 → 变回未探明
 */
export function useItem(
  s: Session,
  playerId: number,
  kind: ItemKind,
  x: number,
  y: number,
  adjacent: boolean,
): ItemResult {
  const p = s.players[playerId];
  const cost = itemCost(kind);
  if (p.points < cost) return { kind: 'refused', reason: 'poor' };

  const pc = cellOf(p);
  let count: number | undefined;

  switch (kind) {
    case 'bombRandom': {
      if (bombCount(s.board) >= maxBombs(s.board.size)) {
        return { kind: 'refused', reason: 'full' };
      }
      const placed = addRandomBombs(s, RANDOM_BOMB_COUNT);
      if (placed === 0) return { kind: 'refused', reason: 'target' };
      count = placed;
      break;
    }

    case 'barrier': {
      if (!adjacent) return { kind: 'refused', reason: 'adjacent' };
      if (x === pc.x && y === pc.y) return { kind: 'refused', reason: 'target' };
      if (anyPlayerAt(s, x, y)) return { kind: 'refused', reason: 'occupied' };
      const i = idx(s.board.size, x, y);
      if (s.board.opened[i] !== 1) return { kind: 'refused', reason: 'target' };
      if (s.barriers[i] === 1) return { kind: 'refused', reason: 'occupied' };
      s.barriers[i] = 1;
      break;
    }

    case 'bomb': {
      if (!adjacent) return { kind: 'refused', reason: 'adjacent' };
      if (x === pc.x && y === pc.y) return { kind: 'refused', reason: 'target' };
      // 不能把雷塞到别人正在挖的格子里
      if (anyPlayerAt(s, x, y)) return { kind: 'refused', reason: 'occupied' };
      const i = idx(s.board.size, x, y);
      if (s.collapsed[i] === 1) return { kind: 'refused', reason: 'target' };
      if (s.board.opened[i] !== 0) return { kind: 'refused', reason: 'target' };
      if (s.board.bombs[i] === 1) return { kind: 'refused', reason: 'occupied' };
      if (bombCount(s.board) >= maxBombs(s.board.size)) return { kind: 'refused', reason: 'full' };
      s.board.bombs[i] = 1;
      refreshReadings(s);
      break;
    }

    case 'cover': {
      if (!adjacent) return { kind: 'refused', reason: 'adjacent' };
      if (x === pc.x && y === pc.y) return { kind: 'refused', reason: 'target' };
      const sz = s.board.size;
      const x0 = Math.max(0, x - COVER_RADIUS);
      const x1 = Math.min(sz - 1, x + COVER_RADIUS);
      const y0 = Math.max(0, y - COVER_RADIUS);
      const y1 = Math.min(sz - 1, y + COVER_RADIUS);

      let covered = 0;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const ii = idx(sz, cx, cy);
          if (s.board.opened[ii] !== 1) continue; // 只盖已翻开的
          if (s.barriers[ii] === 1) continue; // 路障不动
          if (anyPlayerAt(s, cx, cy)) continue; // 不盖玩家脚下
          s.board.opened[ii] = 0;
          s.readings[ii] = -1;
          s.stale[ii] = 0;
          s.revealed--;
          covered++;
        }
      }

      if (covered === 0) return { kind: 'refused', reason: 'target' };
      count = covered;
      break;
    }
  }

  p.points -= cost;
  return { kind: 'ok', spent: cost, count };
}
