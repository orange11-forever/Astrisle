import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Creates a temporary directory and returns its canonical realpath.
 * On Windows runners `tmpdir()` can contain 8.3 short names (e.g. `RUNNER~1`),
 * which break strict workspace path-prefix comparisons unless resolved.
 */
export async function createCanonicalTempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}
