import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  BUILTIN_DEFAULT_MODEL_ID,
  createCharacterModelCache,
  disposeCharacterClone,
  loadCharacterModelBytes,
} from './model-cache';
import { shouldUseSyntheticDefaultCharacter } from './default-character-mode';
import { humanoidGlb } from '../../../../tests/fixtures/island-life';
import { characterDocument, makeGlb } from '../../../../tests/fixtures/character-model';
import {
  asciiFbx,
  asciiStl,
  binaryFbx,
  binaryStl,
  formatBundle,
} from '../../../../tests/fixtures/character-formats';
import { inspectCharacterImport } from './model-cache';

it.each([
  ['ASCII STL', formatBundle('stl', asciiStl), 0],
  ['binary STL', formatBundle('stl', binaryStl()), 0],
  ['animated FBX', formatBundle('fbx', asciiFbx), 1],
  ['binary FBX', formatBundle('fbx', binaryFbx()), 0],
] as const)(
  'loads and normalizes real %s geometry and preserves its animations',
  async (_name, bytes, animationCount) => {
    expect(await inspectCharacterImport(bytes)).toEqual({
      triangleCount: 1,
      animationCount,
      hasSkins: false,
    });
    const cache = createCharacterModelCache(async () => bytes);
    const lease = cache.acquire('format');
    const model = await lease.ready;
    expect(model.animations).toHaveLength(animationCount);
    const bounds = new THREE.Box3().setFromObject(model.instantiate());
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(1.85);
    lease.release();
  },
);

it('rejects unsupported FBX materials instead of silently changing appearance', async () => {
  await expect(
    inspectCharacterImport(
      formatBundle('fbx', asciiFbx.replace('"phong"', '"unsupported-custom-shader"')),
    ),
  ).rejects.toThrow(/不支持/);
});

describe('shared custom character resources', () => {
  it('shares inferred skin geometry but owns separate bones and retires the template once', async () => {
    const cache = createCharacterModelCache(async () => humanoidGlb());
    const lease = cache.acquire('humanoid'),
      model = await lease.ready;
    const a = model.instantiate({ procedural: true }),
      b = model.instantiate({ procedural: true });
    const first = a.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh;
    const second = b.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh;
    expect(first.geometry).toBe(second.geometry);
    a.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 1, 5), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObject(a, true).length).toBe(0);
    expect(first.skeleton.bones[0]).not.toBe(second.skeleton.bones[0]);
    let disposals = 0;
    first.geometry.addEventListener('dispose', () => disposals++);
    disposeCharacterClone(a);
    expect(disposals).toBe(0);
    disposeCharacterClone(b);
    lease.release();
    await new Promise((done) => setTimeout(done, 5));
    expect(disposals).toBe(1);
  });
  it('parses once for simultaneous clones, grounds and fits them, then releases GPU resources once', async () => {
    let reads = 0;
    const cache = createCharacterModelCache(async () => {
      reads++;
      return makeGlb();
    });
    const first = cache.acquire('one');
    const second = cache.acquire('one');
    const third = cache.acquire('one');
    const [a, b, c] = await Promise.all([first.ready, second.ready, third.ready]);
    expect(reads).toBe(1);
    const cloneA = a.instantiate();
    const cloneB = b.instantiate();
    const cloneC = c.instantiate();
    const geometry = (cloneA.getObjectByProperty('isMesh', true) as THREE.Mesh).geometry;
    expect((cloneB.getObjectByProperty('isMesh', true) as THREE.Mesh).geometry).toBe(geometry);
    expect((cloneC.getObjectByProperty('isMesh', true) as THREE.Mesh).geometry).toBe(geometry);
    expect(cloneA).not.toBe(cloneB);
    const bounds = new THREE.Box3().setFromObject(cloneA);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(1.85);
    expect(bounds.getCenter(new THREE.Vector3()).x).toBeCloseTo(0);
    let disposed = 0;
    geometry.addEventListener('dispose', () => disposed++);
    first.release();
    second.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(disposed).toBe(0);
    third.release();
    third.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(disposed).toBe(1);
  });

  it('loads the bundled default maid via HTTP fetch in dev/browser and via desktop IPC on file://', async () => {
    const httpBytes = new Uint8Array([1, 2, 3]);
    const ipcBytes = new Uint8Array([4, 5, 6]);
    const calls: string[] = [];

    const fromHttp = await loadCharacterModelBytes(BUILTIN_DEFAULT_MODEL_ID, {
      protocol: 'http:',
      fetchBytes: async (url) => {
        calls.push(`fetch:${url}`);
        return httpBytes;
      },
      hostLoad: async (id) => {
        calls.push(`ipc:${id}`);
        return ipcBytes;
      },
    });
    expect(fromHttp).toEqual(httpBytes);

    const fromFile = await loadCharacterModelBytes(BUILTIN_DEFAULT_MODEL_ID, {
      protocol: 'file:',
      fetchBytes: async (url) => {
        calls.push(`fetch:${url}`);
        return httpBytes;
      },
      hostLoad: async (id) => {
        calls.push(`ipc:${id}`);
        return ipcBytes;
      },
    });
    expect(fromFile).toEqual(ipcBytes);
    expect(calls).toEqual(['fetch:./models/default-maid.glb', `ipc:${BUILTIN_DEFAULT_MODEL_ID}`]);
  });

  it('uses the bundled maid model by default and switches to synthetic only when flagged for tests', () => {
    expect(shouldUseSyntheticDefaultCharacter()).toBe(false);
    expect(shouldUseSyntheticDefaultCharacter({ syntheticFlag: undefined })).toBe(false);
    expect(shouldUseSyntheticDefaultCharacter({ syntheticFlag: '0' })).toBe(false);
    expect(shouldUseSyntheticDefaultCharacter({ syntheticFlag: '1' })).toBe(true);
  });

  it('keeps a pending load shared through a StrictMode-style release and reacquire', async () => {
    let reads = 0;
    let finish!: (bytes: Uint8Array) => void;
    const cache = createCharacterModelCache(() => {
      reads++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const first = cache.acquire('one');
    first.release();
    const second = cache.acquire('one');
    finish(makeGlb());
    expect(await second.ready).toBe(await first.ready);
    expect(reads).toBe(1);
    second.release();
  });

  it('evicts failed imports so a corrected load can retry', async () => {
    let failing = true;
    const cache = createCharacterModelCache(async () => {
      if (failing) throw new Error('missing private asset');
      return makeGlb();
    });
    const failed = cache.acquire('one');
    await expect(failed.ready).rejects.toThrow('missing private asset');
    failed.release();
    failing = false;
    const retried = cache.acquire('one');
    await expect(retried.ready).resolves.toBeDefined();
    retried.release();
  });

  it('disposes shared materials once even when the file contains several scenes', async () => {
    const document = characterDocument();
    document.scenes.push({ nodes: [0] });
    const cache = createCharacterModelCache(async () => makeGlb(document));
    const lease = cache.acquire('two-scenes');
    const model = await lease.ready;
    const mesh = model.instantiate().getObjectByProperty('isMesh', true) as THREE.Mesh;
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    let disposed = 0;
    material.addEventListener('dispose', () => disposed++);
    lease.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(disposed).toBe(1);
  });
});
