import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useFrame, useThree, type ThreeElements } from '@react-three/fiber';
import * as THREE from 'three';
import { OrbitControls as ThreeOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

type OrbitEvent<T extends 'change' | 'start' | 'end'> = THREE.Event<T, ThreeOrbitControls>;

export type OrbitControlsProps = {
  makeDefault?: boolean;
  camera?: THREE.Camera;
  domElement?: HTMLElement;
  enabled?: boolean;
  enableDamping?: boolean;
  dampingFactor?: number;
  enablePan?: boolean;
  enableRotate?: boolean;
  enableZoom?: boolean;
  minDistance?: number;
  maxDistance?: number;
  minPolarAngle?: number;
  maxPolarAngle?: number;
  minAzimuthAngle?: number;
  maxAzimuthAngle?: number;
  rotateSpeed?: number;
  panSpeed?: number;
  zoomSpeed?: number;
  screenSpacePanning?: boolean;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  target?: THREE.Vector3 | [number, number, number];
  onChange?: (event: OrbitEvent<'change'>) => void;
  onStart?: (event: OrbitEvent<'start'>) => void;
  onEnd?: (event: OrbitEvent<'end'>) => void;
};

export const OrbitControls = forwardRef<ThreeOrbitControls, OrbitControlsProps>(
  function OrbitControls(
    {
      makeDefault,
      camera,
      domElement,
      enableDamping = true,
      onChange,
      onStart,
      onEnd,
      ...restProps
    },
    ref,
  ) {
    const invalidate = useThree((state) => state.invalidate);
    const defaultCamera = useThree((state) => state.camera);
    const gl = useThree((state) => state.gl);
    const events = useThree((state) => state.events);
    const set = useThree((state) => state.set);
    const get = useThree((state) => state.get);

    const explCamera = camera || defaultCamera;
    const explDomElement =
      domElement || (events.connected as HTMLElement | undefined) || gl.domElement;
    const controls = useMemo(() => {
      const instance = new ThreeOrbitControls(explCamera);
      // Avoid 1-ULP floating-point drift from Three.js calling target.clampLength(0, Infinity)
      // on every update() even when no target-radius clamping is configured.
      const clampLength = instance.target.clampLength.bind(instance.target);
      instance.target.clampLength = (min: number, max: number) =>
        min === 0 && max === Infinity ? instance.target : clampLength(min, max);
      return instance;
    }, [explCamera]);

    const callbacksRef = useRef({ onChange, onStart, onEnd });
    callbacksRef.current = { onChange, onStart, onEnd };

    useFrame(() => {
      if (controls.enabled) controls.update();
    }, -1);

    useEffect(() => {
      controls.connect(explDomElement);
      return () => {
        controls.dispose();
      };
    }, [controls, explDomElement]);

    useEffect(() => {
      const handleChange = (event: OrbitEvent<'change'>) => {
        invalidate();
        callbacksRef.current.onChange?.(event);
      };
      const handleStart = (event: OrbitEvent<'start'>) => {
        callbacksRef.current.onStart?.(event);
      };
      const handleEnd = (event: OrbitEvent<'end'>) => {
        callbacksRef.current.onEnd?.(event);
      };
      controls.addEventListener('change', handleChange);
      controls.addEventListener('start', handleStart);
      controls.addEventListener('end', handleEnd);
      return () => {
        controls.removeEventListener('change', handleChange);
        controls.removeEventListener('start', handleStart);
        controls.removeEventListener('end', handleEnd);
      };
    }, [controls, invalidate]);

    useEffect(() => {
      if (!makeDefault) return;
      const previous = get().controls;
      set({ controls: controls as unknown as THREE.EventDispatcher });
      return () => {
        set({ controls: previous });
      };
    }, [makeDefault, controls, get, set]);

    return (
      <primitive
        ref={ref}
        object={controls}
        dispose={null}
        enableDamping={enableDamping}
        {...restProps}
      />
    );
  },
);

export type RoundedBoxProps = Omit<ThreeElements['mesh'], 'args'> & {
  args?: [width?: number, height?: number, depth?: number];
  radius?: number;
  smoothness?: number;
};

export const RoundedBox = forwardRef<THREE.Mesh, RoundedBoxProps>(function RoundedBox(
  {
    args: [width = 1, height = 1, depth = 1] = [],
    radius = 0.05,
    smoothness = 4,
    children,
    ...rest
  },
  ref,
) {
  const geometry = useMemo(
    () => new RoundedBoxGeometry(width, height, depth, smoothness, radius),
    [width, height, depth, smoothness, radius],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh ref={ref} geometry={geometry} {...rest}>
      {children}
    </mesh>
  );
});

const projPos = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camDir = new THREE.Vector3();

function projectPosition(
  object: THREE.Object3D,
  camera: THREE.Camera,
  size: { width: number; height: number },
): [number, number] {
  projPos.setFromMatrixPosition(object.matrixWorld).project(camera);
  const widthHalf = size.width / 2;
  const heightHalf = size.height / 2;
  return [projPos.x * widthHalf + widthHalf, -(projPos.y * heightHalf) + heightHalf];
}

function isBehindCamera(object: THREE.Object3D, camera: THREE.Camera): boolean {
  projPos.setFromMatrixPosition(object.matrixWorld);
  camPos.setFromMatrixPosition(camera.matrixWorld);
  projPos.sub(camPos);
  camera.getWorldDirection(camDir);
  return projPos.angleTo(camDir) > Math.PI / 2;
}

function computeDistanceScale(object: THREE.Object3D, camera: THREE.Camera): number {
  if (camera instanceof THREE.OrthographicCamera) {
    return camera.zoom;
  }
  if (camera instanceof THREE.PerspectiveCamera) {
    projPos.setFromMatrixPosition(object.matrixWorld);
    camPos.setFromMatrixPosition(camera.matrixWorld);
    const vFov = (camera.fov * Math.PI) / 180;
    const dist = projPos.distanceTo(camPos);
    const scaleFov = 2 * Math.tan(vFov / 2) * dist;
    return scaleFov > 0 ? 1 / scaleFov : 1;
  }
  return 1;
}

function computeZIndex(
  object: THREE.Object3D,
  camera: THREE.Camera,
  zIndexRange: [number, number],
): number | undefined {
  if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
    projPos.setFromMatrixPosition(object.matrixWorld);
    camPos.setFromMatrixPosition(camera.matrixWorld);
    const dist = projPos.distanceTo(camPos);
    const a = (zIndexRange[1] - zIndexRange[0]) / (camera.far - camera.near);
    const b = zIndexRange[1] - a * camera.far;
    return Math.round(a * dist + b);
  }
  return undefined;
}

