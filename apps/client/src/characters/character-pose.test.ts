import { expect, it } from 'vitest';
import * as THREE from 'three';
import { createBlueWhaleGirl } from './blue-whale-girl';
import { poseDefaultCharacter, teaHeld, type CharacterMotion } from './character-pose';

const idle: CharacterMotion = { walking: false, working: false, carrying: false, time: 0 };
it('seats the default character above the cushion and raises its tea hand, then restores its rest pose', () => {
  const model = createBlueWhaleGirl();
  const hand = model.joints.rightArm.getObjectByName('Right_hand')!;
  const before = hand.getWorldPosition(new THREE.Vector3());
  poseDefaultCharacter(
    model,
    { ...idle, leisure: { activity: 'tea', blend: 1, time: 2, seatHeight: 0.55 } },
    false,
  );
  const tea = hand.getWorldPosition(new THREE.Vector3());
  expect(tea.y - before.y).toBeGreaterThan(0.3);
  expect(tea.z - before.z).toBeGreaterThan(0.15);
  expect(model.root.position.y).toBeGreaterThan(0.25);
  poseDefaultCharacter(model, idle, false);
  expect(model.root.position.y).toBe(0);
  expect(model.joints.rightArm.rotation.z).toBe(0);
  expect(model.joints.leftLeg.position.z).toBe(0);
  expect(hand.getWorldPosition(new THREE.Vector3()).distanceTo(before)).toBeLessThan(0.02);
  model.dispose();
});

it('keeps the swing grip still with reduced motion and releases both arms for work', () => {
  const model = createBlueWhaleGirl();
  poseDefaultCharacter(
    model,
    { ...idle, leisure: { activity: 'swing', blend: 1, time: 3, seatHeight: 0.55 } },
    false,
  );
  expect(model.joints.leftArm.rotation.x).toBeLessThan(-0.5);
  expect(model.joints.rightArm.rotation.x).toBeLessThan(-0.5);
  poseDefaultCharacter(model, { ...idle, working: true }, true);
  expect(model.joints.leftArm.rotation.z).toBe(0);
  expect(model.joints.rightArm.rotation.z).toBe(0);
  expect(model.root.position.y).toBe(0);
  model.dispose();
});

it('rests the cup during the wait, raises it for the active tea, and keeps the seated pose still in reduced motion', () => {
  const model = createBlueWhaleGirl();
  const pose = {
    activity: 'tea',
    blend: 1,
    time: 2,
    seatHeight: 0.55,
    teaAction: 'rest',
    gaze: 0.6,
  } as const;
  poseDefaultCharacter(model, { ...idle, leisure: pose }, true);
  expect(model.root.position.y).toBeGreaterThan(0.25);
  expect(teaHeld(pose)).toBe(false);
  const arm = model.joints.rightArm.rotation.x;
  poseDefaultCharacter(model, { ...idle, leisure: { ...pose, teaAction: 'sip' } }, false);
  expect(model.joints.rightArm.rotation.x).toBeLessThan(arm);
  expect(model.joints.head.rotation.y).toBeCloseTo(0.6);
  expect(teaHeld({ ...pose, teaAction: 'sip' })).toBe(true);
  expect(teaHeld({ ...pose, teaAction: 'place-cup', time: 12.4 })).toBe(false);
  model.dispose();
});
