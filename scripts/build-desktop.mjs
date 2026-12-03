import { build } from 'esbuild';
import { copyFile, rm } from 'node:fs/promises';
import './build-process-supervisor.mjs';
import './build-safe-apply.mjs';

const isDev = process.env.ASTRISLE_DEV === '1' || process.env.NODE_ENV === 'development';
const minify = !isDev;
const sourcemap = process.env.ASTRISLE_DEV === '1' || process.env.ASTRISLE_SOURCEMAPS === '1';

await build({
  entryPoints: {
    main: 'apps/desktop/src/main.ts',
    preload: 'apps/desktop/src/preload.ts',
    runtime: 'apps/desktop/src/runtime-process.ts',
    'character-validator-preload': 'apps/desktop/src/character-validator-preload.ts',
  },
  outdir: 'dist/desktop',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:sqlite'],
  minify,
  sourcemap,
  logLevel: 'info',
});
await build({
  entryPoints: ['apps/desktop/src/character-validator-page.ts'],
  outfile: 'dist/desktop/character-validator.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome142',
  minify,
  sourcemap,
  logLevel: 'info',
});
if (!sourcemap) {
  await Promise.all(
    [
      'dist/desktop/main.cjs.map',
      'dist/desktop/preload.cjs.map',
      'dist/desktop/runtime.cjs.map',
      'dist/desktop/character-validator-preload.cjs.map',
      'dist/desktop/character-validator.js.map',
    ].map((file) => rm(file, { force: true })),
  );
}
await copyFile(
  'apps/desktop/src/character-validator.html',
  'dist/desktop/character-validator.html',
);
