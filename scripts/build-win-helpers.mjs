import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function buildWinHelper({ source, output, extraReferences = [] }) {
  if (process.platform !== 'win32') return;

  const sourcePath = path.resolve(repoRoot, source);
  const outputPath = path.resolve(repoRoot, output);
  const hashFile = `${outputPath}.sha256`;

  const sourceHash = sha256(await readFile(sourcePath));
  const previous = await readFile(hashFile, 'utf8').catch(() => '');
  const existingBinary = await readFile(outputPath).catch(() => null);
  if (existingBinary && previous === `${sourceHash}:${sha256(existingBinary)}`) {
    return;
  }

  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const compiler = path.join(systemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  if (!existsSync(compiler)) {
    throw new Error(
      `Windows C# compiler not found at "${compiler}". ` +
        'Ensure .NET Framework 4.x is installed and SystemRoot points to the Windows directory.',
    );
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  const args = [
    '/nologo',
    '/optimize+',
    '/target:exe',
    '/platform:x64',
    ...extraReferences.map((reference) => `/r:${reference}`),
    `/out:${outputPath}`,
    sourcePath,
  ];

  try {
    execFileSync(compiler, args, { stdio: 'inherit', windowsHide: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to compile Windows helper "${path.basename(outputPath)}" from "${sourcePath}": ${reason}`,
      { cause: error },
    );
  }

  const compiledBinary = await readFile(outputPath);
  await writeFile(hashFile, `${sourceHash}:${sha256(compiledBinary)}`);
}
