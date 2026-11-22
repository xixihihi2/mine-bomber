import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bombCount, bombsAround, createBoard, idx, rngFromSeed } from './board.ts';
import {
  BOMB_DAMAGE,
  COST_BARRIER,
  COST_BOMB,
  COST_BOMB_RANDOM,
  COST_COVER,
  HP_MAX,
  MELEE_DAMAGE,
  POINTS_MAX,
  RANDOM_BOMB_COUNT,
  WRONG_MARK_HP,
  alivePlayers,
  anyPlayerAt,
  awardPoints,
  blastDamageTo,
  collapseRing,
  createSession,
  explodeAt,
  hasBomb,
  isBarrier,
  isCollapsed,
  isOpened,
  markCell,
  maxBombs,
  meleeAttack,
  openSafe,
  ringOf,
  scanCell,
  useItem,
  type Session,
} from './session.ts';

const board = (size = 7) => createBoard(size, 0, rngFromSeed(1));

/** 单个玩家，出生在 (0,0) */
const session = (b = board()): Session => createSession(b, [{ x: 0, y: 0 }]);

describe('openSafe', () => {
  it('首次翻开 +1 分并记录读数', () => {
    const s = session();
    const r = openSafe(s, 0, 0, 1);
    assert.equal(r.score, 1);
    assert.equal(s.players[0].points, 1);
    assert.equal(s.revealed, 1);
    assert.equal(s.readings[idx(7, 0, 1)], 0);
  });

  it('重复翻开不加分', () => {
    const s = session();
    openSafe(s, 0, 2, 2);
    const again = openSafe(s, 0, 2, 2);
    assert.equal(again.score, 0);
    assert.equal(s.players[0].points, 1);
  });

  it('拒绝翻开有雷的格子', () => {
    const b = board();
    b.bombs[idx(7, 1, 1)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    assert.throws(() => openSafe(s, 0, 1, 1));
  });
});

describe('scanCell', () => {
  it('清扫器刷新读数并清除 stale', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    openSafe(s, 0, 3, 3);
    b.bombs[idx(7, 2, 2)] = 1;
    s.stale[idx(7, 3, 3)] = 1;
    assert.equal(scanCell(s, 3, 3), 1);
    assert.equal(s.stale[idx(7, 3, 3)], 0);
  });

  it('未翻开的格子返回 -1', () => {
    const s = session();
    assert.equal(scanCell(s, 5, 5), -1);
  });
});

describe('markCell', () => {
  it('标中真正的雷', () => {
    const b = board();
    b.bombs[idx(7, 1, 1)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    const r = markCell(s, 0, 1, 1, true);
    assert.equal(r.kind, 'marked');
    assert.equal(s.marks[idx(7, 1, 1)], 0);
  });

  it('标错扣血扣分', () => {
    const s = session();
    const r = markCell(s, 0, 1, 1, true);
    assert.equal(r.kind, 'no-bomb');
    assert.equal(s.players[0].hp, HP_MAX - WRONG_MARK_HP);
    assert.equal(s.players[0].points, 0);
  });

  it('标错把血扣到 0 时直接阵亡', () => {
    const s = session();
    s.players[0].hp = WRONG_MARK_HP;
    const r = markCell(s, 0, 1, 1, true);
    assert.equal(r.kind, 'no-bomb');
    if (r.kind === 'no-bomb') assert.equal(r.killed, true);
    assert.equal(s.players[0].hp, 0);
    assert.equal(s.players[0].alive, false);
  });

  it('不能标记不相邻的格子', () => {
    const b = board();
    b.bombs[idx(7, 4, 4)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    const r = markCell(s, 0, 4, 4, false);
    assert.equal(r.kind, 'rejected');
    assert.equal(s.marks[idx(7, 4, 4)], -1);
  });

  it('点自己的标记会取消', () => {
    const b = board();
    b.bombs[idx(7, 1, 1)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    markCell(s, 0, 1, 1, true);
    const r = markCell(s, 0, 1, 1, true);
    assert.equal(r.kind, 'cancelled');
    assert.equal(s.marks[idx(7, 1, 1)], -1);
  });

  it('不能占用别人的标记', () => {
    const b = board();
    b.bombs[idx(7, 1, 1)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }, { x: 6, y: 6 }]);
    s.marks[idx(7, 1, 1)] = 1;
    const r = markCell(s, 0, 1, 1, true);
    assert.equal(r.kind, 'rejected');
    assert.equal((r as { reason?: string }).reason, 'occupied');
  });

  it('每人同时只能持有 1 个标记', () => {
    const b = board();
    b.bombs[idx(7, 1, 1)] = 1;
    b.bombs[idx(7, 2, 1)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    assert.equal(markCell(s, 0, 1, 1, true).kind, 'marked');
    const r = markCell(s, 0, 2, 1, true);
    assert.equal(r.kind, 'rejected');
    assert.equal((r as { reason?: string }).reason, 'already-marked');
  });
});

describe('explodeAt', () => {
  it('移除雷、翻开格、清除标记、守恒打乱、读数失效', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 4, 4)] = 1;
    b.bombs[idx(9, 4, 3)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    s.marks[idx(9, 4, 4)] = 0;
    s.board.opened[idx(9, 2, 2)] = 1;
    s.stale[idx(9, 2, 2)] = 0;

    const before = bombCount(b);
    explodeAt(s, 4, 4, rngFromSeed(9));

    assert.equal(hasBomb(s, 4, 4), false);
    assert.equal(isOpened(s, 4, 4), true);
    assert.equal(s.marks[idx(9, 4, 4)], -1);
    // 引爆的这颗雷被消耗，其余雷守恒
    assert.equal(bombCount(b), before - 1);
    // 打乱后读数直接刷新成最新值，不再有「?」
    assert.equal(s.stale[idx(9, 2, 2)], 0);
    assert.equal(s.readings[idx(9, 2, 2)], bombsAround(b, 2, 2));
  });
});

