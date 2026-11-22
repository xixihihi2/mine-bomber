import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  blastDamage,
  bombCount,
  bombsAround,
  createBoard,
  idx,
  openCell,
  openedCount,
  reshuffleAround,
  rngFromSeed,
} from './board.ts';

describe('createBoard', () => {
  it('雷数精确等于请求值', () => {
    const b = createBoard(17, 34, rngFromSeed(1));
    assert.equal(bombCount(b), 34);
  });

  it('雷不会落在出生安全区', () => {
    const safe = [
      { x0: 0, y0: 0, x1: 1, y1: 1 },
      { x0: 15, y0: 15, x1: 16, y1: 16 },
    ];
    const b = createBoard(17, 40, rngFromSeed(7), safe);
    for (let y = 0; y <= 1; y++) {
      for (let x = 0; x <= 1; x++) {
        assert.equal(b.bombs[idx(b.size, x, y)], 0);
      }
    }
  });

  it('同一个种子结果可复现', () => {
    const a = createBoard(9, 10, rngFromSeed(42));
    const b = createBoard(9, 10, rngFromSeed(42));
    assert.deepEqual(Array.from(a.bombs), Array.from(b.bombs));
  });

  it('雷数超过可用格时不抛异常', () => {
    const b = createBoard(3, 999, rngFromSeed(3));
    assert.ok(bombCount(b) <= 9);
  });
});

describe('bombsAround', () => {
  it('正确统计 8 邻域', () => {
    const b = createBoard(5, 0, rngFromSeed(1));
    b.bombs[idx(5, 1, 1)] = 1;
    b.bombs[idx(5, 2, 1)] = 1;
    b.bombs[idx(5, 1, 2)] = 1;
    assert.equal(bombsAround(b, 2, 2), 3);
    assert.equal(bombsAround(b, 0, 0), 1);
    assert.equal(bombsAround(b, 4, 4), 0);
  });

  it('角落只统计存在的邻居', () => {
    const b = createBoard(3, 0, rngFromSeed(1));
    b.bombs[idx(3, 1, 1)] = 1;
    assert.equal(bombsAround(b, 0, 0), 1);
  });
});

describe('openCell', () => {
  it('首次翻开返回读数并标记状态', () => {
    const b = createBoard(5, 0, rngFromSeed(1));
    b.bombs[idx(5, 4, 4)] = 1;
    const r = openCell(b, 0, 0);
    assert.equal(r.opened, true);
    assert.equal(r.bomb, false);
    assert.equal(r.reading, 0);
    assert.equal(openedCount(b), 1);
  });

  it('重复翻开不再返回 opened', () => {
    const b = createBoard(5, 0, rngFromSeed(1));
    openCell(b, 2, 2);
    assert.equal(openCell(b, 2, 2).opened, false);
    assert.equal(openedCount(b), 1);
  });

  it('踩到雷时 bomb 为 true', () => {
    const b = createBoard(5, 0, rngFromSeed(1));
    b.bombs[idx(5, 3, 3)] = 1;
    const r = openCell(b, 3, 3);
    assert.equal(r.bomb, true);
    assert.equal(r.opened, true);
  });

  it('越界返回安全值', () => {
    const b = createBoard(5, 0, rngFromSeed(1));
    assert.equal(openCell(b, -1, 9).opened, false);
  });
});

describe('blastDamage', () => {
  it('中心与十字衰减', () => {
    assert.equal(blastDamage(0, 0, 0, 0, 3), 4);
    assert.equal(blastDamage(0, 0, 1, 0, 3), 3);
    assert.equal(blastDamage(0, 0, 2, 0, 3), 2);
    assert.equal(blastDamage(0, 0, 3, 0, 3), 1);
  });

  it('超出半径或不在十字上为 0', () => {
    assert.equal(blastDamage(0, 0, 4, 0, 3), 0);
    assert.equal(blastDamage(0, 0, 1, 1, 3), 0);
  });

  it('半径 8 时长程仍是 1 点蹭伤，超出为 0', () => {
    assert.equal(blastDamage(0, 0, 8, 0, 8), 1);
    assert.equal(blastDamage(0, 0, 0, 8, 8), 1);
    assert.equal(blastDamage(0, 0, 7, 0, 8), 1);
    assert.equal(blastDamage(0, 0, 9, 0, 8), 0);
  });
});

describe('reshuffleAround', () => {
  it('雷数守恒', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    for (const [x, y] of [
      [3, 3],
      [4, 3],
      [5, 3],
      [3, 4],
      [4, 4],
    ]) {
      b.bombs[idx(9, x, y)] = 1;
    }
    const before = bombCount(b);
    const rr = reshuffleAround(b, 4, 4, 2, rngFromSeed(9), () => false);
    assert.equal(rr.collected, 5);
    assert.equal(rr.placed, 5);
    assert.equal(rr.placedAt.length, 5);
    assert.equal(bombCount(b), before);
  });

  it('不会把雷撒进被排除的格子', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 4, 4)] = 1;
    reshuffleAround(b, 4, 4, 2, rngFromSeed(5), (x, y) => x === 4 && y === 4);
    assert.equal(b.bombs[idx(9, 4, 4)], 0);
    assert.equal(bombCount(b), 1);
  });

  it('不会把雷撒进已翻开的格子', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 4, 4)] = 1;
    openCell(b, 4, 3);
    openCell(b, 3, 4);
    reshuffleAround(b, 4, 4, 2, rngFromSeed(5), () => false);
    assert.equal(b.bombs[idx(9, 4, 3)], 0);
    assert.equal(b.bombs[idx(9, 3, 4)], 0);
    assert.equal(bombCount(b), 1);
  });

  it('isFixed 的雷原地不动', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    b.bombs[idx(9, 4, 4)] = 1;
    b.bombs[idx(9, 4, 3)] = 1;
    const before = bombCount(b);
    const rr = reshuffleAround(
      b,
      4,
      4,
      2,
      rngFromSeed(5),
      () => false,
      (x, y) => x === 4 && y === 4,
    );
    assert.equal(b.bombs[idx(9, 4, 4)], 1); // 固定住的雷还在原地
    assert.equal(rr.collected, 1); // 只收回了另一颗
    assert.equal(bombCount(b), before);
  });

  it('局部放不下时溢出到全图且雷数守恒', () => {
    const b = createBoard(9, 0, rngFromSeed(1));
    // 3×3 中心区放 5 颗雷，但其中 6 格已翻开，只剩 3 个落点
    for (const [x, y] of [
      [3, 3],
      [4, 3],
      [3, 4],
      [4, 4],
      [5, 4],
    ]) {
      b.bombs[idx(9, x, y)] = 1;
    }
    for (const [x, y] of [
      [4, 3],
      [3, 4],
      [4, 4],
      [5, 4],
      [5, 3],
      [3, 3],
    ]) {
      b.opened[idx(9, x, y)] = 1;
    }
    const before = bombCount(b);
    const rr = reshuffleAround(b, 4, 4, 1, rngFromSeed(5), () => false);
    assert.equal(rr.collected, 5);
    assert.equal(rr.placed, 5);
    assert.equal(bombCount(b), before);
  });
});
