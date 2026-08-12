export type VsCodeThemeClass = 'vscode-light' | 'vscode-dark';

function parseRgbChannels(color: string): [number, number, number] | null {
  const hex = color.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const fullHex = hex.length === 3 ? [...hex].map((char) => `${char}${char}`).join('') : hex;
    return [
      Number.parseInt(fullHex.slice(0, 2), 16),
      Number.parseInt(fullHex.slice(2, 4), 16),
      Number.parseInt(fullHex.slice(4, 6), 16)
    ];
  }

  const rgb = color.match(/^rgba?\(([^)]+)\)$/i)?.[1];
  if (!rgb) return null;
  const parts = rgb.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channels = parts.slice(0, 3).map((part) => Number.parseFloat(part));
  if (channels.some((channel) => Number.isNaN(channel))) return null;
  return channels as [number, number, number];
}

function isDarkColor(color: string): boolean {
  const channels = parseRgbChannels(color.trim());
  if (!channels) {
    return document.body.classList.contains('vscode-dark');
  }
  const [r, g, b] = channels;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.5;
}

export function isVsCodeDarkTheme(): boolean {
  const background = getComputedStyle(document.documentElement)
    .getPropertyValue('--vscode-editor-background')
    .trim();
  if (background) {
    return isDarkColor(background);
  }
  return document.body.classList.contains('vscode-dark');
}

export function applyThemeBodyClass(themeClass: VsCodeThemeClass): void {
  document.body.classList.remove('vscode-light', 'vscode-dark');
  document.body.classList.add(themeClass);
}

export function listenThemeChanges(onThemeChange: () => void): () => void {
  const handler = (event: MessageEvent) => {
    const message = event.data as { type?: string; themeClass?: VsCodeThemeClass };
    if (message?.type !== 'themeChanged') return;
    if (message.themeClass) {
      applyThemeBodyClass(message.themeClass);
    }
    onThemeChange();
  };
  window.addEventListener('message', handler);
  return () => window.removeEventListener('message', handler);
}
