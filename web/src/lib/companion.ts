import {
  appearances,
  companionBodies,
  companionColors as colors,
  companionPalette as companionColors,
  type Appearance,
  type CompanionColor,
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

export const companionArt: Record<Appearance, { label: string; src: string; face: FacePlacement; flat?: boolean }> =
  {
    seed: {
      label: "Seed", src: `/assets/${companionBodies.seed}`, flat: true,
      face: { x: 52, eye: 53, mouth: 64, gap: 18, w: 4.5, h: 7.5, mouthW: 9 },
    },
    cushion: {
      label: "Cushion", src: `/assets/${companionBodies.cushion}`, flat: true,
      face: { x: 48, eye: 49, mouth: 61, gap: 18, w: 4.5, h: 7.5, mouthW: 9 },
    },
    sprout: {
      label: "Sprout", src: `/assets/${companionBodies.sprout}`, flat: true,
      face: { x: 50, eye: 58, mouth: 68, gap: 18, w: 4.5, h: 7.5, mouthW: 9 },
    },
    comet: {
      label: "Comet", src: `/assets/${companionBodies.comet}`, flat: true,
      face: { x: 54, eye: 53, mouth: 64, gap: 18, w: 4.5, h: 7.5, mouthW: 9 },
    },
    fold: {
      label: "Fold", src: `/assets/${companionBodies.fold}`, flat: true,
      face: { x: 48, eye: 57, mouth: 67, gap: 17, w: 4.5, h: 7.5, mouthW: 9 },
    },
    bean: {
      label: "Bean", src: `/assets/${companionBodies.bean}`, flat: true,
      face: { x: 50, eye: 51, mouth: 61, gap: 18, w: 4.5, h: 7.5, mouthW: 9 },
    },
    pebble: {
      label: "Pebble",
      src: `/assets/${companionBodies.pebble}`,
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
      src: `/assets/${companionBodies.bloom}`,
      face: { x: 51, eye: 67.5, mouth: 76.5, gap: 17, w: 4.4, h: 7.4, mouthW: 7 },
    },
    drop: {
      label: "Drop",
      src: `/assets/${companionBodies.drop}`,
      face: {
        x: 50.2,
        eye: 60,
        mouth: 68.5,
        gap: 15.5,
        w: 4.2,
        h: 7.6,
        mouthW: 7,
      },
    },
  };

type FaceTone = { eye: string; glow: string; mouth: string };

/**
 * The navy face disappears on dark or neutral bodies, so those colours draw their own. Graphite gets
 * a light face; silver gets a near-black one for more contrast than navy against grey.
 */
export const companionFaces: Partial<Record<CompanionColor, FaceTone>> = {
  graphite: {
    eye: "radial-gradient(ellipse 80% 60% at 50% 28%, #ffffff 0%, #eef1f7 52%, #c9cfdb 100%)",
    glow: "inset 0 -0.5px 1px rgb(15 18 26 / 0.3), 0 0.5px 0 rgb(0 0 0 / 0.3)",
    mouth: "#eef1f7",
  },
  silver: {
    eye: "radial-gradient(ellipse 80% 60% at 50% 28%, #3b404b 0%, #15171d 48%, #040507 100%)",
    glow: "inset 0 -0.5px 1px rgb(255 255 255 / 0.22), 0 0.5px 0 rgb(255 255 255 / 0.22)",
    mouth: "#08090d",
  },
};

/**
 * Development builds always show a yellow "Dev Tot" so they are never mistaken for the installed
 * app. Display only: saved preferences and the host's identity keep the user's own choices.
 */
export const devLook = import.meta.env.DEV
  ? {
      nickname: "Dev Tot",
      filter: "sepia(1) saturate(3.2) hue-rotate(10deg) brightness(1.8)",
      accent: "amber" as CompanionColor,
    }
  : null;
