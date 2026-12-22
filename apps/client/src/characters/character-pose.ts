import type { LeisureActivity } from '../island-facilities';
import type { BlueWhaleGirl } from './blue-whale-girl';
import { MathUtils } from 'three';
import type { TeaAction } from '../island-activities';

export interface LeisurePose {
  activity: LeisureActivity;
  blend: number;
  time: number;
  seatHeight: number;
  teaAction?: TeaAction;
  gaze?: number;
}
export interface CharacterMotion {
  walking: boolean;
  working: boolean;
  carrying: boolean;
  time: number;
  phase?: number;
  strength?: number;
  leisure?: LeisurePose;
  leisureCapable?: boolean;
}
export const teaSip = (time: number) => Math.max(0, Math.sin(time * 0.8)) ** 2;

export function poseDefaultCharacter(
  model: BlueWhaleGirl,
  state: CharacterMotion,
  reduced: boolean,
) {
  const { walking, working, carrying, time: t, phase = t * 7, strength = walking ? 1 : 0 } = state;
  const movement = reduced ? 0 : 1;
  const joints = model.joints;
  const leisure = state.leisure;
  const weight = leisure?.blend ?? 0;
  model.root.position.y =
    (Math.sin(t * 1.7) * 0.007 + Math.abs(Math.sin(phase)) * 0.014 * strength) *
    movement *
    (1 - weight);
  joints.head.rotation.set(0, 0, Math.sin(t * 0.7) * 0.035 * movement);
  joints.hair.rotation.z = Math.sin(t * 0.9 + 0.8) * 0.018 * movement;
  const stride = Math.sin(phase) * 0.3 * strength * movement;
  joints.leftLeg.rotation.x = stride;
  joints.rightLeg.rotation.x = -stride;
  joints.leftLeg.position.z = joints.rightLeg.position.z = 0;
  joints.leftArm.rotation.z = joints.rightArm.rotation.z = 0;
  joints.leftArm.rotation.x = walking
    ? -stride
    : working
      ? -0.65 + Math.sin(t * 5) * 0.07 * movement
      : carrying
        ? -0.65
        : Math.sin(t * 0.9) * 0.05 * movement;
  joints.rightArm.rotation.x = walking
    ? stride
    : working
      ? -0.65 + Math.cos(t * 5) * 0.07 * movement
      : carrying
        ? -0.6
        : Math.sin(t * 0.9 + 1) * 0.05 * movement;
  if (leisure?.teaAction === 'pull-chair') {
    joints.leftArm.rotation.x = -0.45;
    joints.rightArm.rotation.x = -0.85;
    joints.head.rotation.x = 0.12;
  }
  if (!leisure || weight <= 0) return;
  if (leisure.activity === 'tend') {
    joints.head.rotation.x = 0.21 * weight;
    joints.rightArm.rotation.x = (-0.85 + 0.16 * movement * Math.sin(leisure.time * 1.4)) * weight;
    joints.leftArm.rotation.x = -0.32 * weight;
    return;
  }
  // This chibi's knees are hidden by its short skirt: the stocking pivots hang from the seat.
  model.root.position.y += (leisure.seatHeight - 0.21) * weight;
  const kick = leisure.activity === 'swing' ? movement * Math.sin(leisure.time * 1.65) * 0.15 : 0;
  joints.leftLeg.rotation.x = MathUtils.lerp(joints.leftLeg.rotation.x, -0.32 + kick, weight);
  joints.rightLeg.rotation.x = MathUtils.lerp(joints.rightLeg.rotation.x, -0.27 + kick, weight);
  joints.leftLeg.position.z = joints.rightLeg.position.z = 0.08 * weight;
  const sip =
    leisure.activity === 'tea' && !reduced && (!leisure.teaAction || leisure.teaAction === 'sip')
      ? teaSip(leisure.time)
      : 0;
  const gripWeight = leisure.activity === 'tea' ? teaGrip(leisure) : 0;
  const grip = leisure.activity === 'swing';
  joints.leftArm.rotation.x = MathUtils.lerp(
    joints.leftArm.rotation.x,
    grip ? -0.95 : -0.45,
    weight,
  );
  joints.rightArm.rotation.x = MathUtils.lerp(
    joints.rightArm.rotation.x,
    grip ? -0.95 : MathUtils.lerp(-0.45, -1.1 - sip * 0.85, gripWeight),
    weight,
  );
  joints.leftArm.rotation.z = grip ? 0.45 * weight : 0;
  joints.rightArm.rotation.z = grip
    ? -0.45 * weight
    : leisure.activity === 'tea'
      ? -0.12 * weight * gripWeight
      : 0;
  joints.head.rotation.x = sip * 0.06 * weight;
  if (leisure.activity === 'tea')
    joints.head.rotation.y = MathUtils.clamp(leisure.gaze ?? 0, -0.65, 0.65) * weight;
}

/** A hand reaches first, rests on the cup during the sip, then lowers it. */
export function teaGrip(pose: LeisurePose) {
  switch (pose.teaAction) {
    case 'reach':
      return MathUtils.smoothstep(pose.time, 0, 0.9);
    case 'sip':
    case 'look':
      return 1;
    case 'place-cup':
      return 1 - MathUtils.smoothstep(pose.time, 11.5, 12.5);
    case 'rest':
    case 'none':
    case 'stand':
    case 'pull-chair':
    case 'seat':
      return 0;
    default:
      return 1;
  }
}

export function teaHeld(pose?: LeisurePose) {
  return Boolean(pose?.activity === 'tea' && pose.blend > 0.95 && teaGrip(pose) > 0.5);
}