describe('blastDamageTo', () => {
  it('十字伤害按距离衰减', () => {
    assert.equal(blastDamageTo(4, 4, 4, 4), 4);
    assert.equal(blastDamageTo(4, 4, 4, 3), 3);
    assert.equal(blastDamageTo(4, 4, 4, 1), 1);
    assert.equal(blastDamageTo(4, 4, 0, 0), 0);
  });
});

describe('积分', () => {
  it('积分上限封顶，溢出丢弃', () => {
    const s = session();
    awardPoints(s.players[0], 100);
    assert.equal(s.players[0].points, POINTS_MAX);
  });
});

describe('useItem', () => {
  it('路障：放在已翻开格并扣分', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    openSafe(s, 0, 3, 3);
    awardPoints(s.players[0], COST_BARRIER - 1);
    const r = useItem(s, 0, 'barrier', 3, 3, true);
    assert.equal(r.kind, 'ok');
    assert.equal(isBarrier(s, 3, 3), true);
    assert.equal(s.players[0].points, 0);
  });

  it('路障：不能放在未探明格', () => {
    const s = session();
    awardPoints(s.players[0], 10);
    const r = useItem(s, 0, 'barrier', 3, 3, true);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'target');
  });

  it('加雷：邻格读数立刻刷新', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    openSafe(s, 0, 2, 2);
    assert.equal(s.readings[idx(7, 2, 2)], 0);
    awardPoints(s.players[0], COST_BOMB);
    const r = useItem(s, 0, 'bomb', 3, 3, true);
    assert.equal(r.kind, 'ok');
    assert.equal(hasBomb(s, 3, 3), true);
    // (3,3) 的雷在 (2,2) 的 8 邻域里，读数应该立刻变成 1
    assert.equal(s.readings[idx(7, 2, 2)], 1);
    assert.equal(s.stale[idx(7, 2, 2)], 0);
  });

  it('加雷：已有雷则拒绝', () => {
    const b = board();
    b.bombs[idx(7, 3, 3)] = 1;
    const s = createSession(b, [{ x: 0, y: 0 }]);
    awardPoints(s.players[0], COST_BOMB);
    const r = useItem(s, 0, 'bomb', 3, 3, true);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'occupied');
  });

  it('加雷：达到上限拒绝', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    awardPoints(s.players[0], COST_BOMB);
    let placed = 0;
    for (let y = 0; y < 7 && placed < maxBombs(7); y++) {
      for (let x = 0; x < 7 && placed < maxBombs(7); x++) {
        if (x === 3 && y === 3) continue;
        b.bombs[idx(7, x, y)] = 1;
        placed++;
      }
    }
    const r = useItem(s, 0, 'bomb', 3, 3, true);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'full');
  });

  it('覆盖：把已翻开格变回未探明', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    openSafe(s, 0, 3, 3);
    awardPoints(s.players[0], COST_COVER);
    const r = useItem(s, 0, 'cover', 3, 3, true);
    assert.equal(r.kind, 'ok');
    assert.equal(isOpened(s, 3, 3), false);
    assert.equal(s.readings[idx(7, 3, 3)], -1);
    assert.equal(s.revealed, 0);
  });

  it('覆盖：3×3 范围内的已翻开格全部盖回', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    openSafe(s, 0, 3, 3);
    openSafe(s, 0, 4, 3);
    openSafe(s, 0, 3, 4);
    openSafe(s, 0, 4, 4);
    openSafe(s, 0, 5, 5); // 范围外
    awardPoints(s.players[0], COST_COVER);

    const r = useItem(s, 0, 'cover', 3, 3, true);
    assert.equal(r.kind, 'ok');
    assert.equal(isOpened(s, 3, 3), false);
    assert.equal(isOpened(s, 4, 3), false);
    assert.equal(isOpened(s, 3, 4), false);
    assert.equal(isOpened(s, 4, 4), false);
    assert.equal(isOpened(s, 5, 5), true); // 范围外不受影响
    assert.equal((r as { count?: number }).count, 4);
  });

  it('覆盖：不盖玩家脚下', () => {
    const b = board();
    const s = createSession(b, [{ x: 2, y: 2 }]);
    openSafe(s, 0, 2, 2); // 玩家脚下
    openSafe(s, 0, 3, 3);
    awardPoints(s.players[0], COST_COVER);

    const r = useItem(s, 0, 'cover', 3, 3, true);
    assert.equal(r.kind, 'ok');
    assert.equal(isOpened(s, 2, 2), true);
    assert.equal(isOpened(s, 3, 3), false);
  });

  it('覆盖：范围内没有可盖的格子时拒绝', () => {
    const s = session();
    awardPoints(s.players[0], COST_COVER);
    const r = useItem(s, 0, 'cover', 3, 3, true);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'target');
  });
});

