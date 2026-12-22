import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Html } from '../scene-primitives';
import * as THREE from 'three';
import type { CharacterProfile } from '@astrisle/contracts';
import { createBlueWhaleGirl } from './blue-whale-girl';
import {
  BUILTIN_DEFAULT_MODEL_ID,
  BUILTIN_DEFAULT_ROTATION_Y,
  characterModelCache,
  disposeCharacterClone,
} from './model-cache';
import { shouldUseSyntheticDefaultCharacter } from './default-character-mode';
import { configureModelTextureSampling, useSceneQuality } from '../render-quality';
import { poseProceduralGait, sampleGaitHand } from './procedural-gait';
import { poseDefaultCharacter, teaHeld, teaSip, type CharacterMotion } from './character-pose';
import { createTeaCup, disposeTeaCup, placeTeaCup } from './tea-cup';
export type { CharacterMotion } from './character-pose';
type Props = {
  profile: CharacterProfile;
  motionRef: RefObject<CharacterMotion>;
  reduced: boolean;
  accent?: string;
  onTeaHeld?: (held: boolean) => void;
};

export function CharacterVisual(props: Props) {
  return props.profile.model ? (
    <ImportedCharacter
      key={`${props.profile.model.assetId}:${props.profile.modelRevision ?? 0}`}
      {...props}
    />
  ) : (
    <DefaultCharacter {...props} />
  );
}

/** The presentation launcher reveals its window only after these meshes have actually drawn. */
function useRenderedIdentity(id: CharacterProfile['id'], identity: string, root?: THREE.Object3D) {
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    if (!root) return;
    const attribute = `data-character-${id}`;
    const restore: Array<() => void> = [];
    const detach = () => {
      for (const reset of restore.splice(0)) reset();
    };
    root.traverse((object) => {
      if (!(object as THREE.Mesh).isMesh) return;
      const mesh = object as THREE.Mesh;
      const previous = mesh.onAfterRender;
      const report: THREE.Mesh['onAfterRender'] = function (...args) {
        previous.apply(mesh, args);
        if (args[0] !== gl) return;
        gl.domElement.setAttribute(attribute, identity);
        detach();
      };
      mesh.onAfterRender = report;
      restore.push(() => {
        if (mesh.onAfterRender === report) mesh.onAfterRender = previous;
      });
    });
    invalidate();
    return () => {
      detach();
      if (gl.domElement.getAttribute(attribute) === identity)
        gl.domElement.removeAttribute(attribute);
    };
  }, [id, identity, root, gl, invalidate]);
}

function ProceduralFallbackCharacter({
  profile,
  motionRef,
  reduced,
  accent,
  reportIdentity,
  onTeaHeld,
}: Props & { reportIdentity: boolean }) {
  const color =
    accent || (profile.id === 'mori' ? '#497a75' : profile.id === 'luma' ? '#818ba9' : '#ceb8a1');
  const model = useMemo(() => createBlueWhaleGirl({ accent: color }), [color]);
  useRenderedIdentity(profile.id, 'builtin', reportIdentity ? model.root : undefined);
  const cup = useMemo(createTeaCup, [model]);
  const handPoint = useMemo(() => new THREE.Vector3(), []);
  const hand = useMemo(() => model.joints.rightArm.getObjectByName('Right_hand')!, [model]);
  const retirement = useRef<
    { model: typeof model; timer: ReturnType<typeof setTimeout> } | undefined
  >(undefined);
  const parcel = useMemo(() => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.035, 0.25),
      new THREE.MeshStandardMaterial({ color: '#e7eef0', roughness: 0.8 }),
    );
    mesh.name = 'handoff-parcel';
    mesh.position.set(0, -0.29, 0.13);
    mesh.visible = false;
    return mesh;
  }, [model]);
  useEffect(() => {
    if (retirement.current?.model === model) {
      clearTimeout(retirement.current.timer);
      retirement.current = undefined;
    }
    model.joints.rightArm.add(parcel);
    model.root.add(cup);
    motionRef.current.leisureCapable = true;
    return () => {
      model.joints.rightArm.remove(parcel);
      cup.removeFromParent();
      motionRef.current.leisureCapable = false;
      const timer = setTimeout(() => {
        model.dispose();
        disposeTeaCup(cup);
        parcel.geometry.dispose();
        parcel.material.dispose();
        if (retirement.current?.timer === timer) retirement.current = undefined;
      }, 0);
      retirement.current = { model, timer };
    };
  }, [model, parcel, cup, motionRef]);
  useFrame(() => {
    poseDefaultCharacter(model, motionRef.current, reduced);
    const { leisure, carrying } = motionRef.current;
    parcel.visible = carrying && !leisure;
    cup.visible = !reduced && teaHeld(leisure);
    if (cup.visible) {
      model.root.updateWorldMatrix(true, true);
      hand.getWorldPosition(handPoint);
      model.root.worldToLocal(handPoint);
      placeTeaCup(cup, handPoint, -1, leisure?.teaAction === 'sip' ? teaSip(leisure.time) : 0);
    }
    onTeaHeld?.(cup.visible);
  }, -1);
  return <primitive object={model.root} dispose={null} />;
}

