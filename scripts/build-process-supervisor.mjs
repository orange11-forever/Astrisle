import { buildWinHelper } from './build-win-helpers.mjs';

await buildWinHelper({
  source: 'workers/process/ProcessSupervisor.cs',
  output: 'dist/helpers/process-supervisor.exe',
  extraReferences: ['System.Web.Extensions.dll'],
});
