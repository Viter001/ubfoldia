export type ThemeId =
  | 'tui-lime'
  | 'tui-amber'
  | 'claude-paper'
  | 'porcelain-cyan'
  | 'wuling-jade'
  | 'tui-ice'
  | 'tokyo-night'
  | 'rose-pine';

export type ThemeOption = {
  id: ThemeId;
  name: string;
  description: string;
  mode: 'dark' | 'light';
  swatches: [string, string, string, string];
  native: { background: string; overlay: string; symbol: string };
};

export const THEMES: readonly ThemeOption[] = [
  {
    id: 'tui-lime',
    name: 'TUI 酸黄',
    description: '工业冷炭黑、清脆冷白字与酸黄主色，醒目利落',
    mode: 'dark',
    swatches: ['#111315', '#eef0ec', '#dfff00', '#47d6a5'],
    native: { background: '#111315', overlay: '#111315', symbol: '#eef0ec' },
  },
  {
    id: 'tui-amber',
    name: 'TUI 琥珀',
    description: '暖炭黑底、琥珀主色，保留终端感且去除冷绿杂色',
    mode: 'dark',
    swatches: ['#0b0a09', '#f2ead8', '#ffb000', '#e3a765'],
    native: { background: '#12100e', overlay: '#12100e', symbol: '#f2ead8' },
  },
  {
    id: 'claude-paper',
    name: 'Claude 暖纸',
    description: '象牙纸底、赤陶主色与浅底高对比连线，暖调日间配色',
    mode: 'light',
    swatches: ['#ece7dd', '#27231e', '#b8583c', '#2e7861'],
    native: { background: '#f4f0e8', overlay: '#f4f0e8', symbol: '#27231e' },
  },
  {
    id: 'porcelain-cyan',
    name: '冰瓷青白',
    description: '冷瓷白底、墨黑字与冰青主色，清爽克制的工业浅色',
    mode: 'light',
    swatches: ['#e5ebec', '#121a1c', '#0f9696', '#1a8f63'],
    native: { background: '#eef2f3', overlay: '#eef2f3', symbol: '#121a1c' },
  },
  {
    id: 'wuling-jade',
    name: '武陵青岚',
    description: '深墨山岚底、翡翠青绿与云岚白字，通透高辨识度',
    mode: 'dark',
    swatches: ['#0c1211', '#e6f0ec', '#3be396', '#68d8d6'],
    native: { background: '#111917', overlay: '#111917', symbol: '#e6f0ec' },
  },
  {
    id: 'tui-ice',
    name: 'TUI 冰蓝',
    description: '蓝图冷钢底、工程天蓝与银白字，冷静锐利的工业暗色',
    mode: 'dark',
    swatches: ['#0d1319', '#e7f0f7', '#33bdf7', '#66e0c8'],
    native: { background: '#121a22', overlay: '#121a22', symbol: '#e7f0f7' },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night 蓝紫',
    description: '深邃靛夜底、星辉蓝紫主色，高对比通透夜间编辑',
    mode: 'dark',
    swatches: ['#11131d', '#d7dffa', '#7fa8ff', '#c88ef7'],
    native: { background: '#161926', overlay: '#161926', symbol: '#d7dffa' },
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine 暮紫',
    description: '深渊暮紫底、灰粉与雾蓝，柔和通透低刺激',
    mode: 'dark',
    swatches: ['#12101c', '#ebe8f7', '#ebbcba', '#9ccfd8'],
    native: { background: '#171423', overlay: '#171423', symbol: '#ebe8f7' },
  },
];

export const DEFAULT_THEME: ThemeId = 'tui-lime';
export const THEME_STORAGE_KEY = 'ubfoldia.theme';
export const THEME_STORAGE_VERSION_KEY = 'ubfoldia.theme.version';
export const THEME_STORAGE_VERSION = '2';

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value);
}

type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): ThemeStorage | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage;
}

export function themeById(id: ThemeId): ThemeOption {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

export function loadTheme(storage: ThemeStorage | null = defaultStorage()): ThemeId {
  try {
    const stored = storage?.getItem(THEME_STORAGE_KEY);
    if (!isThemeId(stored)) return DEFAULT_THEME;
    if (storage?.getItem(THEME_STORAGE_VERSION_KEY) === THEME_STORAGE_VERSION) return stored;
    // The first theme release wrote the old amber default into storage on
    // startup. Migrate that value once; themes explicitly chosen from the
    // settings window still survive this fallback.
    return stored === 'tui-amber' ? DEFAULT_THEME : stored;
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(
  theme: ThemeId,
  root: { dataset: Record<string, string | undefined> } | null = typeof document === 'undefined'
    ? null
    : document.documentElement,
  storage: ThemeStorage | null = defaultStorage(),
): ThemeId {
  if (root) root.dataset.theme = theme;
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
    storage?.setItem(THEME_STORAGE_VERSION_KEY, THEME_STORAGE_VERSION);
  } catch {
    // A blocked localStorage must not break theme switching in this session.
  }
  return theme;
}