function DefaultCharacter(props: Props) {
  if (shouldUseSyntheticDefaultCharacter()) {
    return <ProceduralFallbackCharacter {...props} reportIdentity />;
  }
  return (
    <ModelCharacter
      {...props}
      assetId={BUILTIN_DEFAULT_MODEL_ID}
      identity="builtin"
      rotationY={props.profile.rotationY ?? BUILTIN_DEFAULT_ROTATION_Y}
      fallback
    />
  );
}

function ImportedCharacter(props: Props) {
  return (
    <ModelCharacter
      {...props}
      assetId={props.profile.model!.assetId}
      identity={props.profile.model!.assetId}
      rotationY={props.profile.rotationY ?? 0}
      fallback={false}
    />
  );
}

function ModelCharacter({
  profile,
  motionRef,
  reduced,
  accent,
  assetId,
  identity,
  rotationY,
  fallback,
  onTeaHeld,
}: Props & {
  assetId: string;
  identity: string;
  rotationY: number;
  fallback: boolean;
}) {
  const quality = useSceneQuality();
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const [loaded, setLoaded] = useState<{ root: THREE.Group; clips: THREE.AnimationClip[] }>();
  const [error, setError] = useState('');
  useRenderedIdentity(profile.id, identity, loaded?.root);
  const mixer = useRef<THREE.AnimationMixer | undefined>(undefined);
  const actions = useRef<
    | { walk: THREE.AnimationAction; work: THREE.AnimationAction; idle: THREE.AnimationAction }
    | undefined
  >(undefined);
  const active = useRef<THREE.AnimationAction | undefined>(undefined);
  const heldCup = useRef<THREE.Group | undefined>(undefined);
  const handPoint = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    if (!fallback) motionRef.current.leisureCapable = false;
    setError('');
    let alive = true;
    let instance: THREE.Group | undefined;
    const lease = characterModelCache.acquire(assetId);
    lease.ready
      .then((asset) => {
        if (!alive) return;
        instance = asset.instantiate({ procedural: true, rotationY });
        if (asset.animations.length) {
          const nextMixer = new THREE.AnimationMixer(instance);
          const pick = (pattern: RegExp) =>
            nextMixer.clipAction(
              asset.animations.find((item) => pattern.test(item.name)) ?? asset.animations[0]!,
            );
          mixer.current = nextMixer;
          actions.current = {
            walk: pick(/walk|run|走|跑/i),
            work: pick(/work|act|工作/i),
            idle: pick(/idle|stand|待机/i),
          };
        } else {
          mixer.current = undefined;
          actions.current = undefined;
        }
        setLoaded({ root: instance, clips: asset.animations });
      })
      .catch((reason: unknown) => {
        if (alive) setError(reason instanceof Error ? reason.message : '模型加载失败');
      });
    return () => {
      alive = false;
      mixer.current?.stopAllAction();
      if (instance) {
        mixer.current?.uncacheRoot(instance);
        disposeCharacterClone(instance);
      }
      mixer.current = undefined;
      actions.current = undefined;
      active.current = undefined;
      motionRef.current.leisureCapable = false;
      lease.release();
    };
  }, [assetId, rotationY]);
  useEffect(() => {
    if (!loaded && fallback) {
      motionRef.current.leisureCapable = true;
      return;
    }
    const capable =
      !!loaded?.root.userData.proceduralGait && sampleGaitHand(loaded.root, handPoint);
    motionRef.current.leisureCapable = capable;
    if (!capable || !loaded) return;
    const body = loaded.root.getObjectByName('Imported_character_normalized');
    if (!body) return;
    const cup = createTeaCup();
    body.add(cup);
    heldCup.current = cup;
    return () => {
      disposeTeaCup(cup);
      heldCup.current = undefined;
      motionRef.current.leisureCapable = false;
    };
  }, [loaded, fallback, motionRef, handPoint]);
  useLayoutEffect(() => {
    if (
      loaded &&
      configureModelTextureSampling(loaded.root, quality, gl.capabilities.getMaxAnisotropy())
    )
      invalidate();
  }, [loaded, quality, gl, invalidate]);
  useFrame((_state, delta) => {
    if (!loaded) return;
    if (loaded.root.userData.proceduralGait) {
      const { phase = 0, strength = 0, time, working, leisure } = motionRef.current;
      poseProceduralGait(loaded.root, {
        phase,
        strength: reduced ? 0 : strength,
        time: reduced ? 0 : time,
        working: !reduced && working,
        leisure: reduced && leisure ? { ...leisure, time: 0, teaAction: 'rest' } : leisure,
      });
      if (heldCup.current) {
        heldCup.current.visible = !reduced && teaHeld(leisure);
        if (heldCup.current.visible) {
          heldCup.current.visible = sampleGaitHand(loaded.root, handPoint);
          if (heldCup.current.visible)
            placeTeaCup(
              heldCup.current,
              handPoint,
              1,
              leisure?.teaAction === 'sip' ? teaSip(leisure.time) : 0,
            );
        }
      }
      onTeaHeld?.(Boolean(heldCup.current?.visible));
      return;
    }
    onTeaHeld?.(false);
    if (!mixer.current || !actions.current) return;
    if (reduced) {
      if (active.current) {
        mixer.current.stopAllAction();
        active.current = undefined;
      }
      return;
    }
    const { walking, working } = motionRef.current;
    const next = walking
      ? actions.current.walk
      : working
        ? actions.current.work
        : actions.current.idle;
    if (active.current !== next) {
      active.current?.fadeOut(0.2);
      next.reset().fadeIn(0.2).play();
      active.current = next;
    }
    mixer.current.update(Math.min(delta, 0.05));
  }, -1);
  if (!loaded) {
    if (fallback) {
      return (
        <ProceduralFallbackCharacter
          profile={profile}
          motionRef={motionRef}
          reduced={reduced}
          accent={accent}
          reportIdentity={Boolean(error)}
          onTeaHeld={onTeaHeld}
        />
      );
    }
    return (
      <group>
        <mesh position={[0, 0.9, 0]}>
          <capsuleGeometry args={[0.25, 1.1, 4, 8]} />
          <meshStandardMaterial
            color={error ? '#ad7585' : '#899eaf'}
            wireframe
            transparent
            opacity={0.7}
          />
        </mesh>
        <Html position={[0, 1.95, 0]} center zIndexRange={[4, 0]}>
          <span className="scene-label" role="status" title={error || undefined}>
            {error ? `角色加载失败：${error}` : `${profile.displayName} · 模型加载中`}
          </span>
        </Html>
      </group>
    );
  }
  return (
    <group rotation={[0, (rotationY * Math.PI) / 180, 0]}>
      <primitive object={loaded.root} dispose={null} />
      <mesh position={[0, 0.925, 0]}>
        <boxGeometry args={[1.1, 1.85, 0.8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}
