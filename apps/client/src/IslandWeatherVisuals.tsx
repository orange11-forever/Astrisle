import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { IslandLight } from './island-daylight';
import type { IslandWeather } from './island-weather';

const CLOUD_COUNT = 18;
const RAIN_COUNT = 140;
const RAIN_MIN_Y = 0.25;
const RAIN_MAX_Y = 16.5;
const RAIN_SPAN_Y = RAIN_MAX_Y - RAIN_MIN_Y;
const RAIN_TILT_X = 0.06;
const RAIN_TILT_Z = -0.15;
const CLOUD_GAP_CENTER_X = 3.5;
const CLOUD_GAP_CENTER_Z = -7.5;

function createCloudClusterGeometry() {
  const puffs: readonly [x: number, y: number, z: number, sx: number, sy: number, sz: number][] = [
    [0, 0.14, 0, 1.45, 0.56, 1.15],
    [-1.08, -0.02, 0.26, 1.02, 0.44, 0.88],
    [1.12, -0.05, -0.2, 1.1, 0.46, 0.92],
    [0.34, 0.28, 0.56, 0.88, 0.42, 0.78],
    [-0.42, 0.22, -0.58, 0.94, 0.43, 0.82],
  ];
  const topTint = new THREE.Color('#ffffff');
  const bottomTint = new THREE.Color('#bccad9');
  const tint = new THREE.Color();
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, y, z, sx, sy, sz] of puffs) {
    const raw = new THREE.IcosahedronGeometry(1, 1);
    const geometry = raw.index ? raw.toNonIndexed() : raw;
    if (geometry !== raw) raw.dispose();
    geometry.deleteAttribute('uv');
    geometry.scale(sx, sy, sz);
    geometry.translate(x, y, z);
    const positions = geometry.getAttribute('position');
    const colors = new Float32Array(positions.count * 3);
    for (let i = 0; i < positions.count; i++) {
      const shade = THREE.MathUtils.clamp((positions.getY(i) + 0.55) / 1.25, 0, 1);
      tint
        .copy(bottomTint)
        .lerp(topTint, shade)
        .toArray(colors, i * 3);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
  }
  const merged = mergeGeometries(parts, false)!;
  for (const part of parts) part.dispose();
  return merged;
}

const CLOUD_CLUSTER_GEOMETRY = createCloudClusterGeometry();
const RAINDROP_GEOMETRY = new THREE.CylinderGeometry(0.008, 0.014, 0.86, 4);

interface CloudClusterSpec {
  baseX: number;
  baseY: number;
  baseZ: number;
  dirX: number;
  dirZ: number;
  spread: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  yaw: number;
  driftSpeed: number;
  driftPhase: number;
}

function buildCloudSpecs(): CloudClusterSpec[] {
  const specs: CloudClusterSpec[] = [];
  const placements: readonly [
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    spread: number,
  ][] = [
    // Inner overhead deck directly above island & observatory — parts cleanly on clearing
    [3.8, 17.2, -7.2, 3.2, 1.85, 2.7, 19],
    [-1.4, 16.6, -4.4, 3.5, 1.9, 2.8, 18],
    [8.2, 17.8, -5.6, 3.1, 1.75, 2.6, 18],
    [2.1, 18.4, -12.8, 3.6, 2.0, 2.9, 20],
    [-4.6, 17.4, 1.8, 3.3, 1.85, 2.7, 16],
    [5.8, 16.9, 2.6, 3.2, 1.8, 2.6, 16],
    // Mid canopy ring covering studio, harbor & glasshouse
    [-10.8, 18.2, -8.4, 4.1, 2.1, 3.4, 15],
    [-12.4, 17.6, 4.2, 3.8, 2.0, 3.1, 14],
    [-3.2, 19.2, 10.6, 4.0, 2.1, 3.2, 14],
    [11.6, 18.6, 6.4, 3.9, 2.0, 3.1, 14],
    [14.2, 19.4, -3.4, 4.2, 2.15, 3.3, 15],
    [11.8, 18.8, -14.2, 4.0, 2.05, 3.2, 16],
    [-6.4, 19.6, -16.8, 4.3, 2.2, 3.4, 16],
    // Northern sky canopy along observatory sightline so stars emerge through gaps
    [4.4, 16.8, -21.5, 4.4, 2.1, 3.3, 18],
    [-2.8, 19.8, -25.0, 4.6, 2.25, 3.5, 17],
    [11.5, 20.6, -24.2, 4.5, 2.2, 3.4, 17],
    [-12.5, 21.2, -20.5, 4.4, 2.15, 3.3, 16],
    [3.2, 21.6, -15.5, 3.8, 1.95, 3.0, 19],
  ];
  for (let i = 0; i < Math.min(CLOUD_COUNT, placements.length); i++) {
    const [baseX, baseY, baseZ, scaleX, scaleY, scaleZ, spread] = placements[i]!;
    let dx = baseX - CLOUD_GAP_CENTER_X;
    let dz = baseZ - CLOUD_GAP_CENTER_Z;
    const len = Math.hypot(dx, dz);
    if (len < 0.75) {
      const angle = i * 2.39996 + 0.4;
      dx = Math.cos(angle);
      dz = Math.sin(angle);
    } else {
      dx /= len;
      dz /= len;
    }
    specs.push({
      baseX,
      baseY,
      baseZ,
      dirX: dx,
      dirZ: dz,
      spread,
      scaleX,
      scaleY,
      scaleZ,
      yaw: (i * 1.17) % (Math.PI * 2),
      driftSpeed: 0.24 + (i % 5) * 0.07,
      driftPhase: i * 1.73,
    });
  }
  return specs;
}

