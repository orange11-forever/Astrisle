/**
 * Stage a relocatable Windows embeddable Python runtime into `dist/office-python/`
 * for Astrisle desktop packaging (`electron-builder.yml` -> `resources/office-python/`).
 *
 * Layout aligns with `apps/desktop/src/paths.ts`:
 *   - `<resourcesPath>/office-python/python.exe`
 *   - `<resourcesPath>/workers/office/worker.py`
 *
 * Usage:
 *   node scripts/stage-office-python.mjs --dry-run
 *   node scripts/stage-office-python.mjs --check
 *   node scripts/stage-office-python.mjs --python-zip <path-to-embed-zip> [--wheel-dir <dir>]
 *   node scripts/stage-office-python.mjs --download [--python-version 3.12.10]
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'dist', 'office-python');
const REQUIREMENTS_PATH = path.join(ROOT_DIR, 'workers', 'office', 'requirements.txt');
const WORKER_SCRIPT_PATH = path.join(ROOT_DIR, 'workers', 'office', 'worker.py');
const DEFAULT_PYTHON_VERSION = '3.12.10';

const FORBIDDEN_PROD_PACKAGES = new Set(['pytest', 'pluggy', 'iniconfig']);
// `workers/office/worker.py` calls `importlib.metadata.distribution('pypandoc_binary')`
// to locate bundled `pandoc.exe`; retain its `.dist-info` metadata while stripping other bloat.
const PRESERVED_DIST_INFO_PREFIXES = ['pypandoc_binary-'];
const PRESERVED_DIST_INFO_FILES = new Set(['METADATA', 'RECORD', 'WHEEL']);
const PRUNED_TOP_LEVEL_PREFIXES = ['pytest', '_pytest', 'pluggy', 'iniconfig'];

function printUsage() {
  console.log(`Usage: node scripts/stage-office-python.mjs [options]

Options:
  --check, --dry-run        Validate inputs and print the staging plan without network or disk writes
  --python-zip <path>       Use an existing local Windows embeddable Python x64 zip archive
  --download                Download the official Windows embeddable Python x64 zip from python.org
  --python-version <x.y.z>  Python 3.12 embeddable version for --download (default: ${DEFAULT_PYTHON_VERSION})
  --wheel-dir <path>        Optional local wheelhouse directory (enables offline pip install)
  --out <path>              Target staging directory (default: dist/office-python)
  -h, --help                Show this help text`);
}

function parseArgs(argv) {
  const options = {
    dryRun: false,
    download: false,
    pythonZip: null,
    pythonVersion: DEFAULT_PYTHON_VERSION,
    wheelDir: null,
    outDir: DEFAULT_OUT_DIR,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--download') {
      options.download = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--python-zip') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --python-zip');
      options.pythonZip = path.resolve(value);
    } else if (arg === '--python-version') {
      const value = argv[++i];
      if (!value || !/^3\.12\.\d+$/.test(value)) {
        throw new Error('--python-version must be a Python 3.12.x version (e.g. 3.12.10)');
      }
      options.pythonVersion = value;
    } else if (arg === '--wheel-dir') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --wheel-dir');
      options.wheelDir = path.resolve(value);
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --out');
      options.outDir = path.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

function formatBytes(bytes) {
  const mib = bytes / (1024 * 1024);
  return `${mib.toFixed(2)} MiB (${bytes.toLocaleString('en-US')} bytes)`;
}

function toPosixRelative(baseDir, targetPath) {
  return path.relative(baseDir, targetPath).split(path.sep).join('/');
}

function parseRequirements(content) {
  const specs = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    specs.push(line);
  }
  return specs;
}

function normalizePackageName(spec) {
  const match = spec.match(/^([A-Za-z0-9._-]+)/);
  return match ? match[1].toLowerCase().replace(/[-_.]+/g, '_') : '';
}

function validateProductionRequirements(specs) {
  const names = new Set(specs.map(normalizePackageName));
  const forbidden = [...FORBIDDEN_PROD_PACKAGES].filter((pkg) => names.has(pkg));
  if (forbidden.length > 0) {
    throw new Error(
      `Production requirements must not include test packages: ${forbidden.join(', ')}`,
    );
  }
  for (const required of ['python_docx', 'openpyxl', 'python_pptx', 'pillow', 'pypandoc_binary']) {
    if (!names.has(required)) {
      throw new Error(`Production requirements missing expected package: ${required}`);
    }
  }
}

function embeddablePythonUrl(version) {
  return `https://www.python.org/ftp/python/${version}/python-${version}-embed-amd64.zip`;
}

function findHostPipPython() {
  const venvPython = path.join(
    ROOT_DIR,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  if (existsSync(venvPython)) return venvPython;
  return process.platform === 'win32' ? 'python.exe' : 'python3';
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

async function walkFiles(dir) {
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

async function downloadFile(url, destination) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
}

function extractZip(zipPath, targetDir) {
  if (process.platform !== 'win32') {
    throw new Error('Staging the Windows embeddable Python runtime must be run on Windows');
  }
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force',
      zipPath,
      targetDir,
    ],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Expand-Archive failed with exit code ${result.status}`);
  }
}

async function patchEmbeddablePth(stageDir) {
  const entries = await readdir(stageDir);
  const pthName = entries.find((name) => /^python3\d+\._pth$/i.test(name));
  if (!pthName) {
    throw new Error(`Could not locate python3*._pth inside ${stageDir}`);
  }
  const pthPath = path.join(stageDir, pthName);
  const original = await readFile(pthPath, 'utf8');
  const lines = original
    .split(/\r?\n/)
    .map((line) => (line.trim() === '#import site' ? 'import site' : line));

  if (!lines.some((line) => line.trim().toLowerCase() === 'lib\\site-packages')) {
    const siteIndex = lines.findIndex((line) => line.trim() === 'import site');
    if (siteIndex >= 0) {
      lines.splice(siteIndex, 0, 'Lib\\site-packages');
    } else {
      lines.push('Lib\\site-packages');
    }
  }
  if (!lines.some((line) => line.trim() === 'import site')) {
    lines.push('import site');
  }

  await writeFile(pthPath, `${lines.join('\r\n').replace(/(\r\n)+$/, '')}\r\n`, 'utf8');
  return pthPath;
}

function installProductionWheels(stageDir, options) {
  const sitePackages = path.join(stageDir, 'Lib', 'site-packages');
  const hostPython = findHostPipPython();
  const args = [
    '-m',
    'pip',
    'install',
    '--disable-pip-version-check',
    '--no-compile',
    '--only-binary=:all:',
    '--platform',
    'win_amd64',
    '--python-version',
    '3.12',
    '--implementation',
    'cp',
    '--target',
    sitePackages,
    '-r',
    REQUIREMENTS_PATH,
  ];
  if (options.wheelDir) {
    args.push('--no-index', '--find-links', options.wheelDir);
  }
  const result = spawnSync(hostPython, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pip install failed with exit code ${result.status}`);
  }
  return sitePackages;
}

async function pruneStagedRuntime(stageDir) {
  const sitePackages = path.join(stageDir, 'Lib', 'site-packages');
  let removedEntries = 0;

  async function pruneRecursive(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const lower = entry.name.toLowerCase();

      if (entry.isDirectory()) {
        if (lower === '__pycache__') {
          await rm(full, { recursive: true, force: true });
          removedEntries += 1;
          continue;
        }
        if (dir === sitePackages) {
          if (lower === 'bin') {
            await rm(full, { recursive: true, force: true });
            removedEntries += 1;
            continue;
          }
          if (PRUNED_TOP_LEVEL_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
            await rm(full, { recursive: true, force: true });
            removedEntries += 1;
            continue;
          }
          if (lower.endsWith('.dist-info')) {
            const keep = PRESERVED_DIST_INFO_PREFIXES.some((prefix) =>
              lower.startsWith(prefix.toLowerCase()),
            );
            if (!keep) {
              await rm(full, { recursive: true, force: true });
              removedEntries += 1;
              continue;
            }
            const metaEntries = await readdir(full, { withFileTypes: true });
            for (const metaEntry of metaEntries) {
              if (!PRESERVED_DIST_INFO_FILES.has(metaEntry.name)) {
                await rm(path.join(full, metaEntry.name), { recursive: true, force: true });
                removedEntries += 1;
              }
            }
            continue;
          }
          if (lower.endsWith('.egg-info')) {
            await rm(full, { recursive: true, force: true });
            removedEntries += 1;
            continue;
          }
        }
        await pruneRecursive(full);
      } else if (entry.isFile()) {
        if (lower.endsWith('.pyc') || lower.endsWith('.pyo')) {
          await rm(full, { force: true });
          removedEntries += 1;
        }
      }
    }
  }

  await pruneRecursive(stageDir);
  return removedEntries;
}

function verifyStagedRuntime(stageDir) {
  const stagedPython = path.join(stageDir, 'python.exe');
  if (!existsSync(stagedPython)) {
    throw new Error(`Staged Python executable missing: ${stagedPython}`);
  }

  const probe = spawnSync(stagedPython, [WORKER_SCRIPT_PATH], {
    cwd: ROOT_DIR,
    input: `${JSON.stringify({ op: 'capabilities' })}\n`,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (probe.error) throw probe.error;
  if (probe.status !== 0) {
    throw new Error(`Office worker capability probe failed (${probe.status}): ${probe.stderr}`);
  }
  const payload = JSON.parse(probe.stdout.trim());
  if (!payload.ok || !payload.available) {
    throw new Error(`Office worker reported missing dependencies: ${JSON.stringify(payload)}`);
  }

  const pilProbe = spawnSync(stagedPython, ['-c', 'import PIL.Image; print(PIL.__version__)'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (pilProbe.error || pilProbe.status !== 0) {
    throw new Error(`Pillow import check failed: ${pilProbe.stderr || pilProbe.error?.message}`);
  }

  // Ensure pytest was not staged into production.
  const pytestProbe = spawnSync(
    stagedPython,
    [
      '-c',
      'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec("pytest") is None else 1)',
    ],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  if (pytestProbe.status !== 0) {
    throw new Error('Staging verification failed: pytest is present in production runtime');
  }
}

async function writeManifest(stageDir, requirements, pythonVersion) {
  const files = (await walkFiles(stageDir))
    .filter((filePath) => path.basename(filePath) !== 'manifest.json')
    .sort((a, b) => toPosixRelative(stageDir, a).localeCompare(toPosixRelative(stageDir, b)));

  let totalBytes = 0;
  let pandocEntry = null;
  const manifestFiles = [];

  for (const filePath of files) {
    const info = await stat(filePath);
    const relativePath = toPosixRelative(stageDir, filePath);
    const sha256 = await sha256File(filePath);
    const record = { path: relativePath, bytes: info.size, sha256 };
    manifestFiles.push(record);
    totalBytes += info.size;
    if (
      relativePath.toLowerCase().endsWith('/pandoc.exe') ||
      relativePath.toLowerCase() === 'pandoc.exe'
    ) {
      pandocEntry = record;
    }
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    pythonVersion,
    requirementsFile: toPosixRelative(ROOT_DIR, REQUIREMENTS_PATH),
    requirements,
    totalFiles: manifestFiles.length,
    totalBytes,
    pandoc: pandocEntry,
    files: manifestFiles,
  };

  const manifestPath = path.join(stageDir, 'manifest.json');
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifest, manifestPath };
}

async function inspectReferencePandoc(outDir) {
  const candidates = [
    {
      label: 'staged dist/office-python',
      file: path.join(outDir, 'Lib', 'site-packages', 'pypandoc', 'files', 'pandoc.exe'),
    },
    {
      label: 'dev .venv reference',
      file: path.join(ROOT_DIR, '.venv', 'Lib', 'site-packages', 'pypandoc', 'files', 'pandoc.exe'),
    },
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate.file)) {
      const info = await stat(candidate.file);
      return { ...candidate, bytes: info.size };
    }
  }
  return null;
}

async function runDryRun(options, requirements) {
  if (options.pythonZip && !existsSync(options.pythonZip)) {
    throw new Error(`--python-zip file does not exist: ${options.pythonZip}`);
  }
  if (options.wheelDir && !existsSync(options.wheelDir)) {
    throw new Error(`--wheel-dir directory does not exist: ${options.wheelDir}`);
  }

  const zipSource = options.pythonZip
    ? `local archive: ${options.pythonZip}`
    : options.download
      ? `download: ${embeddablePythonUrl(options.pythonVersion)}`
      : `not specified (pass --python-zip <path> or --download; default URL: ${embeddablePythonUrl(options.pythonVersion)})`;

  const wheelSource = options.wheelDir
    ? `offline wheelhouse: ${options.wheelDir}`
    : 'PyPI binary wheels (--only-binary=:all: win_amd64 cp312)';

  const pandocRef = await inspectReferencePandoc(options.outDir);

  console.log('[stage-office-python] Dry-run / preflight check passed (no network, no writes).');
  console.log(`  Output directory   : ${toPosixRelative(ROOT_DIR, options.outDir)}`);
  console.log(
    '  Packaged layout    : resources/office-python/python.exe + resources/workers/office/worker.py',
  );
  console.log(`  Embeddable Python  : ${zipSource}`);
  console.log(`  Requirements file  : ${toPosixRelative(ROOT_DIR, REQUIREMENTS_PATH)}`);
  console.log(`  Production deps    : ${requirements.join(', ')}`);
  console.log(`  Wheel install mode : ${wheelSource}`);
  console.log('  ._pth patch        : enable `import site` and ensure `Lib\\site-packages`');
  console.log(
    '  Prune rules        : strip pytest/test deps, __pycache__, *.pyc/*.pyo, and *.dist-info bloat (preserve pypandoc_binary-*.dist-info/METADATA+RECORD+WHEEL)',
  );
  console.log(
    `  Manifest output    : ${toPosixRelative(ROOT_DIR, path.join(options.outDir, 'manifest.json'))}`,
  );
  if (pandocRef) {
    console.log(
      `  Pandoc footprint   : ${formatBytes(pandocRef.bytes)} (${pandocRef.label}; primary size contributor in office-python)`,
    );
  } else {
    console.log(
      '  Pandoc footprint   : not found locally yet (pypandoc_binary bundles ~221 MiB pandoc.exe on Windows x64)',
    );
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  if (!existsSync(REQUIREMENTS_PATH)) {
    throw new Error(`Missing production requirements file: ${REQUIREMENTS_PATH}`);
  }
  if (!existsSync(WORKER_SCRIPT_PATH)) {
    throw new Error(`Missing Office worker script: ${WORKER_SCRIPT_PATH}`);
  }

  const requirements = parseRequirements(await readFile(REQUIREMENTS_PATH, 'utf8'));
  validateProductionRequirements(requirements);

  if (options.dryRun) {
    await runDryRun(options, requirements);
    return;
  }

  if (!options.pythonZip && !options.download) {
    throw new Error(
      'Specify --python-zip <path> for offline staging, --download to fetch official Python 3.12 embeddable x64 zip, or --dry-run to inspect the plan.',
    );
  }

  let zipPath = options.pythonZip;
  const cacheDir = path.join(ROOT_DIR, 'dist', '.office-python-cache');
  if (!zipPath && options.download) {
    const url = embeddablePythonUrl(options.pythonVersion);
    zipPath = path.join(cacheDir, `python-${options.pythonVersion}-embed-amd64.zip`);
    if (!existsSync(zipPath)) {
      console.log(`[stage-office-python] Downloading ${url} ...`);
      await downloadFile(url, zipPath);
    } else {
      console.log(`[stage-office-python] Reusing cached archive ${zipPath}`);
    }
  }
  if (!existsSync(zipPath)) {
    throw new Error(`Python embeddable zip not found: ${zipPath}`);
  }

  const tempDir = `${options.outDir}.staging-${process.pid}`;
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });

  try {
    console.log(`[stage-office-python] Extracting ${zipPath} ...`);
    extractZip(zipPath, tempDir);

    const pthPath = await patchEmbeddablePth(tempDir);
    console.log(`[stage-office-python] Patched ${path.basename(pthPath)} to enable site-packages`);

    console.log('[stage-office-python] Installing production Office wheels ...');
    installProductionWheels(tempDir, options);

    const removed = await pruneStagedRuntime(tempDir);
    console.log(`[stage-office-python] Pruned ${removed} cache/test/metadata entries`);

    console.log(
      '[stage-office-python] Verifying staged python.exe with workers/office/worker.py ...',
    );
    verifyStagedRuntime(tempDir);

    const { manifest } = await writeManifest(tempDir, requirements, options.pythonVersion);

    await rm(options.outDir, { recursive: true, force: true });
    await mkdir(path.dirname(options.outDir), { recursive: true });
    await rename(tempDir, options.outDir);

    console.log(`[stage-office-python] Staged ${manifest.totalFiles} files into ${options.outDir}`);
    console.log(`[stage-office-python] Total staged size : ${formatBytes(manifest.totalBytes)}`);
    if (manifest.pandoc) {
      const share = ((manifest.pandoc.bytes / manifest.totalBytes) * 100).toFixed(1);
      console.log(
        `[stage-office-python] pandoc.exe size   : ${formatBytes(manifest.pandoc.bytes)} (${share}% of office-python, sha256=${manifest.pandoc.sha256.slice(0, 12)}...)`,
      );
    } else {
      console.log('[stage-office-python] Warning: pandoc.exe was not found in staged files.');
    }
    console.log(
      `[stage-office-python] Manifest written  : ${path.join(options.outDir, 'manifest.json')}`,
    );
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

main().catch((error) => {
  console.error(
    `[stage-office-python] Error: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
