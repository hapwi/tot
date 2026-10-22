import {
  appearances,
  companionBodies,
  companionColors as colors,
  companionPalette as companionColors,
  type Appearance,
} from "../../../src/shared/companion.ts";

export { appearances, colors, companionColors };

/**
 * Where the code-drawn face sits on each face-free body, as percentages of the square artwork:
 * `x` is the face centre, `eye` and `mouth` are vertical centres, `gap` the eye spacing, and
 * `w`/`h` the eye size.
 */
type FacePlacement = {
  x: number;
  eye: number;
  mouth: number;
  gap: number;
  w: number;
  h: number;
  mouthW: number;
};

export const companionArt: Record<Appearance, { label: string; src: string; face: FacePlacement }> =
  {
    pebble: {
      label: "Pebble",
      src: `/assets/${companionBodies.pebble}.webp`,
      face: {
        x: 56.6,
        eye: 45.9,
        mouth: 55,
        gap: 19.5,
        w: 4.9,
        h: 8.8,
        mouthW: 8,
      },
    },
    bloom: {
      label: "Loop",
      src: `/assets/${companionBodies.bloom}.webp`,
      face: { x: 51, eye: 67.5, mouth: 76.5, gap: 17, w: 4.4, h: 7.4, mouthW: 7 },
    },
    drop: {
      label: "Drop",
      src: `/assets/${companionBodies.drop}.webp`,
      face: {
        x: 50.5,
        eye: 55.8,
        mouth: 64,
        gap: 18.5,
        w: 4.8,
        h: 8.4,
        mouthW: 8,
      },
    },
  };
