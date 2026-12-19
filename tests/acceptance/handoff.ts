import type { Artifact, ProjectSnapshot } from '../../packages/contracts/src/index';
import type { CheckRecord, RenderHandoff } from './schema';

// Acceptance is for Windows, even when a scripted fixture runs on another OS.
const pathKey = (path: string) => path.replaceAll('\\', '/').toLowerCase();

function currentByPath(artifacts: readonly Artifact[]) {
  const current = new Map<string, Artifact[]>();
  for (const artifact of artifacts) {
    if (artifact.validity !== 'current') continue;
    const key = pathKey(artifact.relativePath);
    const matching = current.get(key) ?? [];
    matching.push(artifact);
    current.set(key, matching);
  }
  return current;
}

export function checkCurrentPaths(artifacts: readonly Artifact[]): CheckRecord {
  const conflicts: string[] = [];
  for (const [path, matching] of currentByPath(artifacts)) {
    if (matching.length < 2) continue;
    const reason =
      new Set(matching.map(({ sha256 }) => sha256)).size === 1
        ? 'Same-byte duplicate registration'
        : 'Conflicting bytes';
    conflicts.push(
      `${reason} at ${path}: ${matching.map(({ versionId }) => versionId).join(', ')}`,
    );
  }
  return {
    name: 'current-paths',
    status: conflicts.length ? 'failed' : 'passed',
    detail: conflicts.length
      ? conflicts.join('; ')
      : 'Every current artifact has a unique Windows path',
  };
}

/** A declared handoff requires the renderer to consume published upstream versions, not republish its inputs. */
export function checkRenderHandoffs(
  snapshot: Pick<ProjectSnapshot, 'artifacts' | 'tasks'>,
  handoffs: readonly RenderHandoff[],
): CheckRecord[] {
  const current = currentByPath(snapshot.artifacts);
  return handoffs.map((handoff) => {
    const name = `upstream-render:${handoff.path}`;
    try {
      const outputs = current.get(pathKey(handoff.path));
      if (outputs?.length !== 1) throw new Error(`Expected one current output for ${handoff.path}`);
      const output = outputs[0];
      const renderer = snapshot.tasks.find(({ id }) => id === output.taskId);
      if (!renderer) throw new Error('Rendering task is missing');
      // Resolve the rendered version itself even if another current record uses the same path.
      // The independent current-paths check still rejects those duplicate records.
      const sourceKey = pathKey(handoff.source);
      const sources = current
        .get(sourceKey)
        ?.filter(({ versionId }) => versionId === output.renderedFromVersionId);
      if (sources?.length !== 1)
        throw new Error(
          `Rendered version ${output.renderedFromVersionId ?? '(missing)'} does not match current ${handoff.source}`,
        );
      const source = sources[0];
      if (!output.inputVersions.includes(source.versionId))
        throw new Error(`Rendered output did not record input version ${source.versionId}`);
      const upstreamFailure = (input: Artifact) => {
        const producer = snapshot.tasks.find(({ id }) => id === input.taskId);
        const path = input.relativePath;
        if (!producer || producer.kind === 'review')
          return `Source author task is missing for ${path}`;
        if (producer.id === renderer.id)
          return `Source ${path} was registered by the renderer itself`;
        if (!renderer.dependencies.includes(producer.id))
          return `Renderer lacks a direct dependency on the producer of ${path}`;
        if (!renderer.inputVersions.includes(input.versionId))
          return `Renderer did not pin ${path} (${input.versionId})`;
      };
      const failure = upstreamFailure(source);
      if (failure) throw new Error(failure);
      for (const path of new Set((handoff.pinnedSources ?? []).map(pathKey))) {
        if (path === sourceKey) continue;
        const inputs = (current.get(path) ?? []).filter((input) => !upstreamFailure(input));
        if (inputs.length !== 1)
          throw new Error(
            `Expected one current pinned version from a direct upstream producer of ${path}; found ${inputs.length}`,
          );
      }
      return {
        name,
        status: 'passed',
        detail: `Rendered from upstream ${handoff.source} (${source.versionId}); all declared inputs pinned`,
      };
    } catch (error) {
      return {
        name,
        status: 'failed',
        detail: error instanceof Error ? error.message : 'Render handoff verification failed',
      };
    }
  });
}
