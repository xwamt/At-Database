export interface HexDumpRow {
  offset: number;
  hex: string;
  ascii: string;
}

export function base64ToHexDump(base64: string, maxBytes = 4096): HexDumpRow[] {
  const binary = atob(base64);
  const length = Math.min(binary.length, maxBytes);
  const rows: HexDumpRow[] = [];

  for (let offset = 0; offset < length; offset += 16) {
    const chunk = binary.slice(offset, offset + 16);
    const hex = [...chunk]
      .map((char) => char.charCodeAt(0).toString(16).padStart(2, '0'))
      .join(' ');
    const ascii = [...chunk]
      .map((char) => {
        const code = char.charCodeAt(0);
        return code >= 32 && code < 127 ? char : '.';
      })
      .join('');
    rows.push({ offset, hex, ascii });
  }

  return rows;
}
