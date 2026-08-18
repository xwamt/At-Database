import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WEBVIEW_TRANSLATION_MAP } from '../../src/i18n/t';

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8')) as T;
}

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(/{([^}]+)}/g)].map((match) => match[1]).sort();
}

const english = readJson<Record<string, string>>('package.nls.json');
const chinese = readJson<Record<string, string>>('package.nls.zh-cn.json');
const bundle = readJson<Record<string, string>>('l10n/bundle.l10n.zh-cn.json');
const bundleHans = readJson<Record<string, string>>('l10n/bundle.l10n.zh-hans.json');
const webviewEn = readJson<Record<string, string>>('webview/i18n/en.json');
const webviewZh = readJson<Record<string, string>>('webview/i18n/zh-cn.json');

describe('package.nls files', () => {
  it('declares exactly the same keys in both languages', () => {
    expect(Object.keys(chinese).sort()).toEqual(Object.keys(english).sort());
  });

  it('leaves no entry blank in either language', () => {
    for (const [key, value] of [...Object.entries(english), ...Object.entries(chinese)]) {
      expect(value.trim(), key).not.toBe('');
    }
  });

  it('namespaces every key under atDatabase', () => {
    for (const key of Object.keys(english)) {
      expect(key.startsWith('atDatabase.'), key).toBe(true);
    }
  });
});

describe('l10n runtime bundle', () => {
  it('keeps every placeholder of the English source in its translation', () => {
    for (const [source, translation] of Object.entries(bundle)) {
      expect(placeholdersOf(translation), source).toEqual(placeholdersOf(source));
    }
  });

  it('translates every entry into something other than an empty string', () => {
    for (const [source, translation] of Object.entries(bundle)) {
      expect(translation.trim(), source).not.toBe('');
    }
  });

  it('maintains zh-hans bundle parity with zh-cn', () => {
    expect(Object.keys(bundleHans).sort()).toEqual(Object.keys(bundle).sort());
    for (const [key, val] of Object.entries(bundle)) {
      expect(bundleHans[key], key).toBe(val);
    }
  });

  it('contains translations for every entry in WEBVIEW_TRANSLATION_MAP', () => {
    for (const [key, englishMessage] of Object.entries(WEBVIEW_TRANSLATION_MAP)) {
      expect(bundle[englishMessage] || bundle[key], `${key} -> ${englishMessage}`).toBeDefined();
    }
  });
});

describe('webview fallback translation dictionaries', () => {
  it('declares exactly the same keys in webview en.json and zh-cn.json', () => {
    expect(Object.keys(webviewZh).sort()).toEqual(Object.keys(webviewEn).sort());
  });

  it('leaves no entry blank in webview dictionaries', () => {
    for (const [key, value] of [...Object.entries(webviewEn), ...Object.entries(webviewZh)]) {
      expect(value.trim(), key).not.toBe('');
    }
  });
});

const T_CALL = /(?<![\w.])t\(\s*'((?:[^'\\]|\\.)*)'/gs;

function sourceFilesIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFilesIn(path);
    }
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

function translationKeysIn(source: string): string[] {
  return [...source.matchAll(T_CALL)].map((match) => unescapeLiteral(match[1]));
}

function unescapeLiteral(raw: string): string {
  return JSON.parse(`"${raw.replaceAll("\\'", "'").replace(/(?<!\\)"/g, '\\"')}"`) as string;
}

describe('every string the extension translates at runtime', () => {
  const sources = sourceFilesIn(resolve(process.cwd(), 'src'));
  const keys = new Map<string, string>();
  for (const path of sources) {
    for (const key of translationKeysIn(readFileSync(path, 'utf8'))) {
      keys.set(key, path);
    }
  }

  it('reads a plausible number of them out of the source', () => {
    expect(keys.size).toBeGreaterThanOrEqual(10);
  });

  it('has a zh-cn translation for every one', () => {
    for (const [key, path] of keys) {
      expect(Object.keys(bundle), `${path}: ${JSON.stringify(key)}`).toContain(key);
    }
  });
});

function stringValuesOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringValuesOf);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(stringValuesOf);
  }
  return [];
}

const WHOLE_PLACEHOLDER = /^%([\w.-]+)%$/;
const ANY_PLACEHOLDER = /%[\w.-]+%/;

for (const manifestName of ['package.json', 'package.base.json', 'package.mcp.json']) {
  const manifestStrings = stringValuesOf(readJson<unknown>(manifestName));
  const manifestPlaceholders = manifestStrings
    .map((value) => WHOLE_PLACEHOLDER.exec(value)?.[1])
    .filter((key): key is string => key !== undefined);

  describe(manifestName, () => {
    it('points at the l10n directory that holds the bundle', () => {
      const manifest = readJson<{ l10n?: string }>(manifestName);
      expect(manifest.l10n).toBe('./l10n');
    });

    it('uses placeholders for the strings the UI shows', () => {
      expect(manifestPlaceholders.length).toBeGreaterThanOrEqual(5);
    });

    it('resolves every %placeholder% it writes in both languages', () => {
      for (const key of manifestPlaceholders) {
        expect(Object.keys(english), key).toContain(key);
        expect(Object.keys(chinese), key).toContain(key);
      }
    });

    it('never embeds a placeholder inside a longer string', () => {
      for (const value of manifestStrings) {
        if (ANY_PLACEHOLDER.test(value)) {
          expect(value, value).toMatch(WHOLE_PLACEHOLDER);
        }
      }
    });
  });
}
