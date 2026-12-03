export interface MtlTextureRef {
  material: string;
  channel: string;
  path: string;
}

/** Texture channels supported by Three.js MTLLoader in the renderer. */
export const SUPPORTED_MTL_TEXTURE_CHANNELS: ReadonlySet<string> = new Set([
  'map_kd',
  'map_ks',
  'map_ke',
  'norm',
  'map_bump',
  'bump',
  'disp',
  'map_d',
]);

const TEXTURE_DIRECTIVE_PATTERN = /^(?:map_[a-z0-9_]+|bump|disp|norm)$/i;
const SINGLE_ARG_OPTIONS = new Set([
  '-blendu',
  '-blendv',
  '-bm',
  '-boost',
  '-cc',
  '-clamp',
  '-imfchan',
  '-texres',
  '-type',
]);
const NUMERIC_TRIPLE_OPTIONS = new Set(['-o', '-s', '-t']);
const NUMBER_TOKEN_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function readNextToken(input: string, start: number): { token: string; end: number } | null {
  let i = start;
  while (i < input.length && /\s/.test(input[i])) i++;
  if (i >= input.length) return null;
  let end = i;
  while (end < input.length && !/\s/.test(input[end])) end++;
  return { token: input.slice(i, end), end };
}

function readQuotedPath(input: string, start: number): string {
  const quote = input[start];
  const close = input.indexOf(quote, start + 1);
  if (close === -1) return input.slice(start + 1).trim();
  return input.slice(start + 1, close).trim();
}

/**
 * Strips standard Wavefront MTL texture options (`-o`, `-s`, `-t`, `-mm`, `-bm`,
 * `-clamp`, `-blendu`, `-blendv`, `-imfchan`, `-texres`, `-boost`, `-cc`, `-type`),
 * inline comments, and optional quotes to recover the texture file path.
 */
export function extractMtlTexturePath(rawValue: string): string {
  const input = rawValue.trim();
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length || input[i] === '#') return '';
    if (input[i] === '"' || input[i] === "'") return readQuotedPath(input, i);

    const next = readNextToken(input, i);
    if (!next) return '';
    const flag = next.token.toLowerCase();

    if (SINGLE_ARG_OPTIONS.has(flag)) {
      const arg = readNextToken(input, next.end);
      if (!arg) return '';
      i = arg.end;
      continue;
    }

    if (flag === '-mm') {
      let cursor = next.end;
      for (let count = 0; count < 2; count++) {
        const arg = readNextToken(input, cursor);
        if (!arg || !NUMBER_TOKEN_PATTERN.test(arg.token)) break;
        cursor = arg.end;
      }
      i = cursor;
      continue;
    }

    if (NUMERIC_TRIPLE_OPTIONS.has(flag)) {
      let cursor = next.end;
      for (let count = 0; count < 3; count++) {
        const arg = readNextToken(input, cursor);
        if (!arg || !NUMBER_TOKEN_PATTERN.test(arg.token)) break;
        cursor = arg.end;
      }
      i = cursor;
      continue;
    }

    break;
  }

  while (i < input.length && /\s/.test(input[i])) i++;
  if (i >= input.length || input[i] === '#') return '';
  if (input[i] === '"' || input[i] === "'") return readQuotedPath(input, i);
  return input
    .slice(i)
    .replace(/\s+#.*$/, '')
    .trim();
}

/**
 * Extracts all texture map references declared in a Wavefront `.mtl` file.
 * Recognizes `newmtl`, `map_Kd`, `map_Ks`, `map_Ke`, `map_Ka`, `map_d`, `map_Ns`,
 * `norm`, `map_bump`, `bump`, `disp`, and any other `map_*` channel so callers can
 * reject unsupported channels explicitly.
 */
export function parseMtlTextures(mtlText: string): MtlTextureRef[] {
  const text = mtlText.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const refs: MtlTextureRef[] = [];
  let currentMaterial = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(line);
    if (!match) continue;
    const directive = match[1].toLowerCase();
    const value = (match[2] ?? '').trim();

    if (directive === 'newmtl') {
      currentMaterial = value.replace(/\s+#.*$/, '').trim();
      continue;
    }

    if (!TEXTURE_DIRECTIVE_PATTERN.test(directive)) continue;
    const path = extractMtlTexturePath(value);
    if (!path) continue;
    refs.push({ material: currentMaterial, channel: directive, path });
  }

  return refs;
}
