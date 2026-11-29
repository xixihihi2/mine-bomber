import Phaser from 'phaser';
import {
  AI_RISK_WAIT_MS,
  AI_SPEED,
  AI_SPEED_EASY,
  AI_THINK_MS,
  AI_THINK_MS_EASY,
  BOARD,
  BOARD_ORIGIN,
  CELL,
  COLORS,
  DIG_MS,
  GRID,
  MARK_COOLDOWN,
  PLAYER_COLORS,
  SPEED,
  VIEW,
  cellCenter,
} from '../game/constants';
import { createBoard, idx, rngFromSeed, type Board, type Rng } from '../game/board';
import {
  ACTION_NAMES,
  KEY_ACTIONS,
  RESERVED_CODES,
  keyLabel,
  loadKeymap,
  saveKeymap,
  type KeyAction,
  type Keymap,
} from '../game/keymap';
import {
  sfxCollapse,
  sfxDig,
  sfxExplosion,
  sfxItem,
  sfxLose,
  sfxMark,
  sfxMelee,
  sfxStomp,
  sfxWin,
  toggleMute,
} from '../game/audio';
import {
  BLAST_RADIUS,
  COLLAPSE_INTERVAL_MS,
  COLLAPSE_MIN_ARENA,
  COLLAPSE_START_MS,
  COLLAPSE_WARN_MS,
  COVER_RADIUS,
  HP_MAX,
  INITIAL_BOMB_RATIO,
  MATCH_MS,
  MELEE_DAMAGE,
  POINTS_MAX,
  WRONG_MARK_HP,
  alivePlayers,
  blastDamageTo,
  cellOf,
  collapseRing,
  createSession,
  explodeAt,
  hasBomb,
  isBarrier,
  isCollapsed,
  isOpened,
  itemCost,
  markCell,
  meleeAttack,
  openSafe,
  ringOf,
  scanCell,
  useItem,
  type ItemKind,
  type PlayerState,
  type Session,
} from '../game/session';

const HUMAN = 0;

const SAFE_ZONES = [
  { x0: 0, y0: 0, x1: 1, y1: 1 },
  { x0: GRID - 2, y0: 0, x1: GRID - 1, y1: 1 },
  { x0: 0, y0: GRID - 2, x1: 1, y1: GRID - 1 },
  { x0: GRID - 2, y0: GRID - 2, x1: GRID - 1, y1: GRID - 1 },
];

/** 四人混战：人类在左上角，3 个 AI 占另外三个角 */
const FOUR_SPAWNS = [
  { x: 0, y: 0 },
  { x: GRID - 1, y: 0 },
  { x: 0, y: GRID - 1 },
  { x: GRID - 1, y: GRID - 1 },
];

/** 1v1：人类左上，AI 右下 */
const DUEL_SPAWNS = [
  { x: 0, y: 0 },
  { x: GRID - 1, y: GRID - 1 },
];

const DIRS4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** AI 难度 */
type AiLevel = 'normal' | 'easy';

interface PlayerView {
  container: Phaser.GameObjects.Container;
  glow: Phaser.GameObjects.Arc;
  hpFill: Phaser.GameObjects.Rectangle;
  digBar: Phaser.GameObjects.Rectangle;
  thinkMs: number;
  markAge: number;
  dir: { dx: number; dy: number };
  /** 上一个格子，用来避免在两个格子之间来回走 */
  lastCell: { x: number; y: number } | null;
  /** 最近进入的格子（新→旧），用来识别 A→B→A 死循环 */
  recent: number[];
  /** 在当前格子停留了多久（毫秒），用于「先观察再赌」 */
  dwellMs: number;
  /** 最近一次移动方向，近战朝这个方向出拳 */
  facing: { dx: number; dy: number };
}

export class GameScene extends Phaser.Scene {
  private board!: Board;
  private session!: Session;
  private rng!: Rng;

  private tiles: Phaser.GameObjects.Rectangle[][] = [];
  private numbers: (Phaser.GameObjects.Text | null)[][] = [];
  private markVisuals: (Phaser.GameObjects.Container | null)[][] = [];
  private barrierVisuals: (Phaser.GameObjects.Container | null)[][] = [];
  private views: PlayerView[] = [];
  private sparks!: Phaser.GameObjects.Particles.ParticleEmitter;

  private hpCells: Phaser.GameObjects.Rectangle[] = [];
  private scoreText!: Phaser.GameObjects.Text;
  private timerText!: Phaser.GameObjects.Text;
  private aliveText!: Phaser.GameObjects.Text;
  private controlsHint!: Phaser.GameObjects.Text;
  private itemHint!: Phaser.GameObjects.Text;
  private overlay: Phaser.GameObjects.GameObject[] = [];
  private hover: { x: number; y: number } | null = null;
  private hoverOutline!: Phaser.GameObjects.Rectangle;
  private warningGfx!: Phaser.GameObjects.Graphics;
  private warningTween?: Phaser.Tweens.Tween;
  private warnedRing = -1;

  private dead = false;
  private phase: 'menu' | 'keys' | 'help' | 'playing' | 'over' = 'menu';
  private aiLevels: AiLevel[] = ['normal', 'normal', 'easy'];
  private menuObjects: Phaser.GameObjects.GameObject[] = [];
  private elapsed = 0;
  private nextRing = 0;
  private lastTimerSec = -1;

  private keys!: {
    W: Phaser.Input.Keyboard.Key;
    A: Phaser.Input.Keyboard.Key;
    S: Phaser.Input.Keyboard.Key;
    D: Phaser.Input.Keyboard.Key;
  };
  /** 物理按键（e.code）状态：中文输入法开着时 Phaser 的 keyCode 会变成 229，靠这个兜底 */
  private pressedCodes = new Set<string>();
  private menuKeys: Phaser.Input.Keyboard.Key[] = [];
  private keyMelee!: Phaser.Input.Keyboard.Key;
  private keyBarrier!: Phaser.Input.Keyboard.Key;
  private keyBomb!: Phaser.Input.Keyboard.Key;
  private keyCover!: Phaser.Input.Keyboard.Key;
  private keyRandom!: Phaser.Input.Keyboard.Key;
  private keyM!: Phaser.Input.Keyboard.Key;
  private keyC!: Phaser.Input.Keyboard.Key;
  private keyH!: Phaser.Input.Keyboard.Key;
  private keyEsc!: Phaser.Input.Keyboard.Key;

  private keymap: Keymap = loadKeymap();
  private settingsObjects: Phaser.GameObjects.GameObject[] = [];
  private keyTexts: Partial<Record<KeyAction, Phaser.GameObjects.Text>> = {};
  private bindingAction: KeyAction | null = null;
  private settingsHint?: Phaser.GameObjects.Text;

  constructor() {
    super('Game');
  }

  create(): void {
    this.tiles = [];
    this.numbers = [];
    this.markVisuals = [];
    this.barrierVisuals = [];
    this.views = [];
    this.hpCells = [];
    this.overlay = [];
    this.hover = null;
    this.dead = false;
    this.phase = 'menu';
    this.menuObjects = [];
    this.settingsObjects = [];
    this.keyTexts = {};
    this.bindingAction = null;
    this.aiLevels = ['normal', 'normal', 'easy'];
    this.elapsed = 0;
    this.nextRing = 0;
    this.warnedRing = -1;
    this.lastTimerSec = -1;

    const seed = (Math.random() * 0xffffffff) >>> 0;
    this.rng = rngFromSeed(seed);
    this.board = createBoard(
      GRID,
      Math.round(GRID * GRID * INITIAL_BOMB_RATIO),
      this.rng,
      SAFE_ZONES,
    );

    this.makeSparkTexture();
    this.drawBoard();
    this.createParticles();
    this.warningGfx = this.add.graphics().setDepth(8).setVisible(false);
    this.createHud();
    this.bindInput();

    this.showMenu();
  }

  // ---------- 开局菜单 ----------

  private showMenu(): void {
    // 不透明底：菜单期间完全看不到下面的棋盘
    const shade = this.add
      .rectangle(VIEW.width / 2, VIEW.height / 2, VIEW.width, VIEW.height, 0x0a1016, 1)
      .setDepth(70);

    const title = this.add
      .text(VIEW.width / 2, 132, '扫雷炸弹人', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '52px',
        color: '#e6edf3',
      })
      .setOrigin(0.5)
      .setDepth(71);