describe('随机加雷', () => {
  it('撒下固定数量、扣分、不落在玩家脚下', () => {
    const b = board();
    const s = createSession(b, [{ x: 3, y: 3 }]);
    awardPoints(s.players[0], COST_BOMB_RANDOM);
    const before = bombCount(b);

    const r = useItem(s, 0, 'bombRandom', 0, 0, false);
    assert.equal(r.kind, 'ok');
    assert.equal(bombCount(b), before + RANDOM_BOMB_COUNT);
    assert.equal(s.players[0].points, 0);
    assert.equal(hasBomb(s, 3, 3), false);
  });

  it('不需要相邻目标', () => {
    const s = session();
    awardPoints(s.players[0], COST_BOMB_RANDOM);
    const r = useItem(s, 0, 'bombRandom', 0, 0, false);
    assert.equal(r.kind, 'ok');
  });

  it('不落在已翻开格；全图翻开时拒绝', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) openSafe(s, 0, x, y);
    }
    awardPoints(s.players[0], COST_BOMB_RANDOM);
    const r = useItem(s, 0, 'bombRandom', 0, 0, false);
    assert.equal(r.kind, 'refused');
  });

  it('达到上限时拒绝', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }]);
    awardPoints(s.players[0], COST_BOMB_RANDOM);
    let placed = 0;
    for (let y = 0; y < 7 && placed < maxBombs(7); y++) {
      for (let x = 0; x < 7 && placed < maxBombs(7); x++) {
        b.bombs[idx(7, x, y)] = 1;
        placed++;
      }
    }
    const r = useItem(s, 0, 'bombRandom', 0, 0, false);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'full');
  });
});

describe('ringOf', () => {
  it('外圈为 0，越往里越大', () => {
    assert.equal(ringOf(9, 0, 0), 0);
    assert.equal(ringOf(9, 8, 4), 0);
    assert.equal(ringOf(9, 1, 1), 1);
    assert.equal(ringOf(9, 4, 4), 4);
  });
});

