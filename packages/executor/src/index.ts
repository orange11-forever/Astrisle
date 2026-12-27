import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  Capability,
  ToolContext,
  ToolDefinition,
  ToolExecutor,
  ToolResult,
} from '../../contracts/src/index';
import { guardPath, assertPlainPath, contained, ToolError } from './path-guard';
import { runProcess, redact } from './process';
import { MAX_WEB_QUERY, webRead, webSearch, type HostLookup } from './web';
import { learnSearch, searchLearn } from './learn-mcp';

const MAX_TEXT = 1024 * 1024,
  MAX_OUTPUT = 64 * 1024,
  MAX_ENTRIES = 2000;
const stringSchema = { type: 'string', maxLength: 2048 };
const textSchema = { type: 'string', maxLength: MAX_TEXT };
const bounded = (s: string) =>
  s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n[output truncated]` : s;
function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}
const definitions: ToolDefinition[] = [
  {
    name: 'workspace_list',
    description:
      'List regular files/directories in the task work copy or an explicitly granted read root. Bounded; no symlinks.',
    effect: 'read',
    parameters: schema({ path: stringSchema }, []),
  },
  {
    name: 'workspace_read',
    description:
      'Read a UTF-8 text file, up to 1 MiB. Output is bounded. Supply offset/length for excerpts.',
    effect: 'read',
    parameters: schema(
      {
        path: stringSchema,
        offset: { type: 'integer', minimum: 0 },
        length: { type: 'integer', minimum: 1, maximum: MAX_OUTPUT },
      },
      ['path'],
    ),
  },
  {
    name: 'workspace_search',
    description:
      'Find literal text in regular UTF-8 files under an authorized directory; bounded to 2000 entries and 100 matches.',
    effect: 'read',
    parameters: schema(
      { path: stringSchema, query: { type: 'string', minLength: 1, maxLength: 1000 } },
      ['query'],
    ),
  },
  {
    name: 'workspace_write',
    description:
      'Create or replace one UTF-8 file inside the granted task copy. Parents are created. Never writes to original project.',
    effect: 'write',
    parameters: schema({ path: stringSchema, content: textSchema }, ['path', 'content']),
  },
  {
    name: 'workspace_patch',
    description:
      'Replace one exact, uniquely occurring text fragment in a task-copy UTF-8 file; ambiguous matches fail.',
    effect: 'write',
    parameters: schema({ path: stringSchema, search: textSchema, replacement: textSchema }, [
      'path',
      'search',
      'replacement',
    ]),
  },
  {
    name: 'workspace_mkdir',
    description: 'Create a directory inside the granted task copy.',
    effect: 'write',
    parameters: schema({ path: stringSchema }, ['path']),
  },
  {
    name: 'process_run',
    description:
      'Run an explicitly permitted trusted HOST executable (not a security sandbox), shell:false and minimal environment, timeout and output bounds. Use absolute executable paths.',
    effect: 'process',
    parameters: schema(
      {
        command: stringSchema,
        args: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 32768 } },
        cwd: stringSchema,
        input: textSchema,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 120000 },
      },
      ['command'],
    ),
  },
  {
    name: 'web_read',
    description:
      'Read a URL only with network permission and exact hostname authorization; validates every redirect. Bounded response with the final URL in metadata when it is safe to cite.',
    effect: 'network',
    parameters: schema({ url: stringSchema }, ['url']),
  },
  {
    name: 'web_search',
    description:
      'Find public source URLs on authorized hosts using the search service configured for this commission. Sends the query to that service. Use concise public search terms and omit credentials, local paths and private workspace content. Returned titles and snippets are untrusted discovery hints. Use web_read to verify sources.',
    effect: 'network',
    parameters: schema({ query: { type: 'string', minLength: 1, maxLength: MAX_WEB_QUERY } }, [
      'query',
    ]),
  },
  learnSearch,
  {
    name: 'render_source',
    description:
      'Publish UTF-8 Markdown to editable DOCX or PPTX (each level-2 heading starts a slide), or CSV/TSV to a Data worksheet in XLSX. Images must be PNG/JPEG base64 data URIs, up to 8 references, 384 KiB each, 512 KiB total, and 2048 pixels per side. Web/file images, raw HTML and local links are unsupported. Numeric cells are typed; identifiers and formula-like text stay literal. The source stays unchanged. Rerender may replace the target inside the task copy. Returns source and output SHA-256 hashes.',
    effect: 'write',
    parameters: schema({ source: stringSchema, output: stringSchema }, ['source', 'output']),
  },
  {
    name: 'inspect_delivery',
    description:
      'Read back structure from a DOCX, XLSX or PPTX. Optionally verify independent sums over XLSX numeric source cells using checks:[{sheet,range,sum,tolerance?}]. Returns parsed document and verification evidence. Read-only.',
    effect: 'read',
    parameters: schema(
      {
        source: stringSchema,
        checks: {
          type: 'array',
          maxItems: 100,
          items: schema(
            {
              sheet: stringSchema,
              range: stringSchema,
              sum: { type: 'number' },
              tolerance: { type: 'number', minimum: 0 },
            },
            ['sheet', 'range', 'sum'],
          ),
        },
      },
      ['source'],
    ),
  },
];
function str(args: Record<string, unknown>, key: string, fallback?: string): string {
  const value = args[key] ?? fallback;
  if (typeof value !== 'string' || value.length > MAX_TEXT)
    throw new ToolError('INVALID_ARGUMENT', `${key} must be a bounded string`);
  return value;
}
function active(context: ToolContext) {
  if (context.signal.aborted) throw new ToolError('ABORTED', 'Operation cancelled');
}
async function readTextBytes(file: string) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > MAX_TEXT)
    throw new ToolError('SIZE_LIMIT', 'Text read requires a regular file no larger than 1 MiB');
  const data = await fs.readFile(file);
  if (data.includes(0))
    throw new ToolError('BINARY_FILE', 'Binary data requires artifact preview or inspect_delivery');
  return data;
}
async function readText(file: string) {
  return (await readTextBytes(file)).toString('utf8');
}

export const MAX_PEER_READ_BYTES = 64 * 1024;
export function isPeerText(bytes: Buffer): boolean {
  const text = bytes.toString('utf8');
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) && Buffer.from(text, 'utf8').equals(bytes);
}
function redactJsonValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactJsonValue(v);
    return out;
  }
  return value;
}
function numeric(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > max)
    throw new ToolError('INVALID_ARGUMENT', 'Numeric argument outside supported range');
  return Number(value);
}
export function createExecutor(options: {
  projectRoot: string;
  pythonPath?: string;
  supervisorPath?: string;
  safeApplyPath?: string;
  workerPath?: string;
  lookup?: HostLookup;
}): ToolExecutor {
  const supervisorPath =
    options.supervisorPath || path.join(options.projectRoot, 'dist/helpers/process-supervisor.exe');
  const safeApplyPath =
    options.safeApplyPath || path.join(options.projectRoot, 'dist/helpers/safe-apply.exe');
  const python =
    options.pythonPath ||
    path.join(
      options.projectRoot,
      '.venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    );
  const worker = options.workerPath || path.join(options.projectRoot, 'workers/office/worker.py');
  const workerArgs = ['-I', worker];
  let publishingAvailable: { available: true; detail: string } | undefined;
  let publishingInFlight: Promise<{ available: boolean; detail: string }> | undefined;
  async function publishingCapability() {
    try {
      await Promise.all([fs.access(python), fs.access(worker)]);
      const probe = await runProcess(python, workerArgs, {
        cwd: path.dirname(worker),
        supervisorPath,
        signal: AbortSignal.timeout(15000),
        timeoutMs: 15000,
        input: JSON.stringify({ operation: 'capabilities', schemaVersion: 1 }),
        outputLimit: 4096,
      });
      const receipt = JSON.parse(probe.output);
      if (!probe.reason && probe.exitCode === 0 && receipt?.ok && receipt.available === true)
        return {
          available: true,
          detail:
            'Local Python renders Markdown to DOCX/PPTX and CSV/TSV to XLSX; read back structure and independently check numeric source cells.',
        };
    } catch {
      // Report missing local setup or a failed worker probe.
    }
    return {
      available: false,
      detail: 'Install workers/office/requirements.txt in the project-local Python environment.',
    };
  }
  function probePublishing(): Promise<{ available: boolean; detail: string }> {
    if (publishingAvailable) return Promise.resolve(publishingAvailable);
    if (!publishingInFlight) {
      publishingInFlight = publishingCapability()
        .then((result) => {
          if (result.available) {
            publishingAvailable = { available: true, detail: result.detail };
          }
          return result;
        })
        .finally(() => {
          publishingInFlight = undefined;
        });
    }
    return publishingInFlight;
  }
  return {
    definitions: () => structuredClone(definitions),
    async capabilities(): Promise<Capability[]> {
      const supervised =
        process.platform !== 'win32' ||
        (await fs.stat(supervisorPath).then(
          (stat) => stat.isFile(),
          () => false,
        ));
      const publishing = supervised
        ? await probePublishing()
        : {
            available: false,
            detail: 'Build the Windows process supervisor before using local publishing.',
          };
      return [
        {
          id: 'workspace',
          name: 'Scoped file tools',
          available: true,
          detail:
            'Managed task copies; rejects parent traversal, symlinks and junctions. Trusted host, not hostile-process isolation.',
        },
        {
          id: 'process',
          name: 'Trusted host execution',
          available: supervised,
          detail: !supervised
            ? 'Windows process supervisor is missing; build the desktop application before executing tools.'
            : process.platform === 'win32'
              ? 'Requires explicit allowProcess. No OS sandbox; Windows Job Object contains ordinary descendants and confirms zero active processes. Lost receipts remain unknown; stopping does not undo side effects.'
              : 'Requires explicit allowProcess. No OS sandbox; minimal environment, bounded logs, process-group stop with unknown retained when unconfirmed.',
        },
        {
          id: 'source_publishing',
          name: 'Local document publishing',
          ...publishing,
        },
        {
          id: 'safe_apply',
          name: 'Original-project writeback',
          available:
            process.platform === 'win32' &&
            supervised &&
            (await fs.stat(safeApplyPath).then(
              (stat) => stat.isFile(),
              () => false,
            )),
          detail:
            'Requires accepted current versions and separate confirmation. Local NTFS creates/modifications, exclusive handles, durable backups and inspect-before-recovery; unsupported paths and unreviewed deletions are refused.',
        },
      ];
    },
    async execute(name, args, context): Promise<ToolResult> {
      try {
        active(context);
        const definition = definitions.find((d) => d.name === name);
        if (!definition) throw new ToolError('UNKNOWN_TOOL', 'Unknown tool');
        if (
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          Buffer.byteLength(JSON.stringify(args)) > 2 * MAX_TEXT
        )
          throw new ToolError('INVALID_ARGUMENT', 'Tool arguments exceed size limit');
        for (const key of definition.parameters.required as string[])
          if (args[key] === undefined)
            throw new ToolError('INVALID_ARGUMENT', `Missing required argument: ${key}`);
        const properties = definition.parameters.properties as Record<string, unknown>;
        for (const key of Object.keys(args))
          if (!(key in properties))
            throw new ToolError('INVALID_ARGUMENT', `Unknown argument: ${key}`);
        if (name === learnSearch.name) return await searchLearn(args, context, options.lookup);
        if (name === 'web_read')
          return await webRead(str(args, 'url'), context, { lookup: options.lookup });
        if (name === 'web_search')
          return await webSearch(str(args, 'query'), context, { lookup: options.lookup });
        if (name === 'process_run') {
          if (!context.scope.allowProcess)
            throw new ToolError(
              'SCOPE_DENIED',
              'Explicit trusted host process permission is required',
            );
          const cwd = await guardPath(str(args, 'cwd', '.'), context, true);
          await assertPlainPath(cwd, true);
          active(context);
          if (
            args.args !== undefined &&
            (!Array.isArray(args.args) || args.args.some((v) => typeof v !== 'string'))
          )
            throw new ToolError('INVALID_ARGUMENT', 'args must be a string array');
          const result = await runProcess(str(args, 'command'), (args.args || []) as string[], {
            cwd,
            supervisorPath,
            signal: context.signal,
            input: str(args, 'input', ''),
            timeoutMs: Math.max(100, numeric(args.timeoutMs, 30000, 120000)),
          });
          return {
            ok: result.exitCode === 0 && !result.reason,
            output: bounded(result.output),
            code: result.reason
              ? result.stopStatus === 'outcome_unknown'
                ? 'OUTCOME_UNKNOWN'
                : result.reason.toUpperCase()
              : undefined,
            metadata: { ...result, output: undefined, mode: 'trusted_host', cwd },
          };
        }
        if (name === 'render_source' || name === 'inspect_delivery') {
          const source = await guardPath(str(args, 'source'), context, false);
          const request: Record<string, unknown> = {
            ...args,
            source,
            operation: name,
            schemaVersion: 1,
          };
          if (name === 'render_source')
            request.output = await guardPath(str(args, 'output'), context, true);
          active(context);
          const result = await runProcess(python, workerArgs, {
            cwd: context.workPath,
            supervisorPath,
            signal: context.signal,
            timeoutMs: 60000,
            input: JSON.stringify(request),
            outputLimit: 1024 * 1024,
          });
          if (result.reason)
            return {
              ok: false,
              output: 'Publishing worker stopped; reconcile output before retry.',
              code:
                result.stopStatus === 'outcome_unknown'
                  ? 'OUTCOME_UNKNOWN'
                  : result.reason.toUpperCase(),
              metadata: { ...result, output: undefined },
            };
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(result.output);
            if (
              result.exitCode !== 0 ||
              !parsed ||
              Array.isArray(parsed) ||
              typeof parsed.ok !== 'boolean' ||
              (name === 'render_source' &&
                parsed.ok &&
                (typeof parsed.sourceSha256 !== 'string' ||
                  !/^[a-f0-9]{64}$/.test(parsed.sourceSha256) ||
                  typeof parsed.outputSha256 !== 'string' ||
                  !/^[a-f0-9]{64}$/.test(parsed.outputSha256) ||
                  !Array.isArray(parsed.files) ||
                  parsed.files.length !== 1 ||
                  parsed.files[0] !== request.output))
            )
              throw new Error(
                'Worker did not return a successful process exit and structured response',
              );
          } catch {
            return {
              ok: false,
              code: 'WORKER_FAILED',
              output: `Invalid publishing worker response or process exit (${result.exitCode}): ${bounded(result.output)}`,
              metadata: { ...result, output: undefined },
            };
          }
          const metadata: Record<string, unknown> = {
            stopStatus: result.stopStatus,
            termination: result.termination,
            exitCode: result.exitCode,
          };
          if (typeof parsed.format === 'string') metadata.format = parsed.format;
          if (typeof parsed.sourceSha256 === 'string') metadata.sourceSha256 = parsed.sourceSha256;
          if (typeof parsed.outputSha256 === 'string') metadata.outputSha256 = parsed.outputSha256;
          if (parsed.verification && typeof parsed.verification === 'object') {
            metadata.verification = redactJsonValue(parsed.verification);
          }
          if (
            name === 'inspect_delivery' &&
            parsed.document &&
            typeof parsed.document === 'object'
          ) {
            metadata.document = redactJsonValue(parsed.document);
          }
          return {
            ok: parsed.ok === true,
            output: bounded(redact(JSON.stringify(parsed))),
            files: parsed.ok && name === 'render_source' ? [request.output as string] : [],
            code: typeof parsed.code === 'string' ? parsed.code : undefined,
            metadata,
          };
        }
        const writing = definition.effect === 'write',
          file = await guardPath(str(args, 'path', '.'), context, writing);
        active(context);
        if (name === 'workspace_list') {
          const entries = await fs.readdir(file, { withFileTypes: true });
          if (entries.length > MAX_ENTRIES)
            throw new ToolError('SIZE_LIMIT', 'Directory has too many entries');
          const items = [];
          for (const e of entries) {
            active(context);
            await guardPath(path.join(file, e.name), context, false);
            items.push({
              name: e.name,
              type: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'unsupported',
            });
          }
          return { ok: true, output: bounded(JSON.stringify(items)) };
        }
        if (name === 'workspace_read') {
          const bytes = await readTextBytes(file);
          const text = bytes.toString('utf8');
          const offset = numeric(args.offset, 0, MAX_TEXT);
          const length = numeric(args.length, MAX_OUTPUT, MAX_OUTPUT);
          const output = redact(text.slice(offset, offset + length));
          const complete =
            args.offset === undefined &&
            args.length === undefined &&
            text.length <= MAX_OUTPUT &&
            bytes.length <= MAX_PEER_READ_BYTES &&
            contained(context.workPath, file) &&
            isPeerText(bytes);
          return {
            ok: true,
            output,
            ...(complete && {
              metadata: {
                readProof: {
                  relativePath: path.relative(context.workPath, file).replaceAll('\\', '/'),
                  sha256: createHash('sha256').update(bytes).digest('hex'),
                  bytes: bytes.length,
                  complete,
                },
              },
            }),
          };
        }
        if (name === 'workspace_mkdir') {
          await guardPath(file, context, true);
          active(context);
          await fs.mkdir(file, { recursive: true });
          return { ok: true, output: 'Directory created' };
        }
        if (name === 'workspace_write' || name === 'workspace_patch') {
          let content = str(args, 'content', '');
          if (name === 'workspace_patch') {
            const previous = await readText(file),
              search = str(args, 'search');
            if (!search || previous.split(search).length !== 2)
              throw new ToolError('PATCH_CONFLICT', 'Patch search must match exactly once');
            content = previous.replace(search, () => str(args, 'replacement'));
          }
          if (Buffer.byteLength(content) > MAX_TEXT)
            throw new ToolError('SIZE_LIMIT', 'Text write exceeds 1 MiB');
          await fs.mkdir(path.dirname(file), { recursive: true });
          await guardPath(file, context, true);
          active(context);
          await fs.writeFile(file, content, 'utf8');
          return { ok: true, output: 'File written', files: [file] };
        }
        if (name === 'workspace_search') {
          const query = str(args, 'query');
          if (!query || query.length > 1000)
            throw new ToolError('INVALID_ARGUMENT', 'Search query must be 1–1000 characters');
          const matches: { path: string; line: number; text: string }[] = [];
          let count = 0;
          async function visit(directory: string): Promise<void> {
            for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
              active(context);
              if (++count > MAX_ENTRIES || matches.length >= 100) return;
              if (['.git', 'node_modules', '.venv', '__pycache__'].includes(entry.name)) continue;
              const child = await guardPath(path.join(directory, entry.name), context, false);
              if (entry.isDirectory()) await visit(child);
              else if (entry.isFile()) {
                const st = await fs.stat(child);
                if (st.size > MAX_TEXT) continue;
                const data = await fs.readFile(child);
                if (data.includes(0)) continue;
                for (const [line, value] of data.toString('utf8').split('\n').entries())
                  if (value.includes(query) && matches.length < 100)
                    matches.push({
                      path: path.relative(file, child).split(path.sep).join('/'),
                      line: line + 1,
                      text: value.slice(0, 1000),
                    });
              }
            }
          }
          await visit(file);
          return {
            ok: true,
            output: bounded(redact(JSON.stringify(matches))),
            metadata: {
              scannedEntries: count,
              truncated: count > MAX_ENTRIES || matches.length >= 100,
            },
          };
        }
        throw new ToolError('UNKNOWN_TOOL', 'Unknown tool');
      } catch (e) {
        return {
          ok: false,
          code: context.signal.aborted
            ? 'ABORTED'
            : e instanceof ToolError
              ? e.code
              : 'TOOL_FAILED',
          output: bounded(redact(e instanceof Error ? e.message : String(e))),
        };
      }
    },
  };
}
