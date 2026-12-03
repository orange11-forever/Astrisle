/**
 * Offline Stage 22 packaging readiness verifier for Astrisle desktop builds.
 *
 * Checks:
 *   1. All required desktop, client, helper, Office worker, and electron-builder outputs exist.
 *   2. Zero `.map` sourcemap files leaked into `dist/desktop/`.
 *   3. Zero unused `blue-whale-girl.glb` model leaked into `dist/client/`.
 *   4. `workers/office/requirements.txt` pins pure-Python Office deps and excludes `pytest` / `pypandoc-binary`.
 *   5. Prints a byte-size breakdown table for `dist/desktop`, `dist/client`, and `dist/helpers`.
 *
 * Usage:
 *   node scripts/verify-package-readiness.mjs
 */

import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

const REQUIRED_FILES = [
  'dist/desktop/main.cjs',
  'dist/desktop/preload.cjs',
  'dist/desktop/runtime.cjs',
  'dist/desktop/character-validator.js',
  'dist/desktop/character-validator-preload.cjs',
  'dist/desktop/character-validator.html',
  'dist/client/index.html',
  'dist/helpers/process-supervisor.exe',
  'dist/helpers/safe-apply.exe',
  'workers/office/worker.py',
  'workers/office/markdown_render.py',
  'electron-builder.yml',
];

const REQUIRED_OFFICE_PACKAGES = ['python_docx', 'openpyxl', 'python_pptx', 'pillow'];
const FORBIDDEN_OFFICE_PACKAGES = ['pytest', 'pypandoc_binary', 'pypandoc'];

function toPosixRelative(baseDir, targetPath) {
  return path.relative(baseDir, targetPath).split(path.sep).join('/');
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(2)} KiB`;
  }
  return `${bytes} B`;
}

async function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function summarizeDirectory(relDir) {
  const fullDir = path.join(ROOT_DIR, relDir);
  const files = await walkFiles(fullDir);
  let totalBytes = 0;
  for (const file of files) {
    const info = await stat(file);
    totalBytes += info.size;
  }
  return { relDir, fileCount: files.length, totalBytes, files };
}

function normalizePackageName(spec) {
  const match = spec.match(/^([A-Za-z0-9._-]+)/);
  return match ? match[1].toLowerCase().replace(/[-_.]+/g, '_') : '';
}

function parseRequirements(content) {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

async function main() {
  const failures = [];

  // 1. Required build & packaging files.
  for (const relPath of REQUIRED_FILES) {
    const absPath = path.join(ROOT_DIR, relPath);
    if (!existsSync(absPath)) {
      failures.push(`Missing required file: ${relPath}`);
    }
  }

  // 2. Gather directory stats and check leak assertions.
  const desktopStats = await summarizeDirectory('dist/desktop');
  const clientStats = await summarizeDirectory('dist/client');
  const helpersStats = await summarizeDirectory('dist/helpers');

  const leakedMaps = desktopStats.files
    .filter((file) => file.toLowerCase().endsWith('.map'))
    .map((file) => toPosixRelative(ROOT_DIR, file));
  if (leakedMaps.length > 0) {
    failures.push(`Sourcemap files leaked into dist/desktop/: ${leakedMaps.join(', ')}`);
  }

  const leakedModels = clientStats.files
    .filter((file) => path.basename(file).toLowerCase() === 'blue-whale-girl.glb')
    .map((file) => toPosixRelative(ROOT_DIR, file));
  if (leakedModels.length > 0) {
    failures.push(
      `Unused blue-whale-girl.glb leaked into dist/client/: ${leakedModels.join(', ')}`,
    );
  }

  // 3. Validate workers/office/requirements.txt.
  const reqPath = path.join(ROOT_DIR, 'workers/office/requirements.txt');
  let reqSpecs = [];
  if (!existsSync(reqPath)) {
    failures.push('Missing workers/office/requirements.txt');
  } else {
    reqSpecs = parseRequirements(await readFile(reqPath, 'utf8'));
    const normalized = new Set(reqSpecs.map(normalizePackageName));
    for (const pkg of REQUIRED_OFFICE_PACKAGES) {
      if (!normalized.has(pkg)) {
        failures.push(`workers/office/requirements.txt missing required package: ${pkg}`);
      }
    }
    for (const pkg of FORBIDDEN_OFFICE_PACKAGES) {
      if (normalized.has(pkg)) {
        failures.push(`workers/office/requirements.txt must exclude forbidden package: ${pkg}`);
      }
    }
  }

  // 4. Print byte-size breakdown table.
  const rows = [desktopStats, clientStats, helpersStats];
  const combinedFiles = rows.reduce((sum, r) => sum + r.fileCount, 0);
  const combinedBytes = rows.reduce((sum, r) => sum + r.totalBytes, 0);

  console.log('[verify-package-readiness] Build artifact size breakdown:');
  console.log('  Directory       | Files | Size (Formatted) | Exact Bytes');
  console.log('  ----------------|------:|-----------------:|-----------------:');
  for (const row of rows) {
    console.log(
      `  ${row.relDir.padEnd(15)} | ${String(row.fileCount).padStart(5)} | ${formatBytes(row.totalBytes).padStart(16)} | ${row.totalBytes.toLocaleString('en-US').padStart(17)}`,
    );
  }
  console.log('  ----------------|------:|-----------------:|-----------------:');
  console.log(
    `  ${'Total (Core)'.padEnd(15)} | ${String(combinedFiles).padStart(5)} | ${formatBytes(combinedBytes).padStart(16)} | ${combinedBytes.toLocaleString('en-US').padStart(17)}`,
  );

  const officePythonDir = path.join(ROOT_DIR, 'dist/office-python');
  if (existsSync(path.join(officePythonDir, 'python.exe'))) {
    const officeStats = await summarizeDirectory('dist/office-python');
    console.log(
      `  ${'dist/office-py'.padEnd(15)} | ${String(officeStats.fileCount).padStart(5)} | ${formatBytes(officeStats.totalBytes).padStart(16)} | ${officeStats.totalBytes.toLocaleString('en-US').padStart(17)}  (staged)`,
    );
  } else {
    console.log(
      '  dist/office-py  |     - |     (not staged) | run `node scripts/stage-office-python.mjs --download` before electron-builder',
    );
  }

  console.log('');
  console.log(`  Office requirements : ${reqSpecs.join(', ') || '(none)'}`);
  console.log(`  Desktop .map files  : ${leakedMaps.length}`);
  console.log(`  Client .glb leaks   : ${leakedModels.length}`);

  if (failures.length > 0) {
    console.error('\n[verify-package-readiness] FAILED:');
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log('\n[verify-package-readiness] PASS: all Stage 22 packaging readiness checks passed.');
}

main().catch((error) => {
  console.error(
    `[verify-package-readiness] Error: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