describe('collapseRing', () => {
  it('外圈整圈塌陷，返回所有被移除的格子', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    const s = createSession(b, [{ x: 0, y: 0 }]);
    const res = collapseRing(s, 0);
    assert.equal(res.cells.length, 8 * 4); // 9×9 外圈 = 32 格
    for (const { x, y } of res.cells) {
      assert.equal(isCollapsed(s, x, y), true);
      assert.equal(isOpened(s, x, y), false);
    }
  });

  it('塌陷会销毁雷、路障和标记', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 0, 4)] = 1;
    const s = createSession(b, [{ x: 4, y: 4 }]);
    s.barriers[idx(9, 4, 0)] = 1;
    s.marks[idx(9, 0, 0)] = 0;
    s.board.bombs[idx(9, 0, 0)] = 1;

    collapseRing(s, 0);
    assert.equal(hasBomb(s, 0, 4), false);
    assert.equal(isBarrier(s, 4, 0), false);
    assert.equal(s.marks[idx(9, 0, 0)], -1);
  });

  it('塌陷后内圈读数立刻刷新', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 1, 0)] = 1; // 最外圈、紧邻 (1,1)
    const s = createSession(b, [{ x: 4, y: 4 }]);
    openSafe(s, 0, 1, 1);
    assert.equal(s.readings[idx(9, 1, 1)], 1);
    collapseRing(s, 0);
    // 那颗雷随最外圈被清掉，读数应立即从 1 变成 0
    assert.equal(s.readings[idx(9, 1, 1)], 0);
    assert.equal(s.stale[idx(9, 1, 1)], 0);
  });

  it('塌陷格不能被标记或放雷', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    const s = createSession(b, [{ x: 4, y: 4 }]);
    collapseRing(s, 0);
    awardPoints(s.players[0], 100);

    const m = markCell(s, 0, 0, 0, true);
    assert.equal(m.kind, 'rejected');
    assert.equal((m as { reason?: string }).reason, 'collapsed');

    const r = useItem(s, 0, 'bomb', 0, 4, true);
    assert.equal(r.kind, 'refused');
    assert.equal((r as { reason?: string }).reason, 'target');
  });

  it('圈内玩家被直接淘汰', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    const s = createSession(b, [{ x: 0, y: 4 }, { x: 4, y: 4 }]);
    const res = collapseRing(s, 0);
    assert.deepEqual(res.killed, [0]);
    assert.equal(s.players[0].alive, false);
    assert.equal(s.players[1].alive, true);
  });
});

describe('多玩家', () => {
  it('anyPlayerAt 识别任意玩家所在格', () => {
    const s = createSession(board(), [{ x: 2, y: 3 }, { x: 5, y: 1 }]);
    assert.equal(anyPlayerAt(s, 2, 3), true);
    assert.equal(anyPlayerAt(s, 5, 1), true);
    assert.equal(anyPlayerAt(s, 2, 4), false);
  });

  it('alivePlayers 过滤掉已淘汰的玩家', () => {
    const b = board();
    const s = createSession(b, [{ x: 0, y: 0 }, { x: 6, y: 6 }]);
    s.players[0].alive = false;
    assert.deepEqual(
      alivePlayers(s).map((p) => p.id),
      [1],
    );
  });

  it('踩雷扣血后归零即死亡（由场景结算，这里验证常量）', () => {
    assert.equal(BOMB_DAMAGE, 4);
  });
});

describe('meleeAttack', () => {
  const mk = () => createSession(board(), [{ x: 0, y: 0 }, { x: 1, y: 0 }]);

  it('命中：扣 1 血、加 1 分、进冷却', () => {
    const s = mk();
    const r = meleeAttack(s, 0, 1, 0, 0);
    assert.equal(r.hit, true);
    assert.equal(s.players[1].hp, HP_MAX - MELEE_DAMAGE);
    assert.equal(s.players[0].points, 1);
    assert.ok(s.players[0].meleeCooldown > 0);
  });

  it('冷却期间打不中', () => {
    const s = mk();
    meleeAttack(s, 0, 1, 0, 0);
    const r = meleeAttack(s, 0, 1, 0, 100);
    assert.equal(r.hit, false);
  });

  it('目标背后是未探明格时不击退', () => {
    const s = mk();
    const r = meleeAttack(s, 0, 1, 0, 0);
    assert.equal(r.knockback, false);
    assert.equal(Math.floor(s.players[1].x), 1);
  });

  it('击退只推进已翻开格', () => {
    const s = mk();
    openSafe(s, 0, 2, 0);
    const r = meleeAttack(s, 0, 1, 0, 0);
    assert.equal(r.knockback, true);
    assert.equal(Math.floor(s.players[1].x), 2);
  });

  it('击杀后目标出局', () => {
    const s = mk();
    s.players[1].hp = 1;
    const r = meleeAttack(s, 0, 1, 0, 0);
    assert.equal(r.killed, true);
    assert.equal(s.players[1].alive, false);
  });

  it('同一目标 3 秒内不重复计分', () => {
    const s = mk();
    meleeAttack(s, 0, 1, 0, 0);
    s.players[0].meleeCooldown = 0;
    meleeAttack(s, 0, 1, 0, 1000);
    assert.equal(s.players[0].points, 1);
  });
});