    const sub = this.add
      .text(VIEW.width / 2, 182, '选择模式', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '20px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(71);

    this.menuObjects.push(shade, title, sub);

    const options: Array<{
      key: string;
      name: string;
      desc: string;
      color: string;
      levels: AiLevel[];
      spawns: Array<{ x: number; y: number }>;
    }> = [
      {
        key: '1',
        name: '简单',
        desc: '4 人混战 · 3 个行动更慢的 AI',
        color: '#4ade80',
        levels: ['easy', 'easy', 'easy'],
        spawns: FOUR_SPAWNS,
      },
      {
        key: '2',
        name: '普通',
        desc: '4 人混战 · 3 个正常节奏的 AI',
        color: '#6ee7ff',
        levels: ['normal', 'normal', 'normal'],
        spawns: FOUR_SPAWNS,
      },
      {
        key: '3',
        name: '混合',
        desc: '4 人混战 · 2 普通 + 1 简单',
        color: '#ffd166',
        levels: ['normal', 'normal', 'easy'],
        spawns: FOUR_SPAWNS,
      },
      {
        key: '4',
        name: '单挑 · 普通',
        desc: '你 vs 1 个普通 AI',
        color: '#ff9f68',
        levels: ['normal'],
        spawns: DUEL_SPAWNS,
      },
      {
        key: '5',
        name: '单挑 · 简单',
        desc: '你 vs 1 个行动更慢的 AI',
        color: '#c084fc',
        levels: ['easy'],
        spawns: DUEL_SPAWNS,
      },
    ];

    options.forEach((opt, i) => {
      this.makeMenuButton(260 + i * 82, opt.key, opt.name, opt.desc, opt.color, () =>
        this.startMatch(opt.levels, opt.spawns),
      );
    });

    // 规则说明
    const hcx = VIEW.width / 2;
    const helpBg = this.add
      .rectangle(hcx, 664, 560, 52, 0x131c25)
      .setStrokeStyle(2, 0x2a3a4a)
      .setDepth(71)
      .setInteractive({ useHandCursor: true });
    helpBg.on('pointerover', () => helpBg.setFillStyle(0x1b2733).setStrokeStyle(2, 0x4a6480));
    helpBg.on('pointerout', () => helpBg.setFillStyle(0x131c25).setStrokeStyle(2, 0x2a3a4a));
    helpBg.on('pointerdown', () => this.openHelp());
    const helpText = this.add
      .text(hcx, 664, '规则说明（H）', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '18px',
        color: '#8fa3b8',
      })
      .setOrigin(0.5)
      .setDepth(72);
    this.menuObjects.push(helpBg, helpText);

