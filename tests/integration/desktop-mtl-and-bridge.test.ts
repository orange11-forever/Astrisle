import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractMtlTexturePath,
  parseMtlTextures,
  SUPPORTED_MTL_TEXTURE_CHANNELS,
} from '../../apps/desktop/src/mtl-parser';
import { packageCharacterFile } from '../../apps/desktop/src/character-import';
import { CharacterStore } from '../../apps/desktop/src/characters';
import { contentSecurityPolicy } from '../../apps/desktop/src/security';
import { makeGlb } from '../fixtures/character-model';

class MockUtilityProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  posted: unknown[] = [];
  killed = false;

  postMessage(message: unknown) {
    this.posted.push(message);
    this.emit('posted', message);
  }

  kill() {
    this.killed = true;
    this.emit('exit', 0);
    return true;
  }
}

let currentMockChild: MockUtilityProcess | undefined;

vi.mock('electron', () => ({
  utilityProcess: {
    fork: vi.fn(() => {
      currentMockChild = new MockUtilityProcess();
      return currentMockChild;
    }),
  },
}));

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  currentMockChild = undefined;
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('pure-TS MTL parser', () => {
  it('extracts all standard and extended texture channels across materials', () => {
    const mtl = [
      '\uFEFF# Wavefront MTL fixture',
      'newmtl body # primary body material',
      'Ka 0.1 0.1 0.1',
      'Kd 0.8 0.8 0.8',
      'map_Kd albedo.png',
      'map_Ks specular.jpg',
      'map_Ke emissive.webp',
      'map_Ka ambient.png',
      'map_d alpha.png',
      'map_Ns gloss.png',
      'norm normal.png',
      'map_bump bump1.png',
      'bump bump2.png',
      'disp height.png',
      '',
      'newmtl trim',
      'map_Pr roughness.png',
    ].join('\r\n');

    expect(parseMtlTextures(mtl)).toEqual([
      { material: 'body', channel: 'map_kd', path: 'albedo.png' },
      { material: 'body', channel: 'map_ks', path: 'specular.jpg' },
      { material: 'body', channel: 'map_ke', path: 'emissive.webp' },
      { material: 'body', channel: 'map_ka', path: 'ambient.png' },
      { material: 'body', channel: 'map_d', path: 'alpha.png' },
      { material: 'body', channel: 'map_ns', path: 'gloss.png' },
      { material: 'body', channel: 'norm', path: 'normal.png' },
      { material: 'body', channel: 'map_bump', path: 'bump1.png' },
      { material: 'body', channel: 'bump', path: 'bump2.png' },
      { material: 'body', channel: 'disp', path: 'height.png' },
      { material: 'trim', channel: 'map_pr', path: 'roughness.png' },
    ]);
    expect(SUPPORTED_MTL_TEXTURE_CHANNELS.has('map_kd')).toBe(true);
    expect(SUPPORTED_MTL_TEXTURE_CHANNELS.has('map_pr')).toBe(false);
  });

  it('strips standard MTL texture options, handles quoted paths, spaces, tabs, and inline comments', () => {
    expect(extractMtlTexturePath('-o 0.5 0.5 0 -s 2 2 1 textures/albedo.png')).toBe(
      'textures/albedo.png',
    );
    expect(extractMtlTexturePath('-o 0.25 0.75 -s 1 1 textures/space name.png')).toBe(
      'textures/space name.png',
    );
    expect(
      extractMtlTexturePath(
        '-bm 1.5 -mm 0.1 0.9 -t 0 0 0 -clamp on -blendu off -blendv on -imfchan m -texres 1024 bump.png # bump',
      ),
    ).toBe('bump.png');
    expect(extractMtlTexturePath('-o 0 0 0 "textures/hero #1 map.png" # comment')).toBe(
      'textures/hero #1 map.png',
    );
    expect(extractMtlTexturePath("'textures/single quoted.png'")).toBe(
      'textures/single quoted.png',
    );
    expect(parseMtlTextures('newmtl tabmat\nmap_Kd\t-bm 0.5\ttextures/tabbed.png\n')).toEqual([
      { material: 'tabmat', channel: 'map_kd', path: 'textures/tabbed.png' },
    ]);
  });

  it('handles empty, comment-only, and malformed option-only inputs gracefully', () => {
    expect(parseMtlTextures('')).toEqual([]);
    expect(parseMtlTextures('# only comments\n   \n# end\n')).toEqual([]);
    expect(
      parseMtlTextures('newmtl broken\nmap_Kd\nmap_Ks   # comment\nbump -bm 1.0\nmap_d ""\n'),
    ).toEqual([]);
    expect(extractMtlTexturePath('-o 0 0')).toBe('');
    expect(extractMtlTexturePath('-bm')).toBe('');
  });
});

