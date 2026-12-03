import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveDesktopPaths } from '../../apps/desktop/src/paths';

const ROOT_DIR = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

interface ExtraResourceEntry {
  from: string;
  to: string;
  filter: string[];
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseExtraResources(yamlText: string): ExtraResourceEntry[] {
  const lines = yamlText.split(/\r?\n/);
  const entries: ExtraResourceEntry[] = [];
  let inExtraResources = false;
  let current: ExtraResourceEntry | null = null;
  let inFilter = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Top-level YAML key ends extraResources block.
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      inExtraResources = trimmed === 'extraResources:';
      current = null;
      inFilter = false;
      continue;
    }

    if (!inExtraResources) continue;

    if (/^\s{2}-\s+from:\s*/.test(rawLine)) {
      current = {
        from: stripQuotes(rawLine.replace(/^\s{2}-\s+from:\s*/, '')),
        to: '',
        filter: [],
      };
      entries.push(current);
      inFilter = false;
      continue;
    }

    if (!current) continue;

    if (/^\s{4}to:\s*/.test(rawLine)) {
      current.to = stripQuotes(rawLine.replace(/^\s{4}to:\s*/, ''));
      inFilter = false;
    } else if (/^\s{4}filter:\s*$/.test(rawLine)) {
      inFilter = true;
    } else if (inFilter && /^\s{6}-\s+/.test(rawLine)) {
      current.filter.push(stripQuotes(rawLine.replace(/^\s{6}-\s+/, '')));
    } else {
      inFilter = false;
    }
  }

  return entries;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`);
}

function isMappedByExtraResources(
  entries: ExtraResourceEntry[],
  relativeResourcePath: string,
): boolean {
  const posixRel = relativeResourcePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return entries.some((entry) => {
    const targetPrefix = entry.to.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!posixRel.startsWith(`${targetPrefix}/`)) return false;
    const subPath = posixRel.slice(targetPrefix.length + 1);
    const includes = entry.filter.filter((pattern) => !pattern.startsWith('!'));
    const excludes = entry.filter
      .filter((pattern) => pattern.startsWith('!'))
      .map((p) => p.slice(1));
    const matched =
      includes.length === 0 || includes.some((pattern) => globToRegExp(pattern).test(subPath));
    const excluded = excludes.some((pattern) => globToRegExp(pattern).test(subPath));
    return matched && !excluded;
  });
}

function normalizePackageName(spec: string): string {
  const match = spec.match(/^([A-Za-z0-9._-]+)/);
  return match ? match[1].toLowerCase().replace(/[-_.]+/g, '_') : '';
}

function parseRequirementLines(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

describe('Stage 22 packaging readiness', () => {
  it('maps every packaged resource expected by resolveDesktopPaths in electron-builder.yml', async () => {
    const yamlText = await readFile(path.join(ROOT_DIR, 'electron-builder.yml'), 'utf8');
    const extraResources = parseExtraResources(yamlText);
    expect(extraResources.length).toBeGreaterThanOrEqual(3);

    const resourcesPath = 'C:\\App\\resources';
    const desktopPaths = resolveDesktopPaths({
      projectRoot: 'C:\\App\\resources\\app.asar',
      resourcesPath,
      packaged: true,
      platform: 'win32',
    });

    const expectedRelPaths = [
      desktopPaths.supervisorPath,
      desktopPaths.safeApplyPath,
      desktopPaths.pythonPath,
      desktopPaths.officeWorkerPath,
    ].map((absPath) => path.win32.relative(resourcesPath, absPath).replace(/\\/g, '/'));

    expect(expectedRelPaths).toEqual([
      'helpers/process-supervisor.exe',
      'helpers/safe-apply.exe',
      'office-python/python.exe',
      'workers/office/worker.py',
    ]);

    for (const relPath of expectedRelPaths) {
      expect(
        isMappedByExtraResources(extraResources, relPath),
        `missing mapping for ${relPath}`,
      ).toBe(true);
    }

    // Pure-Python Office renderer module must also be packaged into resources/workers/office/.
    expect(
      isMappedByExtraResources(extraResources, 'workers/office/markdown_render.py'),
      'missing mapping for workers/office/markdown_render.py',
    ).toBe(true);

    // Ensure installer preserves user data on uninstall and strips sourcemaps.
    expect(yamlText).toMatch(/deleteAppDataOnUninstall:\s*false/);
    expect(yamlText).toContain('!**/*.map');
  });

  it('pins pure-Python Office dependencies in requirements.txt and excludes pytest & pypandoc-binary', async () => {
    const content = await readFile(path.join(ROOT_DIR, 'workers/office/requirements.txt'), 'utf8');
    const specs = parseRequirementLines(content);
    const byName = new Map(specs.map((spec) => [normalizePackageName(spec), spec]));

    for (const required of ['python_docx', 'openpyxl', 'python_pptx', 'pillow']) {
      const pinned = byName.get(required);
      expect(pinned, `missing ${required} in workers/office/requirements.txt`).toBeDefined();
      expect(pinned, `${required} must be version-pinned with ==`).toContain('==');
    }

    expect(byName.has('pytest')).toBe(false);
    expect(byName.has('pypandoc_binary')).toBe(false);
    expect(byName.has('pypandoc')).toBe(false);
  });

  it('keeps dev/test Office requirements layered over requirements.txt with pytest', async () => {
    const content = await readFile(
      path.join(ROOT_DIR, 'workers/office/requirements-dev.txt'),
      'utf8',
    );
    const lines = parseRequirementLines(content);

    expect(lines).toContain('-r requirements.txt');
    expect(lines.some((line) => normalizePackageName(line) === 'pytest')).toBe(true);
  });

  it('passes scripts/stage-office-python.mjs --dry-run cleanly', () => {
    const result = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts/stage-office-python.mjs'), '--dry-run'],
      {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        windowsHide: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('Dry-run / preflight check passed');
    expect(result.stdout).toContain('pure-Python');
    expect(result.stdout).not.toContain('pypandoc_binary-');
  });
});
