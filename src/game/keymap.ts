/**
 * 技能键位：默认值、读取/保存（localStorage）、按键名转换。
 * 鼠标（标记/引爆）不参与自定义。
 */

export type KeyAction = 'melee' | 'barrier' | 'bomb' | 'cover' | 'bombRandom';

export interface KeyBinding {
  code: number;
  label: string;
}

export type Keymap = Record<KeyAction, KeyBinding>;

export const KEY_ACTIONS: KeyAction[] = ['melee', 'barrier', 'bomb', 'cover', 'bombRandom'];

export const ACTION_NAMES: Record<KeyAction, string> = {
  melee: '近战',
  barrier: '路障',
  bomb: '定点加雷',
  cover: '覆盖',
  bombRandom: '随机加雷',
};

export const DEFAULT_KEYMAP: Keymap = {
  melee: { code: 32, label: '空格' },
  barrier: { code: 49, label: '1' },
  bomb: { code: 50, label: '2' },
  cover: { code: 51, label: '3' },
  bombRandom: { code: 52, label: '4' },
};

/** 移动、菜单、静音等占用的键，不允许绑给技能（Esc / W A S D / M / C / R） */
export const RESERVED_CODES = new Set([27, 67, 68, 65, 83, 87, 77, 72, 82]);

const STORAGE_KEY = 'mine-bomber.keymap.v1';

export function cloneDefault(): Keymap {
  return {
    melee: { ...DEFAULT_KEYMAP.melee },
    barrier: { ...DEFAULT_KEYMAP.barrier },
    bomb: { ...DEFAULT_KEYMAP.bomb },
    cover: { ...DEFAULT_KEYMAP.cover },
    bombRandom: { ...DEFAULT_KEYMAP.bombRandom },
  };
}

export function loadKeymap(): Keymap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefault();
    const parsed = JSON.parse(raw) as Partial<Keymap>;
    const out = cloneDefault();
    for (const action of KEY_ACTIONS) {
      const b = parsed[action];
      if (b && typeof b.code === 'number') {
        out[action] = { code: b.code, label: typeof b.label === 'string' ? b.label : '?' };
      }
    }
    return out;
  } catch {
    return cloneDefault();
  }
}

export function saveKeymap(map: Keymap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // file:// 或隐私模式下可能不可用，忽略即可
  }
}

export function keyLabel(code: number, key: string): string {
  if (code === 32) return '空格';
  if (code === 27) return 'Esc';
  if (code === 13) return '回车';
  if (code === 16) return 'Shift';
  if (code === 17) return 'Ctrl';
  if (code === 18) return 'Alt';
  if (key && key.length === 1) return key.toUpperCase();
  return key || `#${code}`;
}
