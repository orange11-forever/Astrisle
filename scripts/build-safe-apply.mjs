import { buildWinHelper } from './build-win-helpers.mjs';

await buildWinHelper({
  source: 'workers/winfs/SafeApply.cs',
  output: 'dist/helpers/safe-apply.exe',
  extraReferences: ['System.Web.Extensions.dll'],
});
