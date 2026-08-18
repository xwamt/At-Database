import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface ExtensionManifest {
  name: string;
  icon?: string;
  contributes?: {
    viewsContainers?: {
      activitybar?: Array<{ id: string; title: string; icon: string }>;
    };
  };
}

describe('At-db Manifest & Icons', () => {
  const root = resolve(__dirname, '../..');
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as ExtensionManifest;
  const nlsEn = JSON.parse(readFileSync(resolve(root, 'package.nls.json'), 'utf8')) as Record<string, string>;
  const nlsZh = JSON.parse(readFileSync(resolve(root, 'package.nls.zh-cn.json'), 'utf8')) as Record<string, string>;

  it('ships every icon file it points at', () => {
    const activityIcons = manifest.contributes?.viewsContainers?.activitybar?.map((c) => c.icon) ?? [];
    const referenced = [...activityIcons, manifest.icon].filter((p): p is string => typeof p === 'string');

    expect(referenced).toContain('media/at-database-activity.svg');
    expect(referenced).toContain('media/at-database-icon.png');

    for (const iconPath of referenced) {
      expect(existsSync(resolve(root, iconPath)), `Expected file to exist: ${iconPath}`).toBe(true);
    }
  });

  it('provides master svg file for marketplace/main icon', () => {
    expect(existsSync(resolve(root, 'media/at-database-icon.svg'))).toBe(true);
    const svg = readFileSync(resolve(root, 'media/at-database-icon.svg'), 'utf8');
    expect(svg).toContain('viewBox="0 0 128 128"');
    expect(svg).toContain('#172033');
    expect(svg).toContain('#00C2D1');
    expect(svg).toContain('#FFFFFF');
  });

  it('draws the activity bar icon with currentColor for theme adaptability', () => {
    const svg = readFileSync(resolve(root, 'media/at-database-activity.svg'), 'utf8');
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('currentColor');
    expect(svg).not.toMatch(/fill="#|stroke="#/);
  });

  it('ensures all %key% placeholders in manifests resolve in both NLS files and are properly formatted', () => {
    const manifests = ['package.json', 'package.base.json', 'package.mcp.json'];
    const tokenRegex = /%([^%]+)%/g;

    for (const manifestName of manifests) {
      const raw = readFileSync(resolve(root, manifestName), 'utf8');
      const parsed = JSON.parse(raw);

      // Verify that displayName is a pure %key% token if localized
      if (parsed.displayName?.startsWith('%')) {
        expect(parsed.displayName).toMatch(/^%[a-zA-Z0-9.]+%/);
      }

      let match: RegExpExecArray | null;
      while ((match = tokenRegex.exec(raw)) !== null) {
        const key = match[1];
        expect(nlsEn[key], `Missing English NLS key "${key}" referenced in ${manifestName}`).toBeDefined();
        expect(nlsZh[key], `Missing Chinese NLS key "${key}" referenced in ${manifestName}`).toBeDefined();
      }
    }
  });
});
