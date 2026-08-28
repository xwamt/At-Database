// CI guard for the webview i18n chain. Verifies that:
//  1. every literal t('key') in webview/**/*.{vue,ts} resolves through the
//     translation chain (en.json + zh-cn.json + WEBVIEW_TRANSLATION_MAP for
//     canonical keys, or WEBVIEW_TRANSLATION_MAP + l10n bundle for legacy
//     direct-phrase keys, which are reported as warnings to converge later);
//  2. webview/i18n/en.json and zh-cn.json declare identical key sets;
//  3. every WEBVIEW_TRANSLATION_MAP value has a translation in all three
//     l10n bundles;
//  4. no CJK literals remain in webview/components/dbx/ or webview/views/.
// Exits 1 with a `file:line key` listing when a check fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = process.cwd();
const failures = [];
const warnings = [];

function readJson(relativePath) {
  return JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
}

function sourceFilesIn(directory, extensions) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFilesIn(path, extensions);
    }
    return entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext)) ? [path] : [];
  });
}

const enJson = readJson('webview/i18n/en.json');
const zhJson = readJson('webview/i18n/zh-cn.json');
const bundles = ['l10n/bundle.l10n.zh-cn.json', 'l10n/bundle.l10n.zh.json', 'l10n/bundle.l10n.zh-hans.json']
  .map((file) => ({ file, entries: readJson(file) }));

// WEBVIEW_TRANSLATION_MAP is extracted with a regex so this script does not
// need a TypeScript compiler (t.ts imports vscode and cannot be require()d).
const tSource = readFileSync(resolve(root, 'src/i18n/t.ts'), 'utf8');
const mapStart = tSource.indexOf('WEBVIEW_TRANSLATION_MAP');
const mapBody = tSource.slice(mapStart, tSource.indexOf('};', mapStart));
const MAP_ENTRY = /'((?:[^'\\]|\\.)*)':\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
const unescape = (raw) => raw.replace(/\\(['"\\])/g, '$1');
const translationMap = new Map();
for (const match of mapBody.matchAll(MAP_ENTRY)) {
  translationMap.set(unescape(match[1]), unescape(match[2] ?? match[3]));
}
if (translationMap.size < 100) {
  failures.push(`src/i18n/t.ts: extracted only ${translationMap.size} WEBVIEW_TRANSLATION_MAP entries — extraction is broken`);
}

// Check 1: every literal t() key in webview sources resolves.
const T_CALL = /(?<![\w.$])t\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
const webviewFiles = sourceFilesIn(resolve(root, 'webview'), ['.vue', '.ts']);
for (const path of webviewFiles) {
  const source = readFileSync(path, 'utf8');
  const lines = source.split('\n');
  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    for (const match of lines[lineNo].matchAll(T_CALL)) {
      const key = unescape(match[1] ?? match[2]);
      const where = `${path.slice(root.length + 1)}:${lineNo + 1} ${JSON.stringify(key)}`;
      const inDictionaries = key in enJson && key in zhJson && translationMap.has(key);
      if (inDictionaries) {
        continue;
      }
      const english = translationMap.get(key);
      const bundled = english !== undefined
        && bundles.every(({ entries }) => entries[english] !== undefined || entries[key] !== undefined);
      if (bundled) {
        warnings.push(`${where} (legacy direct-phrase key; migrate to a namespaced key)`);
      } else {
        failures.push(`${where} missing from en.json/zh-cn.json/WEBVIEW_TRANSLATION_MAP`);
      }
    }
  }
}

// Check 2: en.json and zh-cn.json key parity (both directions).
for (const key of Object.keys(enJson)) {
  if (!(key in zhJson)) failures.push(`webview/i18n/zh-cn.json missing key ${JSON.stringify(key)}`);
}
for (const key of Object.keys(zhJson)) {
  if (!(key in enJson)) failures.push(`webview/i18n/en.json missing key ${JSON.stringify(key)}`);
}

// Check 3: every map value has a translation in all three l10n bundles.
for (const [key, english] of translationMap) {
  for (const { file, entries } of bundles) {
    if (entries[english] === undefined && entries[key] === undefined) {
      failures.push(`${file} missing translation for ${JSON.stringify(english)} (map key ${JSON.stringify(key)})`);
    }
  }
}

// Check 4: no CJK literals in dbx components or view sources.
const CJK = /[\u4e00-\u9fff]/;
for (const dir of ['webview/components/dbx', 'webview/views']) {
  for (const path of sourceFilesIn(resolve(root, dir), ['.vue', '.ts'])) {
    const lines = readFileSync(path, 'utf8').split('\n');
    for (let lineNo = 0; lineNo < lines.length; lineNo++) {
      if (CJK.test(lines[lineNo])) {
        failures.push(`${path.slice(root.length + 1)}:${lineNo + 1} contains a CJK literal — move it to the i18n dictionaries`);
      }
    }
  }
}

if (warnings.length > 0) {
  console.warn(`check-i18n: ${warnings.length} legacy direct-phrase key(s) still in use:`);
  for (const warning of warnings) console.warn(`  ${warning}`);
}
if (failures.length > 0) {
  console.error(`check-i18n: ${failures.length} problem(s) found:`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`check-i18n: OK (${webviewFiles.length} files scanned, ${translationMap.size} map entries verified${warnings.length ? `, ${warnings.length} legacy keys pending migration` : ''}).`);