describe('OBJ + MTL packaging without Three.js MTLLoader', () => {
  it('packages OBJ with MTL texture options, subdirectories, and spaced texture names', async () => {
    const dir = await makeTempDir('astrisle-mtl-pkg-');
    await mkdir(join(dir, 'mats', 'tex'), { recursive: true });
    await writeFile(
      join(dir, 'model.obj'),
      'mtllib mats/avatar.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl skin\nf 1 2 3\n',
    );
    await writeFile(
      join(dir, 'mats', 'avatar.mtl'),
      [
        '# Avatar material',
        'newmtl skin',
        'map_Kd -o 0 0 0 -s 1 1 1 "tex/base color.png"',
        'map_bump -bm 0.8 tex/normal map.png',
        'map_d -clamp on tex/opacity.png # alpha',
      ].join('\n'),
    );
    await writeFile(join(dir, 'mats', 'tex', 'base color.png'), 'png-color');
    await writeFile(join(dir, 'mats', 'tex', 'normal map.png'), 'png-normal');
    await writeFile(join(dir, 'mats', 'tex', 'opacity.png'), 'png-alpha');

    const packaged = await packageCharacterFile(join(dir, 'model.obj'));
    expect(packaged.format).toBe('obj');
    const bundle = JSON.parse(packaged.bytes.toString('utf8')) as {
      files: Record<string, string>;
    };
    expect(Object.keys(bundle.files).sort()).toEqual([
      'mats/avatar.mtl',
      'mats/tex/base color.png',
      'mats/tex/normal map.png',
      'mats/tex/opacity.png',
      'model.obj',
    ]);
  });

  it('rejects unsupported MTL texture channels cleanly', async () => {
    const dir = await makeTempDir('astrisle-mtl-unsupported-');
    await writeFile(
      join(dir, 'model.obj'),
      'mtllib avatar.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n',
    );
    await writeFile(join(dir, 'avatar.mtl'), 'newmtl skin\nmap_Ka ambient.png\n');
    await writeFile(join(dir, 'ambient.png'), 'png-data');

    await expect(packageCharacterFile(join(dir, 'model.obj'))).rejects.toThrow(/不支持.*map_ka/i);
  });
});

describe('CharacterStore asset pruning and pending import expiration', () => {
  it('prunes unreferenced assets on replacement and reset while preserving shared assets', async () => {
    const dir = await makeTempDir('astrisle-char-prune-');
    const store = new CharacterStore(join(dir, 'profile'));
    const glbA = join(dir, 'a.glb');
    const glbB = join(dir, 'b.glb');
    await writeFile(glbA, makeGlb());
    // Embed distinct generator string so the second GLB has a distinct content hash
    await writeFile(
      glbB,
      makeGlb({
        asset: { version: '2.0', generator: 'astrisle-alt' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
        buffers: [{ byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: 'VEC3',
            min: [0, 0, 0],
            max: [1, 2, 0],
          },
        ],
      }),
    );

    const first = await store.importFile('mori', glbA);
    const second = await store.importFile('luma', glbA);
    expect(first.model!.assetId).toBe(second.model!.assetId);

    // Replacing mori with glbB must keep glbA because luma still references it
    const replaced = await store.importFile('mori', glbB);
    expect(replaced.model!.assetId).not.toBe(first.model!.assetId);
    const assetsDir = join(dir, 'profile', 'character-assets');
    expect((await readdir(assetsDir)).sort()).toEqual(
      [`${first.model!.assetId}.glb`, `${replaced.model!.assetId}.glb`].sort(),
    );

    // Resetting luma leaves glbA unreferenced, so it should be unlinked while glbB stays
    await store.update('luma', { resetModel: true });
    expect(await readdir(assetsDir)).toEqual([`${replaced.model!.assetId}.glb`]);

    // Resetting mori leaves no references, so glbB should also be unlinked
    await store.update('mori', { resetModel: true });
    expect(await readdir(assetsDir)).toEqual([]);
  });

  it('auto-expires staged pending import buffers after 10 minutes', async () => {
    const dir = await makeTempDir('astrisle-char-ttl-');
    const source = join(dir, 'avatar.glb');
    await writeFile(source, makeGlb());

    vi.useFakeTimers();
    const store = new CharacterStore(join(dir, 'profile'), async () => ({
      triangleCount: 1,
      animationCount: 0,
      hasSkins: false,
    }));
    const pending = await store.prepareImport('mori', source);

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);

    await expect(
      store.completeImport('mori', pending.importId, {
        triangleCount: 1,
        animationCount: 0,
        hasSkins: false,
      }),
    ).rejects.toThrow(/过期/);
  });
});

describe('RuntimeBridge shutdown timeout and CSP hardening', () => {
  it('resolves cleanly when runtime replies to close()', async () => {
    const { RuntimeBridge } = await import('../../apps/desktop/src/runtime-bridge');
    const bridge = new RuntimeBridge('fake-runtime.cjs');
    const child = currentMockChild!;

    child.on('posted', (msg: { id: string; method: string }) => {
      if (msg.method === 'close') {
        child.emit('message', { id: msg.id, value: undefined });
      }
    });

    await bridge.close(200);
    expect(child.killed).toBe(false);
  });

  it('kills the utility process when close() times out instead of hanging', async () => {
    const { RuntimeBridge } = await import('../../apps/desktop/src/runtime-bridge');
    const bridge = new RuntimeBridge('fake-runtime.cjs');
    const child = currentMockChild!;

    await bridge.close(50);
    expect(child.killed).toBe(true);
  });

  it('kills the utility process when close() rejects with an error', async () => {
    const { RuntimeBridge } = await import('../../apps/desktop/src/runtime-bridge');
    const bridge = new RuntimeBridge('fake-runtime.cjs');
    const child = currentMockChild!;

    child.on('posted', (msg: { id: string; method: string }) => {
      if (msg.method === 'close') {
        child.emit('message', { id: msg.id, error: 'close failed' });
      }
    });

    await bridge.close(200);
    expect(child.killed).toBe(true);
  });

  it('includes frame-src none and form-action none in production and dev CSP', () => {
    for (const policy of [
      contentSecurityPolicy(),
      contentSecurityPolicy('http://127.0.0.1:5173'),
    ]) {
      expect(policy).toContain("frame-src 'none'");
      expect(policy).toContain("form-action 'none'");
    }
  });
});