    this.menuObjects.push(
      this.add
        .text(VIEW.width / 2, 724, '点击选项或按 1 – 5 开始 · C 键位设置', {
          fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
          fontSize: '15px',
          color: '#8fa3b8',
        })
        .setOrigin(0.5)
        .setDepth(71),
    );
  }

  private makeMenuButton(
    y: number,
    key: string,
    name: string,
    desc: string,
    color: string,
    onPick: () => void,
  ): void {
    const cx = VIEW.width / 2;
    const w = 560;
    const h = 78;

    const bg = this.add
      .rectangle(cx, y, w, h, 0x16202a)
      .setStrokeStyle(2, 0x33495e)
      .setDepth(71)
      .setInteractive({ useHandCursor: true });

    bg.on('pointerover', () => bg.setFillStyle(0x1f3040).setStrokeStyle(2, 0x5b7f9e));
    bg.on('pointerout', () => bg.setFillStyle(0x16202a).setStrokeStyle(2, 0x33495e));
    bg.on('pointerdown', onPick);

    const keyText = this.add
      .text(cx - w / 2 + 24, y, key, {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '26px',
        color: '#5b7f9e',
      })
      .setOrigin(0, 0.5)
      .setDepth(72);

    const nameText = this.add
      .text(cx - w / 2 + 64, y - 13, name, {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '26px',
        color,
      })
      .setOrigin(0, 0.5)
      .setDepth(72);

    const descText = this.add
      .text(cx - w / 2 + 64, y + 17, desc, {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '14px',
        color: COLORS.textDim,
      })
      .setOrigin(0, 0.5)
      .setDepth(72);

    this.menuObjects.push(bg, keyText, nameText, descText);
  }

  private startMatch(levels: AiLevel[], spawns: Array<{ x: number; y: number }>): void {
    this.aiLevels = levels;
    this.session = createSession(this.board, spawns);
    this.views = [];
    this.createPlayerViews();

    // 出生格翻开（不算首次探索）
    for (const p of this.session.players) {
      const c = cellOf(p);
      this.board.opened[idx(GRID, c.x, c.y)] = 1;
      this.session.revealed++;
      scanCell(this.session, c.x, c.y);
      this.renderReading(c.x, c.y);
    }

    for (const o of this.menuObjects) o.destroy();
    this.menuObjects = [];
    this.phase = 'playing';
    this.elapsed = 0;
    this.lastTimerSec = -1;
    this.refreshHints();
    this.updateHud();
  }

  // ---------- 键位设置 ----------

  private openSettings(): void {
    for (const o of this.menuObjects) o.destroy();
    this.menuObjects = [];
    this.settingsObjects = [];
    this.keyTexts = {};
    this.bindingAction = null;
    this.phase = 'keys';

    const cx = VIEW.width / 2;
    const shade = this.add
      .rectangle(cx, VIEW.height / 2, VIEW.width, VIEW.height, 0x0a1016, 1)
      .setDepth(70);
    const title = this.add
      .text(cx, 110, '键位设置', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '46px',
        color: '#e6edf3',
      })
      .setOrigin(0.5)
      .setDepth(71);
    const sub = this.add
      .text(cx, 160, '点击一行，然后按下新按键', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '15px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(71);
    this.settingsObjects.push(shade, title, sub);

    KEY_ACTIONS.forEach((action, i) => {
      const y = 230 + i * 84;
      const bg = this.add
        .rectangle(cx, y, 560, 66, 0x16202a)
        .setStrokeStyle(2, 0x33495e)
        .setDepth(71)
        .setInteractive({ useHandCursor: true });
      bg.on('pointerover', () => bg.setFillStyle(0x1f3040));
      bg.on('pointerout', () => bg.setFillStyle(0x16202a));
      bg.on('pointerdown', () => this.startRebind(action));

      const name = this.add
        .text(cx - 240, y, ACTION_NAMES[action], {
          fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
          fontSize: '24px',
          color: '#e6edf3',
        })
        .setOrigin(0, 0.5)
        .setDepth(72);

      const keyText = this.add
        .text(cx + 240, y, '', {
          fontFamily: 'ui-monospace, Consolas, monospace',
          fontSize: '24px',
          color: '#6ee7ff',
        })
        .setOrigin(1, 0.5)
        .setDepth(72);

      this.keyTexts[action] = keyText;
      this.settingsObjects.push(bg, name, keyText);
    });

    this.settingsHint = this.add
      .text(cx, 740, 'Esc 返回 · 键位自动保存', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '15px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(71);
    this.settingsObjects.push(this.settingsHint);

    this.refreshKeyTexts();
    this.input.keyboard?.on('keydown', this.onSettingsKey);
  }

  private closeSettings(): void {
    this.input.keyboard?.off('keydown', this.onSettingsKey);
    for (const o of this.settingsObjects) o.destroy();
    this.settingsObjects = [];
    this.keyTexts = {};
    this.bindingAction = null;
    this.phase = 'menu';
    this.showMenu();
  }

  private startRebind(action: KeyAction): void {
    if (this.bindingAction) return;
    this.bindingAction = action;
    this.refreshKeyTexts();
  }

  private refreshKeyTexts(): void {
    for (const action of KEY_ACTIONS) {
      const t = this.keyTexts[action];
      if (!t) continue;
      const active = this.bindingAction === action;
      t.setText(active ? '按下新键…' : this.keymap[action].label);
      t.setColor(active ? '#ffd166' : '#6ee7ff');
    }
  }

  private flashSettingsHint(msg: string): void {
    if (!this.settingsHint) return;
    this.settingsHint.setText(msg).setColor('#ff6b6b');
    this.time.delayedCall(1200, () => {
      if (this.phase !== 'keys') return;
      this.settingsHint?.setText('Esc 返回 · 键位自动保存').setColor(COLORS.textDim);
    });
  }

  private onSettingsKey = (event: KeyboardEvent): void => {
    if (this.phase !== 'keys') return;
    const code = event.keyCode;

    if (!this.bindingAction) {
      if (code === 27) this.closeSettings();
      return;
    }

    if (code === 27) {
      this.bindingAction = null;
      this.refreshKeyTexts();
      return;
    }

    if (RESERVED_CODES.has(code)) {
      this.flashSettingsHint('这个键被移动 / 菜单占用了');
      this.bindingAction = null;
      this.refreshKeyTexts();
      return;
    }

    const taken = KEY_ACTIONS.some(
      (k) => k !== this.bindingAction && this.keymap[k].code === code,
    );
    if (taken) {
      this.flashSettingsHint('这个键已经被其他技能占用');
      this.bindingAction = null;
      this.refreshKeyTexts();
      return;
    }

    this.keymap[this.bindingAction] = { code, label: keyLabel(code, event.key) };
    saveKeymap(this.keymap);
    this.applyKeymap();
    this.bindingAction = null;
    this.refreshKeyTexts();
  };

  // ---------- 规则说明 ----------

  private openHelp(): void {
    for (const o of this.menuObjects) o.destroy();
    this.menuObjects = [];
    this.phase = 'help';

    const cx = VIEW.width / 2;
    const shade = this.add
      .rectangle(cx, VIEW.height / 2, VIEW.width, VIEW.height, 0x0a1016, 1)
      .setDepth(70)
      .setInteractive();
    shade.on('pointerdown', () => this.closeHelp());

    const title = this.add
      .text(cx, 92, '玩法速查', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '42px',
        color: '#e6edf3',
      })
      .setOrigin(0.5)
      .setDepth(71);

    const sub = this.add
      .text(cx, 136, '点击任意处或按 Esc 返回', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '14px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(71);

    const lines = [
      '目标：抢分、互炸，缩圈到最后只剩一人。',
      '移动：WASD。进入未探明格要读条 0.35 秒，只翻开这一格。',
      '数字：显示周围 8 格的雷数，爆炸打乱后立刻刷新。',
      '踩雷：当场爆炸，中心掉 4 血，周围一小片雷被打乱。',
      '标记：左键标相邻格（标错 −2 血 / −2 分），右键引爆自己的标记。',
      '道具：路障 6 / 定点加雷 8 / 覆盖 25 / 随机加雷 10，积分上限 30。',
      '近战：空格，相邻 1 格掉 1 血并击退 1 格。',
      '缩圈：0:25 起每 25 秒塌一圈，圈内秒杀，塌到 5×5 停。',
    ];

    const texts: Phaser.GameObjects.GameObject[] = [shade, title, sub];
    lines.forEach((line, i) => {
      texts.push(
        this.add
          .text(110, 200 + i * 52, line, {
            fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
            fontSize: '16px',
            color: '#c9d6e2',
            wordWrap: { width: VIEW.width - 220 },
          })
          .setDepth(71),
      );
    });

    texts.push(
      this.add
        .text(cx, 700, '技能键位可在菜单里按 C 修改', {
          fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
          fontSize: '14px',
          color: COLORS.textDim,
        })
        .setOrigin(0.5)
        .setDepth(71),
    );

    this.menuObjects.push(...texts);
  }

  private closeHelp(): void {
    for (const o of this.menuObjects) o.destroy();
    this.menuObjects = [];
    this.phase = 'menu';
    this.showMenu();
  }

  // ---------- 构建 ----------

  private makeSparkTexture(): void {
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xffffff, 1);
    g.fillCircle(4, 4, 3.2);
    g.generateTexture('spark', 8, 8);
    g.destroy();
  }

  private drawBoard(): void {
    const bg = this.add.rectangle(VIEW.width / 2, VIEW.height / 2, BOARD + 24, BOARD + 24, 0x0e151d);
    bg.setStrokeStyle(1, 0x1f2b38);
    bg.setDepth(-1);

    for (let y = 0; y < GRID; y++) {
      this.tiles[y] = [];
      this.numbers[y] = [];
      this.markVisuals[y] = [];
      this.barrierVisuals[y] = [];
      for (let x = 0; x < GRID; x++) {
        const c = cellCenter(x, y);
        const tile = this.add.rectangle(c.x, c.y, CELL - 3, CELL - 3, COLORS.tileClosed);
        tile.setStrokeStyle(1, COLORS.tileClosedEdge);
        this.tiles[y][x] = tile;
        this.numbers[y][x] = null;
        this.markVisuals[y][x] = null;
        this.barrierVisuals[y][x] = null;
      }
    }
  }

  private createPlayerViews(): void {
    for (const p of this.session.players) {
      const color = PLAYER_COLORS[p.id] ?? 0xffffff;
      const glow = this.add.circle(0, 0, 19, color, 0.28).setBlendMode(Phaser.BlendModes.ADD);
      const body = this.add.circle(0, 0, 13, color);
      const core = this.add.circle(0, 0, 5, 0xffffff, 0.85);

      const hpW = CELL - 10;
      const hpBg = this.add.rectangle(0, -CELL / 2 + 3, hpW, 4, 0x000000, 0.55);
      const hpFill = this.add.rectangle(-hpW / 2, -CELL / 2 + 3, hpW, 4, color).setOrigin(0, 0.5);

      const children: Phaser.GameObjects.GameObject[] = [glow, body, core, hpBg, hpFill];
      if (p.id === HUMAN) {
        children.push(this.add.circle(0, 0, 16).setStrokeStyle(2, 0xffffff, 0.85));
      }

      const container = this.add
        .container(BOARD_ORIGIN.x + p.x * CELL, BOARD_ORIGIN.y + p.y * CELL, children)
        .setDepth(20);

      this.tweens.add({
        targets: glow,
        scale: 1.35,
        alpha: 0.12,
        duration: 900,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });

      const digBar = this.add
        .rectangle(0, 0, CELL - 14, 4, color)
        .setOrigin(0, 0.5)
        .setDepth(26)
        .setVisible(false);

      this.views.push({
        container,
        glow,
        hpFill,
        digBar,
        thinkMs: 0,
        markAge: 0,
        dir: { dx: 0, dy: 0 },
        lastCell: null,
        recent: [],
        dwellMs: 0,
        facing: { dx: 0, dy: -1 },
      });
    }
  }

  private createHud(): void {
    this.add
      .text(BOARD_ORIGIN.x, 32, 'HP', {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '13px',
        color: COLORS.textDim,
      })
      .setOrigin(0, 0.5)
      .setDepth(50);

    for (let i = 0; i < HP_MAX; i++) {
      const cell = this.add
        .rectangle(BOARD_ORIGIN.x + 28 + i * 26, 32, 22, 10, COLORS.hpOn)
        .setOrigin(0, 0.5)
        .setDepth(50);
      this.hpCells.push(cell);
    }

    this.scoreText = this.add
      .text(BOARD_ORIGIN.x + BOARD, 32, `积分 0/${POINTS_MAX}`, {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '16px',
        color: COLORS.text,
      })
      .setOrigin(1, 0.5)
      .setDepth(50);

    this.timerText = this.add
      .text(VIEW.width / 2, 32, this.formatTime(MATCH_MS), {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '22px',
        color: COLORS.text,
      })
      .setOrigin(0.5)
      .setDepth(50);

    this.aliveText = this.add
      .text(VIEW.width / 2, 56, '存活 4/4', {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '12px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(50);

    this.hoverOutline = this.add
      .rectangle(0, 0, CELL - 2, CELL - 2, 0xffffff, 0)
      .setStrokeStyle(2, COLORS.player, 0.9)
      .setDepth(15)
      .setVisible(false);

    this.controlsHint = this.add
      .text(VIEW.width / 2, BOARD_ORIGIN.y + BOARD + 14, this.controlsHintText(), {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '14px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(50);

    this.itemHint = this.add
      .text(VIEW.width / 2, BOARD_ORIGIN.y + BOARD + 38, this.itemHintText(), {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '13px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(50);
  }

  private controlsHintText(): string {
    return `WASD 移动 · ${this.keymap.melee.label} 近战 · 左键标记 · 右键引爆 · M 静音`;
  }

  private itemHintText(): string {
    const k = this.keymap;
    return `${k.barrier.label} 路障(${itemCost('barrier')}) · ${k.bomb.label} 定点雷(${itemCost('bomb')}) · ${k.cover.label} 覆盖(${itemCost('cover')}) · ${k.bombRandom.label} 随机雷(${itemCost('bombRandom')})`;
  }

  private refreshHints(): void {
    this.controlsHint?.setText(this.controlsHintText());
    this.itemHint?.setText(this.itemHintText());
  }

  private createParticles(): void {
    this.sparks = this.add.particles(0, 0, 'spark', {
      speed: { min: 90, max: 340 },
      angle: { min: 0, max: 360 },
      lifespan: { min: 260, max: 560 },
      scale: { start: 1.1, end: 0 },
      quantity: 24,
      blendMode: 'ADD',
      emitting: false,
    });
    this.sparks.setDepth(40);
  }

  private bindInput(): void {
    const kb = this.input.keyboard!;
    this.keys = {
      W: kb.addKey(Phaser.Input.Keyboard.KeyCodes.W),
      A: kb.addKey(Phaser.Input.Keyboard.KeyCodes.A),
      S: kb.addKey(Phaser.Input.Keyboard.KeyCodes.S),
      D: kb.addKey(Phaser.Input.Keyboard.KeyCodes.D),
    };
    this.menuKeys = [
      Phaser.Input.Keyboard.KeyCodes.ONE,
      Phaser.Input.Keyboard.KeyCodes.TWO,
      Phaser.Input.Keyboard.KeyCodes.THREE,
      Phaser.Input.Keyboard.KeyCodes.FOUR,
      Phaser.Input.Keyboard.KeyCodes.FIVE,
    ].map((code) => kb.addKey(code));
    this.keyM = kb.addKey(Phaser.Input.Keyboard.KeyCodes.M);
    this.keyC = kb.addKey(Phaser.Input.Keyboard.KeyCodes.C);
    this.keyH = kb.addKey(Phaser.Input.Keyboard.KeyCodes.H);
    this.keyEsc = kb.addKey(Phaser.Input.Keyboard.KeyCodes.ESC);
    this.createActionKeys();

    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (p.leftButtonDown()) this.onMark(p);
      else if (p.rightButtonDown()) this.onDetonate();
    });

    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const gx = Math.floor((p.worldX - BOARD_ORIGIN.x) / CELL);
      const gy = Math.floor((p.worldY - BOARD_ORIGIN.y) / CELL);
      if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) {
        this.hover = null;
        this.hoverOutline.setVisible(false);
        return;
      }
      this.hover = { x: gx, y: gy };
      const c = cellCenter(gx, gy);
      this.hoverOutline.setPosition(c.x, c.y).setVisible(true);
    });

    kb.on('keydown-R', () => {
      if (this.dead) this.scene.restart();
    });

    // 中文输入法开启时，WASD 会被输入法吃掉（keyCode 变成 229），
    // 这里用 event.code（物理键位）单独记一份状态，保证移动永远可用。
    const trackDown = (e: KeyboardEvent) => this.pressedCodes.add(e.code);
    const trackUp = (e: KeyboardEvent) => this.pressedCodes.delete(e.code);
    const clearKeys = () => this.pressedCodes.clear();
    window.addEventListener('keydown', trackDown);
    window.addEventListener('keyup', trackUp);
    window.addEventListener('blur', clearKeys);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      window.removeEventListener('keydown', trackDown);
      window.removeEventListener('keyup', trackUp);
      window.removeEventListener('blur', clearKeys);
    });
  }

  private createActionKeys(): void {
    const kb = this.input.keyboard!;
    this.keyMelee = kb.addKey(this.keymap.melee.code);
    this.keyBarrier = kb.addKey(this.keymap.barrier.code);
    this.keyBomb = kb.addKey(this.keymap.bomb.code);
    this.keyCover = kb.addKey(this.keymap.cover.code);
    this.keyRandom = kb.addKey(this.keymap.bombRandom.code);
  }

  /** 改完键位后重建按键对象（旧对象不再引用即可，避免误删菜单共用的键） */
  private applyKeymap(): void {
    this.createActionKeys();
    this.refreshHints();
  }

  // ---------- 每帧 ----------

  update(_time: number, delta: number): void {
    if (Phaser.Input.Keyboard.JustDown(this.keyM)) toggleMute();

    if (this.phase === 'menu') {
      const pick = this.menuKeys.findIndex((k) => Phaser.Input.Keyboard.JustDown(k));
      if (pick === 0) this.startMatch(['easy', 'easy', 'easy'], FOUR_SPAWNS);
      else if (pick === 1) this.startMatch(['normal', 'normal', 'normal'], FOUR_SPAWNS);
      else if (pick === 2) this.startMatch(['normal', 'normal', 'easy'], FOUR_SPAWNS);
      else if (pick === 3) this.startMatch(['normal'], DUEL_SPAWNS);
      else if (pick === 4) this.startMatch(['easy'], DUEL_SPAWNS);
      else if (Phaser.Input.Keyboard.JustDown(this.keyC)) this.openSettings();
      else if (Phaser.Input.Keyboard.JustDown(this.keyH)) this.openHelp();
      return;
    }

    if (this.phase === 'keys') return;

    if (this.phase === 'help') {
      if (Phaser.Input.Keyboard.JustDown(this.keyEsc)) this.closeHelp();
      return;
    }

    if (this.dead) return;

    this.elapsed += delta;
    this.updateClock();
    if (this.dead) return;

    if (!this.session.players[HUMAN].dig) {
      if (Phaser.Input.Keyboard.JustDown(this.keyBarrier)) this.onUseItem('barrier');
      else if (Phaser.Input.Keyboard.JustDown(this.keyBomb)) this.onUseItem('bomb');
      else if (Phaser.Input.Keyboard.JustDown(this.keyCover)) this.onUseItem('cover');
      else if (Phaser.Input.Keyboard.JustDown(this.keyRandom)) this.onUseItem('bombRandom');

      if (Phaser.Input.Keyboard.JustDown(this.keyMelee)) {
        const v = this.views[HUMAN];
        this.tryMelee(this.session.players[HUMAN], v.facing.dx, v.facing.dy);
      }
    }

    // delta 是毫秒；换算成秒，并夹住上限防止切后台回来一步穿墙
    const dt = Math.min(delta, 50) / 1000;
    for (const p of this.session.players) {
      if (this.dead) break;
      if (!p.alive) continue;
      if (p.markCooldown > 0) p.markCooldown -= delta;
      if (p.meleeCooldown > 0) p.meleeCooldown -= delta;

      if (p.dig) {
        this.advanceDig(p, delta);
        continue;
      }

      const dir = p.id === HUMAN ? this.humanDir() : this.aiDir(p, delta);
      this.movePlayer(p, dir.dx, dir.dy, dt);
    }

    this.syncViews();
    this.updateHud();
  }

  private humanDir(): { dx: number; dy: number } {
    const v = this.views[HUMAN];
    const held = (code: string) => this.pressedCodes.has(code) || this.keysDown(code);
    if (held('KeyW')) {
      v.facing = { dx: 0, dy: -1 };
      return v.facing;
    }
    if (held('KeyS')) {
      v.facing = { dx: 0, dy: 1 };
      return v.facing;
    }
    if (held('KeyA')) {
      v.facing = { dx: -1, dy: 0 };
      return v.facing;
    }
    if (held('KeyD')) {
      v.facing = { dx: 1, dy: 0 };
      return v.facing;
    }
    return { dx: 0, dy: 0 };
  }

  private keysDown(code: string): boolean {
    if (code === 'KeyW') return this.keys.W.isDown;
    if (code === 'KeyA') return this.keys.A.isDown;
    if (code === 'KeyS') return this.keys.S.isDown;
    if (code === 'KeyD') return this.keys.D.isDown;
    return false;
  }

  private movePlayer(p: PlayerState, dx: number, dy: number, dt: number): void {
    if (dx !== 0) p.y = Math.floor(p.y) + 0.5;
    else if (dy !== 0) p.x = Math.floor(p.x) + 0.5;
    else {
      p.x = Math.floor(p.x) + 0.5;
      p.y = Math.floor(p.y) + 0.5;
      return;
    }

    const speed =
      p.id === HUMAN ? SPEED : this.aiLevel(p.id) === 'easy' ? AI_SPEED_EASY : AI_SPEED;
    const step = speed * dt;
    const prevCx = Math.floor(p.x);
    const prevCy = Math.floor(p.y);

    const nx = Phaser.Math.Clamp(p.x + dx * step, 0.5, GRID - 0.5);
    const ny = Phaser.Math.Clamp(p.y + dy * step, 0.5, GRID - 0.5);
    const cx = Math.floor(nx);
    const cy = Math.floor(ny);

    if ((cx !== prevCx || cy !== prevCy) && !this.canStep(p, cx, cy)) {
      p.x = prevCx + 0.5;
      p.y = prevCy + 0.5;
      return;
    }

    p.x = nx;
    p.y = ny;
    if (cx !== prevCx || cy !== prevCy) {
      const view = this.views[p.id];
      view.lastCell = { x: prevCx, y: prevCy };
      view.recent.unshift(idx(GRID, cx, cy));
      if (view.recent.length > 4) view.recent.pop();
      view.dwellMs = 0;
      this.onEnterCell(p, cx, cy);
    }
  }

  private canStep(p: PlayerState, x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) return false;
    if (isBarrier(this.session, x, y) || isCollapsed(this.session, x, y)) return false;
    return !this.othersAt(p, x, y);
  }

  private othersAt(p: PlayerState, x: number, y: number): boolean {
    return this.session.players.some(
      (q) => q.alive && q.id !== p.id && Math.floor(q.x) === x && Math.floor(q.y) === y,
    );
  }

  private onEnterCell(p: PlayerState, cx: number, cy: number): void {
    if (isOpened(this.session, cx, cy)) {
      scanCell(this.session, cx, cy);
      this.renderReading(cx, cy);
      return;
    }

    p.x = cx + 0.5;
    p.y = cy + 0.5;

    if (hasBomb(this.session, cx, cy)) {
      this.detonateBomb(cx, cy, 'step');
      return;
    }

    p.dig = { x: cx, y: cy, t: 0 };
  }

  private advanceDig(p: PlayerState, delta: number): void {
    const d = p.dig!;
    d.t += delta;
    if (d.t < DIG_MS) return;

    p.dig = null;

    if (hasBomb(this.session, d.x, d.y)) {
      this.detonateBomb(d.x, d.y, 'step');
      return;
    }

    const result = openSafe(this.session, p.id, d.x, d.y);
    this.paintOpen(d.x, d.y);
    this.renderReading(d.x, d.y);
    sfxDig();
    if (result.score > 0) this.floatText(d.x, d.y, '+1', '#4ade80');
  }

  // ---------- 爆炸 / 伤害 ----------

  private detonateBomb(bx: number, by: number, source: 'step' | 'mark' = 'mark'): void {
    explodeAt(this.session, bx, by, this.rng);
    if (source === 'step') sfxStomp();
    else sfxExplosion();
    this.renderMark(bx, by);
    this.paintBoom(bx, by);
    this.boomFx(bx, by);
    this.cameras.main.flash(180, 90, 10, 14);

    this.applyBlast(bx, by);
    this.refreshAfterBlast();
    this.checkOutcome();
  }

  private applyBlast(bx: number, by: number): void {
    for (const p of this.session.players) {
      if (!p.alive) continue;
      const c = cellOf(p);
      const dmg = blastDamageTo(bx, by, c.x, c.y);
      if (dmg <= 0) continue;

      p.hp = Math.max(0, p.hp - dmg);
      this.floatText(c.x, c.y, `-${dmg}`, '#ff6b6b');

      if (p.hp <= 0) {
        p.alive = false;
        p.dig = null;
      }
    }
  }

  private refreshAfterBlast(): void {
    this.refreshAllReadings();
    for (const p of this.session.players) {
      if (!p.alive) continue;
      const c = cellOf(p);
      scanCell(this.session, c.x, c.y);
      this.renderReading(c.x, c.y);
    }
    this.updateHud();
  }

  // ---------- 标记 / 引爆 ----------

  private onMark(pointer: Phaser.Input.Pointer): void {
    if (this.phase !== 'playing' || this.dead) return;
    const p = this.session.players[HUMAN];
    if (p.dig || p.markCooldown > 0) return;

    const gx = Math.floor((pointer.worldX - BOARD_ORIGIN.x) / CELL);
    const gy = Math.floor((pointer.worldY - BOARD_ORIGIN.y) / CELL);
    if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) return;

    const pc = cellOf(p);
    const adjacent = (gx !== pc.x || gy !== pc.y) && Math.abs(gx - pc.x) <= 1 && Math.abs(gy - pc.y) <= 1;

    const res = markCell(this.session, HUMAN, gx, gy, adjacent);

    if (res.kind === 'marked') {
      this.renderMark(gx, gy);
      this.floatText(gx, gy, '已标记', '#ff4d4d');
      sfxMark();
    } else if (res.kind === 'cancelled') {
      this.renderMark(gx, gy);
    } else if (res.kind === 'no-bomb') {
      p.markCooldown = MARK_COOLDOWN;
      this.cameras.main.flash(120, 120, 10, 8);
      this.floatText(pc.x, pc.y, `-${WRONG_MARK_HP} 血`, '#ff6b6b');
      this.updateHud();
      if (res.killed) this.checkOutcome();
    }
  }

  private onDetonate(): void {
    if (this.phase !== 'playing' || this.dead) return;
    const p = this.session.players[HUMAN];
    if (p.dig) return;
    this.detonateMark(p);
  }

  private detonateMark(p: PlayerState): void {
    const mark = this.findOwnMark(p.id);
    if (!mark) return;
    this.detonateBomb(mark.x, mark.y, 'mark');
  }

  private tryMelee(p: PlayerState, dx: number, dy: number): boolean {
    const res = meleeAttack(this.session, p.id, dx, dy, this.elapsed);
    if (!res.hit) return false;

    const target = this.session.players[res.targetId!];
    const tc = cellOf(target);
    this.floatText(tc.x, tc.y, `-${MELEE_DAMAGE}`, '#ff6b6b');
    this.cameras.main.shake(90, 0.004);
    sfxMelee();
    this.updateHud();

    if (res.killed) this.checkOutcome();
    return true;
  }

  private findOwnMark(id: number): { x: number; y: number } | null {
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (this.session.marks[idx(GRID, x, y)] === id) return { x, y };
      }
    }
    return null;
  }

  // ---------- 道具 ----------

  private onUseItem(kind: ItemKind): void {
    if (this.phase !== 'playing' || this.dead) return;
    const p = this.session.players[HUMAN];
    if (p.dig) return;
    if (kind !== 'bombRandom' && !this.hover) return;

    const pc = cellOf(p);
    const x = this.hover?.x ?? pc.x;
    const y = this.hover?.y ?? pc.y;
    const adjacent =
      this.hover !== null && (x !== pc.x || y !== pc.y) && Math.abs(x - pc.x) <= 1 && Math.abs(y - pc.y) <= 1;

    const res = useItem(this.session, HUMAN, kind, x, y, adjacent);

    if (res.kind === 'ok') {
      if (kind === 'bomb' || kind === 'bombRandom') {
        this.refreshAllReadings();
        scanCell(this.session, pc.x, pc.y);
        this.renderReading(pc.x, pc.y);
      } else {
        this.applyItemVisual(kind, x, y);
      }
      this.updateHud();
      sfxItem();

      const name =
        kind === 'barrier'
          ? '路障'
          : kind === 'bomb'
            ? '定点雷'
            : kind === 'bombRandom'
              ? '随机雷'
              : '覆盖';
      const label =
        res.count !== undefined && res.count > 1
          ? `${name}×${res.count} -${res.spent}`
          : `${name} -${res.spent}`;
      const fx = kind === 'bombRandom' ? pc.x : x;
      const fy = kind === 'bombRandom' ? pc.y : y;
      this.floatText(fx, fy, label, '#4ade80');
    } else {
      const msg = {
        poor: '积分不足',
        adjacent: '目标太远',
        target: '目标格无效',
        occupied: '已被占用',
        full: '雷已满',
      }[res.reason];
      this.floatText(pc.x, pc.y, msg, '#ff9f68');
    }
  }

  private applyItemVisual(kind: ItemKind, x: number, y: number): void {
    if (kind === 'barrier') {
      this.renderBarrier(x, y);
    } else if (kind === 'cover') {
      this.applyCoverVisual(x, y);
    }
  }

  private applyCoverVisual(cx: number, cy: number): void {
    const x0 = Math.max(0, cx - COVER_RADIUS);
    const x1 = Math.min(GRID - 1, cx + COVER_RADIUS);
    const y0 = Math.max(0, cy - COVER_RADIUS);
    const y1 = Math.min(GRID - 1, cy + COVER_RADIUS);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (this.session.board.opened[idx(GRID, x, y)] !== 0) continue;
        if (isCollapsed(this.session, x, y)) continue;
        this.tiles[y][x].setFillStyle(COLORS.tileClosed).setStrokeStyle(1, COLORS.tileClosedEdge);
        const num = this.numbers[y][x];
        if (num) {
          num.destroy();
          this.numbers[y][x] = null;
        }
      }
    }
  }

  private renderBarrier(x: number, y: number): void {
    const c = cellCenter(x, y);
    const cont = this.add.container(c.x, c.y).setDepth(12);
    const wall = this.add.rectangle(0, 0, CELL - 6, CELL - 6, 0x35404d).setStrokeStyle(1, 0x8a97a5);
    const top = this.add.rectangle(0, -(CELL - 6) / 2 + 3, CELL - 12, 3, 0x4a5868);
    cont.add([wall, top]);
    this.barrierVisuals[y][x] = cont;
  }

  // ---------- 读数 / 标记的视觉 ----------

  private renderReading(x: number, y: number): void {
    const i = idx(GRID, x, y);
    const opened = this.session.board.opened[i] === 1;
    const existing = this.numbers[y][x];

    if (!opened) {
      if (existing) {
        existing.destroy();
        this.numbers[y][x] = null;
      }
      return;
    }

    if (this.session.stale[i] === 1) {
      if (existing) {
        existing.setText('?').setColor(COLORS.textDim);
      } else {
        this.numbers[y][x] = this.makeNumber(x, y, '?', COLORS.textDim);
      }
      return;
    }

    const v = this.session.readings[i];
    if (v <= 0) {
      if (existing) {
        existing.destroy();
        this.numbers[y][x] = null;
      }
      return;
    }

    const color = COLORS.number[v] ?? COLORS.text;
    if (existing) {
      existing.setText(String(v)).setColor(color);
    } else {
      this.numbers[y][x] = this.makeNumber(x, y, String(v), color);
    }
  }

  private makeNumber(x: number, y: number, label: string, color: string): Phaser.GameObjects.Text {
    const c = cellCenter(x, y);
    return this.add
      .text(c.x, c.y, label, {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '18px',
        color,
      })
      .setOrigin(0.5)
      .setDepth(10);
  }

  private renderMark(x: number, y: number): void {
    const owner = this.session.marks[idx(GRID, x, y)];
    const existing = this.markVisuals[y][x];

    if (owner === -1) {
      if (existing) {
        existing.destroy();
        this.markVisuals[y][x] = null;
      }
      return;
    }
    if (existing) return;

    const c = cellCenter(x, y);
    const color = PLAYER_COLORS[owner] ?? COLORS.danger;
    const cont = this.add.container(c.x, c.y).setDepth(21);
    const flag = this.add.circle(0, 0, 12, color, 0.92);
    const mark = this.add
      .text(0, -1, '!', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '15px',
        color: '#ffffff',
      })
      .setOrigin(0.5);
    cont.add([flag, mark]);
    this.markVisuals[y][x] = cont;
  }

  private refreshAllReadings(): void {
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        this.renderReading(x, y);
      }
    }
  }

  // ---------- 演出 ----------

  private paintOpen(x: number, y: number): void {
    this.tiles[y][x].setFillStyle(COLORS.tileOpen).setStrokeStyle(1, COLORS.tileOpenEdge);
  }

  private paintBoom(x: number, y: number): void {
    this.tiles[y][x].setFillStyle(COLORS.tileBoom).setStrokeStyle(1, COLORS.tileBoomEdge);
  }

  private floatText(x: number, y: number, label: string, color: string): void {
    const c = cellCenter(x, y);
    const text = this.add
      .text(c.x, c.y - 6, label, {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '18px',
        color,
      })
      .setOrigin(0.5)
      .setDepth(45);

    this.tweens.add({
      targets: text,
      y: c.y - 40,
      alpha: 0,
      duration: 650,
      ease: 'Quad.easeOut',
      onComplete: () => text.destroy(),
    });
  }

  private boomFx(gx: number, gy: number): void {
    const c = cellCenter(gx, gy);
    const beam = (2 * BLAST_RADIUS + 1) * CELL;

    const white = this.add
      .rectangle(VIEW.width / 2, VIEW.height / 2, VIEW.width, VIEW.height, 0xffffff, 0.7)
      .setDepth(48)
      .setBlendMode(Phaser.BlendModes.ADD);
    this.tweens.add({
      targets: white,
      alpha: 0,
      duration: 220,
      ease: 'Cubic.easeOut',
      onComplete: () => white.destroy(),
    });

    const outer = [
      this.add.rectangle(c.x, c.y, beam, 16, COLORS.spark, 0.9).setDepth(30).setBlendMode(Phaser.BlendModes.ADD),
      this.add.rectangle(c.x, c.y, 16, beam, COLORS.spark, 0.9).setDepth(30).setBlendMode(Phaser.BlendModes.ADD),
    ];
    const core = [
      this.add.rectangle(c.x, c.y, beam, 6, 0xffffff, 1).setDepth(31).setBlendMode(Phaser.BlendModes.ADD),
      this.add.rectangle(c.x, c.y, 6, beam, 0xffffff, 1).setDepth(31).setBlendMode(Phaser.BlendModes.ADD),
    ];

    outer[0].setScale(0.06, 1);
    outer[1].setScale(1, 0.06);
    core[0].setScale(0.06, 1);
    core[1].setScale(1, 0.06);

    this.tweens.add({ targets: outer[0], scaleX: 1, duration: 150, ease: 'Cubic.easeOut' });
    this.tweens.add({ targets: outer[1], scaleY: 1, duration: 150, ease: 'Cubic.easeOut' });
    this.tweens.add({ targets: core[0], scaleX: 1, duration: 110, ease: 'Cubic.easeOut' });
    this.tweens.add({ targets: core[1], scaleY: 1, duration: 110, ease: 'Cubic.easeOut' });

    this.tweens.add({
      targets: [...outer, ...core],
      alpha: 0,
      delay: 130,
      duration: 300,
      ease: 'Quad.easeOut',
      onComplete: () => {
        outer.forEach((o) => o.destroy());
        core.forEach((o) => o.destroy());
      },
    });

    const ring = this.add
      .circle(c.x, c.y, CELL * 0.5, 0xffffff, 0)
      .setStrokeStyle(4, COLORS.spark, 1)
      .setDepth(29)
      .setBlendMode(Phaser.BlendModes.ADD);
    this.tweens.add({
      targets: ring,
      scale: 6,
      alpha: 0,
      duration: 420,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });

    this.sparks.emitParticleAt(c.x, c.y, 48);
    this.cameras.main.shake(300, 0.016);
    this.cameras.main.zoom = 1.045;
    this.tweens.add({ targets: this.cameras.main, zoom: 1, duration: 260, ease: 'Quad.easeOut' });
  }

  // ---------- AI ----------

  private aiLevel(id: number): AiLevel {
    return this.aiLevels[id - 1] ?? 'normal';
  }

  private aiDir(p: PlayerState, delta: number): { dx: number; dy: number } {
    const v = this.views[p.id];
    v.thinkMs += delta;
    v.markAge += delta;
    v.dwellMs += delta;

    // 只在「站在格子中间」时重新决策，避免半个身子来回抖
    const cx = Math.floor(p.x);
    const cy = Math.floor(p.y);
    const centered = Math.abs(p.x - (cx + 0.5)) < 0.12 && Math.abs(p.y - (cy + 0.5)) < 0.12;
    const thinkThreshold = this.aiLevel(p.id) === 'easy' ? AI_THINK_MS_EASY : AI_THINK_MS;
    if (!centered || v.thinkMs < thinkThreshold) return v.dir;

    v.thinkMs = 0;
    v.dir = this.aiDecide(p);
    return v.dir;
  }

  private aiDecide(p: PlayerState): { dx: number; dy: number } {
    const c = cellOf(p);
    scanCell(this.session, c.x, c.y);
    const raw = this.session.readings[idx(GRID, c.x, c.y)];
    const reading = raw < 0 ? 0 : raw;
    const view = this.views[p.id];

    // 1. 手上的标记：能炸到人且自己安全就引爆；自己在十字上就先跑
    const ownMark = this.findOwnMark(p.id);
    if (ownMark) {
      const selfDmg = blastDamageTo(ownMark.x, ownMark.y, c.x, c.y);
      const enemyHit = this.session.players.some((q) => {
        if (q.id === p.id || !q.alive) return false;
        const qc = cellOf(q);
        return blastDamageTo(ownMark.x, ownMark.y, qc.x, qc.y) > 0;
      });
      if (selfDmg === 0 && (enemyHit || view.markAge > 2500)) {
        this.detonateMark(p);
        return { dx: 0, dy: 0 };
      }
      if (selfDmg > 0) return this.escapeCross(p, ownMark);
    }

    // 贴身先打一拳
    if (this.aiMelee(p)) return { dx: 0, dy: 0 };

    // 2. 用「读数 - 已知雷」推演
    const marked = this.markedNeighbors8(c.x, c.y);
    const unknown = this.unknownNeighbors8(c.x, c.y);
    const bombsLeft = reading - marked.length;

    if (!ownMark && bombsLeft > 0 && bombsLeft === unknown.length && unknown.length > 0) {
      const t = unknown[Math.floor(Math.random() * unknown.length)];
      if (markCell(this.session, p.id, t.x, t.y, true).kind === 'marked') {
        this.renderMark(t.x, t.y);
        view.markAge = 0;
        return { dx: 0, dy: 0 };
      }
    }

    // 3. 邻格推演：用周围已翻开格的读数反推这一格是安全还是雷
    const adj4 = this.adjacentUnexplored4(c.x, c.y)
      .filter((n) => this.canStep(p, n.x, n.y))
      .filter((n) => !this.onCross(ownMark, n.x, n.y));

    if (!ownMark) {
      const bomb = adj4.find((n) => this.deduceCell(n.x, n.y) === 'bomb');
      if (bomb) {
        if (markCell(this.session, p.id, bomb.x, bomb.y, true).kind === 'marked') {
          this.renderMark(bomb.x, bomb.y);
          view.markAge = 0;
          return { dx: 0, dy: 0 };
        }
      }
    }

    const knownSafe = adj4.find((n) => this.deduceCell(n.x, n.y) === 'safe');
    if (knownSafe) return this.dirTo(c, knownSafe);

    // 死循环保护：刚走完 A→B→A，就强制在原地开一格
    const looping = view.recent.length >= 3 && view.recent[2] === view.recent[0];
    if (looping && adj4.length > 0) {
      return this.dirTo(c, adj4[Math.floor(Math.random() * adj4.length)]);
    }

    if (adj4.length > 0) {
      if (bombsLeft === 0) {
        return this.dirTo(c, adj4[Math.floor(Math.random() * adj4.length)]);
      }

      const safer = this.openedNeighbors4(p).filter((n) => {
        if (this.sameCell(n, view.lastCell)) return false;
        if (this.onCross(ownMark, n.x, n.y)) return false;
        // 死胡同不回去：退过去也得有活干，否则就在原地挖
        if (this.adjacentUnexplored4(n.x, n.y).length === 0) return false;
        const r = this.readingAt(n.x, n.y);
        return r >= 0 && r < reading;
      });
      if (safer.length > 0) {
        return this.dirTo(c, safer[Math.floor(Math.random() * safer.length)]);
      }

      // 没有更安全的前沿：先原地观察一会儿，别直接送死
      if (view.dwellMs < AI_RISK_WAIT_MS) return { dx: 0, dy: 0 };
      return this.dirTo(c, adj4[Math.floor(Math.random() * adj4.length)]);
    }

    // 4. 不靠前沿：BFS 去最近的探索点
    const step = this.bfsTowardFrontier(p);
    if (step) return step;

    // 5. 真的没有前沿了：手上有旗就炸掉开路，否则原地等（别在已探明格来回踱步）
    if (ownMark && blastDamageTo(ownMark.x, ownMark.y, c.x, c.y) === 0) {
      this.detonateMark(p);
    }
    return { dx: 0, dy: 0 };
  }

  private readingAt(x: number, y: number): number {
    const i = idx(GRID, x, y);
    if (this.session.board.opened[i] !== 1) return -1;
    if (this.session.stale[i] === 1) return -1;
    return this.session.readings[i];
  }

  /** 用周围已翻开格的读数反推某格：能确定安全 / 能确定是雷 / 不知道 */
  private deduceCell(x: number, y: number): 'safe' | 'bomb' | 'unknown' {
    let verdict: 'safe' | 'bomb' | 'unknown' = 'unknown';

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const cx = x + dx;
        const cy = y + dy;
        if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) continue;
        const ci = idx(GRID, cx, cy);
        if (this.session.board.opened[ci] !== 1) continue;
        if (this.session.stale[ci] === 1) continue;

        const reading = this.session.readings[ci];
        if (reading < 0) continue;

        const marked = this.markedNeighbors8(cx, cy).length;
        const unknown = this.unknownNeighbors8(cx, cy).length;
        const left = reading - marked;

        if (left === 0 && unknown > 0) return 'safe';
        if (left > 0 && left === unknown) verdict = 'bomb';
      }
    }

    return verdict;
  }

  private sameCell(a: { x: number; y: number }, b: { x: number; y: number } | null): boolean {
    if (!b) return false;
    return a.x === b.x && a.y === b.y;
  }

  /** 某格是否在自己标记的雷的十字爆炸范围内 */
  private onCross(mark: { x: number; y: number } | null, x: number, y: number): boolean {
    if (!mark) return false;
    return blastDamageTo(mark.x, mark.y, x, y) > 0;
  }

  /** 身边有敌人就打一拳，返回是否真的打中了 */
  private aiMelee(p: PlayerState): boolean {
    if (p.meleeCooldown > 0) return false;
    const c = cellOf(p);
    for (const [dx, dy] of DIRS4) {
      const enemy = this.session.players.find(
        (q) =>
          q.alive &&
          q.id !== p.id &&
          Math.floor(q.x) === c.x + dx &&
          Math.floor(q.y) === c.y + dy,
      );
      if (enemy && this.tryMelee(p, dx, dy)) return true;
    }
    return false;
  }

  private escapeCross(p: PlayerState, mark: { x: number; y: number }): { dx: number; dy: number } {
    const c = cellOf(p);
    const options: Array<{ dx: number; dy: number }> = [];
    if (c.y === mark.y) options.push({ dx: 0, dy: 1 }, { dx: 0, dy: -1 });
    else if (c.x === mark.x) options.push({ dx: 1, dy: 0 }, { dx: -1, dy: 0 });

    for (const o of options) {
      if (this.canWalk(p, c.x + o.dx, c.y + o.dy)) return o;
    }
    for (const o of options) {
      if (this.canStep(p, c.x + o.dx, c.y + o.dy)) return o;
    }
    return { dx: 0, dy: 0 };
  }

  private dirTo(c: { x: number; y: number }, t: { x: number; y: number }): { dx: number; dy: number } {
    return { dx: Math.sign(t.x - c.x), dy: Math.sign(t.y - c.y) };
  }

  private canWalk(p: PlayerState, x: number, y: number): boolean {
    if (!this.canStep(p, x, y)) return false;
    return isOpened(this.session, x, y);
  }

  private bfsTowardFrontier(p: PlayerState): { dx: number; dy: number } | null {
    const start = cellOf(p);
    const seen = new Set<number>([idx(GRID, start.x, start.y)]);
    const queue: Array<{ x: number; y: number; dx: number; dy: number }> = [];

    for (const [dx, dy] of DIRS4) {
      const nx = start.x + dx;
      const ny = start.y + dy;
      if (!this.canWalk(p, nx, ny)) continue;
      const ni = idx(GRID, nx, ny);
      if (seen.has(ni)) continue;
      seen.add(ni);
      queue.push({ x: nx, y: ny, dx, dy });
    }

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (this.adjacentUnexplored4(cur.x, cur.y).length > 0) {
        return { dx: cur.dx, dy: cur.dy };
      }
      for (const [dx, dy] of DIRS4) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (!this.canWalk(p, nx, ny)) continue;
        const ni = idx(GRID, nx, ny);
        if (seen.has(ni)) continue;
        seen.add(ni);
        queue.push({ x: nx, y: ny, dx: cur.dx, dy: cur.dy });
      }
    }
    return null;
  }

  private adjacentUnexplored4(x: number, y: number): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = [];
    for (const [dx, dy] of DIRS4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const i = idx(GRID, nx, ny);
      if (this.session.board.opened[i] === 1) continue;
      if (this.session.collapsed[i] === 1) continue;
      if (this.session.barriers[i] === 1) continue;
      if (this.session.marks[i] !== -1) continue;
      out.push({ x: nx, y: ny });
    }
    return out;
  }

  private unknownNeighbors8(x: number, y: number): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const i = idx(GRID, nx, ny);
        if (this.session.board.opened[i] === 1) continue;
        if (this.session.collapsed[i] === 1) continue;
        if (this.session.barriers[i] === 1) continue;
        if (this.session.marks[i] !== -1) continue;
        out.push({ x: nx, y: ny });
      }
    }
    return out;
  }

  private markedNeighbors8(x: number, y: number): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        if (this.session.marks[idx(GRID, nx, ny)] !== -1) out.push({ x: nx, y: ny });
      }
    }
    return out;
  }

  private openedNeighbors4(p: PlayerState): Array<{ x: number; y: number }> {
    const c = cellOf(p);
    const out: Array<{ x: number; y: number }> = [];
    for (const [dx, dy] of DIRS4) {
      const nx = c.x + dx;
      const ny = c.y + dy;
      if (this.canWalk(p, nx, ny)) out.push({ x: nx, y: ny });
    }
    return out;
  }

  // ---------- 计时 / 塌陷 / 结算 ----------

  private formatTime(ms: number): string {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  private updateClock(): void {
    const remain = MATCH_MS - this.elapsed;
    const sec = Math.ceil(Math.max(0, remain) / 1000);
    if (sec !== this.lastTimerSec) {
      this.lastTimerSec = sec;
      this.timerText.setText(this.formatTime(remain));
      this.timerText.setColor(sec <= 30 ? '#ff6b6b' : COLORS.text);
    }

    if (this.elapsed >= MATCH_MS) {
      this.finishByTime();
      return;
    }

    const maxRing = Math.floor((GRID - COLLAPSE_MIN_ARENA) / 2) - 1;
    while (
      this.nextRing <= maxRing &&
      this.elapsed >= COLLAPSE_START_MS + this.nextRing * COLLAPSE_INTERVAL_MS
    ) {
      this.collapseRingNow(this.nextRing);
      if (this.dead) return;
      this.nextRing++;
    }

    if (this.nextRing <= maxRing) {
      const t = COLLAPSE_START_MS + this.nextRing * COLLAPSE_INTERVAL_MS;
      if (this.elapsed >= t - COLLAPSE_WARN_MS && this.elapsed < t) {
        this.showRingWarning(this.nextRing);
      } else {
        this.hideRingWarning();
      }
    } else {
      this.hideRingWarning();
    }
  }

  private finishByTime(): void {
    const alive = alivePlayers(this.session);
    if (alive.length === 0) {
      this.endGame('同归于尽', '雷区没有赢家', '#ff9f68');
      return;
    }

    let best = alive[0];
    for (const p of alive) {
      if (p.hp > best.hp || (p.hp === best.hp && p.points > best.points)) best = p;
    }

    if (best.id === HUMAN) {
      this.endGame('你活到了最后', `时间到 · 得分 ${best.points}`, '#4ade80', true);
    } else {
      this.endGame('你输了', `时间到 · ${best.id} 号 AI 撑得更好`, '#ff9f68');
    }
  }

  private showRingWarning(ring: number): void {
    if (this.warnedRing === ring) return;
    this.warnedRing = ring;

    const g = this.warningGfx;
    g.clear();
    g.fillStyle(COLORS.danger, 0.4);
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (ringOf(GRID, x, y) !== ring) continue;
        const c = cellCenter(x, y);
        g.fillRect(c.x - CELL / 2 + 1, c.y - CELL / 2 + 1, CELL - 2, CELL - 2);
      }
    }
    g.setVisible(true).setAlpha(0.3);

    this.warningTween?.stop();
    this.warningTween = this.tweens.add({
      targets: g,
      alpha: 0.9,
      duration: 280,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }

  private hideRingWarning(): void {
    if (this.warnedRing === -1) return;
    this.warnedRing = -1;
    this.warningTween?.stop();
    this.warningTween = undefined;
    this.warningGfx.clear();
    this.warningGfx.setVisible(false).setAlpha(1);
  }

  private collapseRingNow(ring: number): void {
    const res = collapseRing(this.session, ring);

    for (const { x, y } of res.cells) {
      this.tiles[y][x].setFillStyle(0x05070a).setStrokeStyle(1, 0x0f151b);
      const num = this.numbers[y][x];
      if (num) {
        num.destroy();
        this.numbers[y][x] = null;
      }
      const mv = this.markVisuals[y][x];
      if (mv) {
        mv.destroy();
        this.markVisuals[y][x] = null;
      }
      const bv = this.barrierVisuals[y][x];
      if (bv) {
        bv.destroy();
        this.barrierVisuals[y][x] = null;
      }
    }

    this.hideRingWarning();
    sfxCollapse();
    this.cameras.main.shake(220, 0.009);
    this.refreshAfterBlast();
    this.checkOutcome();
  }

  private syncViews(): void {
    for (const p of this.session.players) {
      const v = this.views[p.id];
      if (!p.alive) {
        v.container.setVisible(false);
        v.digBar.setVisible(false);
        continue;
      }

      v.container.setVisible(true);
      v.container.setPosition(BOARD_ORIGIN.x + p.x * CELL, BOARD_ORIGIN.y + p.y * CELL);
      v.hpFill.setScale(Math.max(0, p.hp / HP_MAX), 1);

      if (p.dig) {
        const c = cellCenter(p.dig.x, p.dig.y);
        v.digBar
          .setVisible(true)
          .setPosition(c.x - (CELL - 14) / 2, c.y + CELL / 2 - 6)
          .setScale(Math.min(1, p.dig.t / DIG_MS), 1);
      } else {
        v.digBar.setVisible(false);
      }
    }
  }

  private updateHud(): void {
    const human = this.session.players[HUMAN];
    for (let i = 0; i < this.hpCells.length; i++) {
      this.hpCells[i].setFillStyle(i < human.hp ? COLORS.hpOn : COLORS.hpOff);
    }
    this.scoreText.setText(`积分 ${human.points}/${POINTS_MAX}`);
    this.aliveText.setText(`存活 ${alivePlayers(this.session).length}/${this.session.players.length}`);
  }

  private checkOutcome(): void {
    if (this.dead) return;

    const human = this.session.players[HUMAN];
    if (!human.alive) {
      this.endGame('你倒下了', `得分 ${human.points}`, '#ff6b6b');
      return;
    }

    if (alivePlayers(this.session).length <= 1) {
      this.endGame('你赢了', `把 ${this.session.players.length - 1} 个 AI 全清掉了 · 得分 ${human.points}`, '#4ade80', true);
    }
  }

  private endGame(title: string, sub: string, color: string, win = false): void {
    if (this.dead) return;
    this.dead = true;
    this.phase = 'over';
    for (const p of this.session.players) p.dig = null;
    for (const v of this.views) v.digBar.setVisible(false);
    this.hideRingWarning();
    if (win) sfxWin();
    else sfxLose();

    const shade = this.add
      .rectangle(VIEW.width / 2, VIEW.height / 2, VIEW.width, VIEW.height, 0x05070a, 0.78)
      .setDepth(60);
    const t1 = this.add
      .text(VIEW.width / 2, VIEW.height / 2 - 46, title, {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '46px',
        color,
      })
      .setOrigin(0.5)
      .setDepth(61);
    const t2 = this.add
      .text(VIEW.width / 2, VIEW.height / 2 + 24, sub, {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '18px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(61);
    const t3 = this.add
      .text(VIEW.width / 2, VIEW.height / 2 + 60, '按 R 重来', {
        fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
        fontSize: '15px',
        color: COLORS.textDim,
      })
      .setOrigin(0.5)
      .setDepth(61);

    this.overlay.push(shade, t1, t2, t3);
  }
}
