import { BoxGeometry, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** The static humanoid proportions exercised by procedural-gait.test.ts, packaged as a tiny GLB. */
export function makeSceneCharacter(): Buffer {
  const pieces = [
    new BoxGeometry(0.48, 0.55, 0.27).translate(0, 0.88, 0),
    new SphereGeometry(0.37, 12, 8).translate(0, 1.48, 0),
    ...[-1, 1].flatMap((side) => [
      new BoxGeometry(0.16, 0.53, 0.18).translate(side * 0.16, 0.31, 0),
      new BoxGeometry(0.18, 0.09, 0.28).translate(side * 0.16, 0.045, 0.05),
      new BoxGeometry(0.13, 0.38, 0.15).translate(side * 0.32, 0.83, 0),
    ]),
  ];
  const merged = mergeGeometries(pieces)!;
  const geometry = merged.toNonIndexed();
  geometry.computeBoundingBox();
  const positions = Buffer.from(new Float32Array(geometry.attributes.position.array).buffer);
  const normals = Buffer.from(new Float32Array(geometry.attributes.normal.array).buffer);
  const binary = Buffer.concat([positions, normals]);
  const count = geometry.attributes.position.count;
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
      buffers: [{ byteLength: binary.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.length },
        { buffer: 0, byteOffset: positions.length, byteLength: normals.length },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count,
          type: 'VEC3',
          min: geometry.boundingBox!.min.toArray(),
          max: geometry.boundingBox!.max.toArray(),
        },
        { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
      ],
    }),
  );
  pieces.forEach((piece) => piece.dispose());
  merged.dispose();
  geometry.dispose();
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const result = Buffer.alloc(12 + 8 + jsonLength + 8 + binary.length);
  result.writeUInt32LE(0x46546c67, 0);
  result.writeUInt32LE(2, 4);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(jsonLength, 12);
  result.writeUInt32LE(0x4e4f534a, 16);
  result.fill(0x20, 20, 20 + jsonLength);
  json.copy(result, 20);
  result.writeUInt32LE(binary.length, 20 + jsonLength);
  result.writeUInt32LE(0x004e4942, 24 + jsonLength);
  binary.copy(result, 28 + jsonLength);
  return result;
}