const CLOUD_SPECS = buildCloudSpecs();

interface RaindropSpec {
  x: number;
  initialY: number;
  z: number;
  speed: number;
  lengthScale: number;
}

function buildRainSpecs(): RaindropSpec[] {
  let state = 0x5241494e;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  return Array.from({ length: RAIN_COUNT }, (_, i) => {
    const inner = i < Math.floor(RAIN_COUNT * 0.72);
    const angle = random() * Math.PI * 2;
    const radius = inner ? Math.sqrt(random()) * 10.5 : 8.5 + random() * 7.5;
    const x = Math.cos(angle) * radius - (inner ? 0.5 : 1.5);
    const z = Math.sin(angle) * radius - (inner ? 1.0 : 2.5);
    return {
      x,
      initialY: RAIN_MIN_Y + ((i + random() * 0.85) / RAIN_COUNT) * RAIN_SPAN_Y,
      z,
      speed: 11.5 + random() * 5.0,
      lengthScale: 0.78 + random() * 0.48,
    };
  });
}

const RAIN_SPECS = buildRainSpecs();

const noopRaycast = () => {};

const CloudDeck = memo(function CloudDeck({
  cloudCover,
  light,
  reduced,
  active,
}: {
  cloudCover: number;
  light: IslandLight;
  reduced: boolean;
  active: boolean;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const drift = useRef(0);
  const coverRef = useRef(cloudCover);
  coverRef.current = cloudCover;

  const tint = useMemo(() => {
    const color = new THREE.Color('#c2cfdd')
      .lerp(new THREE.Color('#8e829c'), light.dusk)
      .lerp(new THREE.Color('#2c3c63'), light.night);
    return `#${color.getHexString()}`;
  }, [light.dusk, light.night]);

  const opacity = THREE.MathUtils.clamp(cloudCover * 0.86, 0, 0.86);

  const updateClouds = (time: number, cover: number) => {
    const instance = mesh.current;
    if (!instance) return;
    const openness = 1 - THREE.MathUtils.clamp(cover, 0, 1);
    const sizeFactor = 0.64 + 0.36 * THREE.MathUtils.clamp(cover, 0, 1);
    for (let i = 0; i < CLOUD_SPECS.length; i++) {
      const spec = CLOUD_SPECS[i]!;
      const swayX = reduced ? 0 : Math.sin(time * spec.driftSpeed + spec.driftPhase) * 1.15;
      const swayZ = reduced ? 0 : Math.cos(time * spec.driftSpeed * 0.7 + spec.driftPhase) * 0.75;
      dummy.position.set(
        spec.baseX + spec.dirX * openness * spec.spread + swayX,
        spec.baseY + openness * 2.4,
        spec.baseZ + spec.dirZ * openness * spec.spread + swayZ,
      );
      dummy.rotation.set(0, spec.yaw, 0);
      dummy.scale.set(
        spec.scaleX * sizeFactor,
        spec.scaleY * (0.72 + 0.28 * cover),
        spec.scaleZ * sizeFactor,
      );
      dummy.updateMatrix();
      instance.setMatrixAt(i, dummy.matrix);
    }
    instance.instanceMatrix.needsUpdate = true;
  };

  useLayoutEffect(() => {
    updateClouds(drift.current, cloudCover);
  }, [cloudCover, reduced]);

  useFrame((_, delta) => {
    if (!active || reduced || !mesh.current) return;
    drift.current += Math.min(Math.max(delta, 0), 0.05);
    updateClouds(drift.current, coverRef.current);
  });

  return (
    <instancedMesh
      ref={mesh}
      name="weather-clouds"
      args={[CLOUD_CLUSTER_GEOMETRY, undefined, CLOUD_SPECS.length]}
      frustumCulled={false}
      renderOrder={-2}
      raycast={noopRaycast}
    >
      <meshBasicMaterial
        color={tint}
        vertexColors
        transparent
        opacity={opacity}
        depthWrite={false}
        fog={false}
      />
    </instancedMesh>
  );
});

const RainStreaks = memo(function RainStreaks({
  rainIntensity,
  light,
  reduced,
  active,
}: {
  rainIntensity: number;
  light: IslandLight;
  reduced: boolean;
  active: boolean;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const heights = useMemo(() => {
    const array = new Float32Array(RAIN_SPECS.length);
    for (let i = 0; i < RAIN_SPECS.length; i++) array[i] = RAIN_SPECS[i]!.initialY;
    return array;
  }, []);
  const intensityRef = useRef(rainIntensity);
  intensityRef.current = rainIntensity;

  const tint = useMemo(() => {
    const color = new THREE.Color('#dcebfb')
      .lerp(new THREE.Color('#c7cee2'), light.dusk)
      .lerp(new THREE.Color('#9db9df'), light.night);
    return `#${color.getHexString()}`;
  }, [light.dusk, light.night]);

  const opacity = THREE.MathUtils.clamp(0.14 + rainIntensity * 0.48, 0, 0.62);

  const writeInstances = (intensity: number) => {
    const instance = mesh.current;
    if (!instance) return;
    const widthScale = 0.85 + intensity * 0.35;
    const heightScale = 0.65 + intensity * 0.55;
    for (let i = 0; i < RAIN_SPECS.length; i++) {
      const spec = RAIN_SPECS[i]!;
      const y = heights[i]!;
      const fallOffset = RAIN_MAX_Y - y;
      dummy.position.set(spec.x - fallOffset * 0.14, y, spec.z + fallOffset * 0.05);
      dummy.rotation.set(RAIN_TILT_X, 0, RAIN_TILT_Z);
      dummy.scale.set(widthScale, spec.lengthScale * heightScale, widthScale);
      dummy.updateMatrix();
      instance.setMatrixAt(i, dummy.matrix);
    }
    instance.instanceMatrix.needsUpdate = true;
  };

  useLayoutEffect(() => {
    if (reduced) {
      for (let i = 0; i < RAIN_SPECS.length; i++) heights[i] = RAIN_SPECS[i]!.initialY;
    }
    writeInstances(rainIntensity);
  }, [rainIntensity, reduced, heights]);

  useFrame((_, delta) => {
    if (!active || reduced || !mesh.current) return;
    const dt = Math.min(Math.max(delta, 0), 0.05);
    const speedFactor = 0.72 + intensityRef.current * 0.42;
    for (let i = 0; i < RAIN_SPECS.length; i++) {
      let y = heights[i]! - RAIN_SPECS[i]!.speed * speedFactor * dt;
      if (y < RAIN_MIN_Y) y += RAIN_SPAN_Y;
      heights[i] = y;
    }
    writeInstances(intensityRef.current);
  });

  return (
    <instancedMesh
      ref={mesh}
      name="weather-rain"
      args={[RAINDROP_GEOMETRY, undefined, RAIN_SPECS.length]}
      frustumCulled={false}
      renderOrder={3}
      raycast={noopRaycast}
    >
      <meshBasicMaterial
        color={tint}
        transparent
        opacity={opacity}
        depthWrite={false}
        fog={false}
      />
    </instancedMesh>
  );
});

export const IslandWeatherVisuals = memo(function IslandWeatherVisuals({
  weather,
  light,
  reduced,
  active,
}: {
  weather: IslandWeather;
  light: IslandLight;
  reduced: boolean;
  active: boolean;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const userData = useMemo(
    () => ({
      phase: weather.phase,
      cloudCover: weather.cloudCover,
      rainIntensity: weather.rainIntensity,
      starVisibility: weather.starVisibility,
      seaRoughness: weather.seaRoughness,
      shelterNeeded: weather.shelterNeeded,
    }),
    [
      weather.phase,
      weather.cloudCover,
      weather.rainIntensity,
      weather.starVisibility,
      weather.seaRoughness,
      weather.shelterNeeded,
    ],
  );
  useLayoutEffect(() => {
    invalidate();
  }, [invalidate, userData, light.dusk, light.night, reduced]);
  return (
    <group name="island-weather" userData={userData}>
      {weather.cloudCover > 0.02 && (
        <CloudDeck
          cloudCover={weather.cloudCover}
          light={light}
          reduced={reduced}
          active={active}
        />
      )}
      {weather.rainIntensity > 0.02 && (
        <RainStreaks
          rainIntensity={weather.rainIntensity}
          light={light}
          reduced={reduced}
          active={active}
        />
      )}
    </group>
  );
});