export type HtmlProps = Omit<ThreeElements['group'], 'ref'> & {
  children?: ReactNode;
  portal?: { readonly current: HTMLElement | null };
  center?: boolean;
  distanceFactor?: number;
  zIndexRange?: [number, number];
  eps?: number;
  style?: CSSProperties;
  className?: string;
  wrapperClass?: string;
  as?: keyof HTMLElementTagNameMap;
};

export const Html = forwardRef<HTMLDivElement, HtmlProps>(function Html(
  {
    children,
    portal,
    center,
    distanceFactor,
    zIndexRange = [16777271, 0],
    eps = 0.001,
    style,
    className,
    wrapperClass,
    as = 'div',
    ...groupProps
  },
  ref,
) {
  const { gl, camera, scene, size, events } = useThree();
  const [el] = useState(() => document.createElement(as));
  const rootRef = useRef<Root | null>(null);
  const groupRef = useRef<THREE.Group>(null);
  const oldPosition = useRef<[number, number]>([Number.NaN, Number.NaN]);
  const oldZoom = useRef(Number.NaN);
  const oldScale = useRef(Number.NaN);
  const visibleRef = useRef<boolean | null>(null);

  const target =
    portal?.current || (events.connected as HTMLElement | undefined) || gl.domElement.parentElement;

  const syncPosition = (force: boolean) => {
    const object = groupRef.current;
    if (!object) return;
    camera.updateMatrixWorld();
    object.updateWorldMatrix(true, false);
    const [x, y] = projectPosition(object, camera, size);
    const scale =
      distanceFactor === undefined ? 1 : computeDistanceScale(object, camera) * distanceFactor;
    if (
      !force &&
      Math.abs(oldZoom.current - camera.zoom) <= eps &&
      Math.abs(oldScale.current - scale) <= eps &&
      Math.abs(oldPosition.current[0] - x) <= eps &&
      Math.abs(oldPosition.current[1] - y) <= eps
    ) {
      return;
    }
    const nextVisible = !isBehindCamera(object, camera);
    if (force || visibleRef.current !== nextVisible) {
      el.style.display = nextVisible ? 'block' : 'none';
      visibleRef.current = nextVisible;
    }
    const zIndex = computeZIndex(object, camera, zIndexRange);
    if (zIndex !== undefined) el.style.zIndex = `${zIndex}`;
    el.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale})`;
    oldPosition.current[0] = x;
    oldPosition.current[1] = y;
    oldZoom.current = camera.zoom;
    oldScale.current = scale;
  };

  useLayoutEffect(() => {
    if (!groupRef.current || !target) return;
    const currentRoot = createRoot(el);
    rootRef.current = currentRoot;
    scene.updateMatrixWorld();
    el.style.cssText = 'position:absolute;top:0;left:0;transform-origin:0 0;';
    if (wrapperClass) el.className = wrapperClass;
    syncPosition(true);
    target.appendChild(el);
    return () => {
      if (el.parentNode) el.parentNode.removeChild(el);
      rootRef.current = null;
      currentRoot.unmount();
    };
  }, [target, el]);

  useLayoutEffect(() => {
    if (wrapperClass !== undefined) el.className = wrapperClass;
  }, [el, wrapperClass]);

  const innerStyle = useMemo<CSSProperties>(
    () => ({
      position: 'absolute',
      transform: center ? 'translate3d(-50%,-50%,0)' : 'none',
      ...style,
    }),
    [center, style],
  );

  useLayoutEffect(() => {
    rootRef.current?.render(
      <div ref={ref} style={innerStyle} className={className}>
        {children}
      </div>,
    );
    if (rootRef.current) {
      scene.updateMatrixWorld();
      syncPosition(false);
    }
  });

  useFrame(() => {
    syncPosition(false);
  });

  return <group ref={groupRef} {...groupProps} />;
});
