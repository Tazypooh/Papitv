import { useCallback, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { mediaItemToId } from "@/backend/metadata/tmdb";
import { loadRandomTitle } from "@/backend/recommendation/browse";
import { MediaItem } from "@/utils/mediaTypes";

// Pip cell indexes (row-major 3x3) for each die face.
const PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

const FACE_SIZE = 22;
const HALF = FACE_SIZE / 2;

// A real cube: opposite faces add up to seven.
const FACES: Array<{ value: number; transform: string }> = [
  { value: 1, transform: `rotateY(0deg) translateZ(${HALF}px)` },
  { value: 6, transform: `rotateY(180deg) translateZ(${HALF}px)` },
  { value: 3, transform: `rotateY(90deg) translateZ(${HALF}px)` },
  { value: 4, transform: `rotateY(-90deg) translateZ(${HALF}px)` },
  { value: 2, transform: `rotateX(90deg) translateZ(${HALF}px)` },
  { value: 5, transform: `rotateX(-90deg) translateZ(${HALF}px)` },
];

// Cube rotation that turns each face toward the viewer.
const FACE_ROTATION: Record<number, { x: number; y: number }> = {
  1: { x: 0, y: 0 },
  2: { x: -90, y: 0 },
  3: { x: 0, y: -90 },
  4: { x: 0, y: 90 },
  5: { x: 90, y: 0 },
  6: { x: 0, y: 180 },
};

const IDLE_TRANSITION = "transform 300ms cubic-bezier(0.2, 0.7, 0.3, 1)";
const ROLL_FLICKER_MS = 95;
const ROLL_MIN_MS = 700;
const ROLL_LAND_MS = 380;
const ROLL_SETTLE_MS = 240;

function DieFace(props: { value: number; transform: string }) {
  const pips = PIPS[props.value] ?? [];
  return (
    <span
      className="absolute inset-0 grid grid-cols-3 grid-rows-3 place-items-center rounded-[5px] bg-white p-[3px] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)]"
      style={{ transform: props.transform, backfaceVisibility: "hidden" }}>
      {Array.from({ length: 9 }, (_, index) => (
        <span key={index} className="flex h-full w-full items-center justify-center">
          {pips.includes(index) ? <span className="h-[4px] w-[4px] rounded-full bg-[#ec4899]" /> : null}
        </span>
      ))}
    </span>
  );
}

/**
 * Random pick button: a real 3D die that rolls across the button through
 * different faces, lands on a random number and opens a random title.
 */
export function RandomDiceButton() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [rolling, setRolling] = useState(false);
  const [rotation, setRotation] = useState({ x: FACE_ROTATION[5].x, y: FACE_ROTATION[5].y });
  const [transition, setTransition] = useState(IDLE_TRANSITION);
  const rotationRef = useRef(rotation);
  const rollTimer = useRef<number | undefined>(undefined);
  const aliveRef = useRef(true);

  useEffect(() => {
    return () => {
      aliveRef.current = false;
      if (rollTimer.current !== undefined) window.clearInterval(rollTimer.current);
    };
  }, []);

  const spinTo = useCallback((x: number, y: number, transitionCss: string) => {
    rotationRef.current = { x, y };
    setTransition(transitionCss);
    setRotation({ x, y });
  }, []);

  const pickRandom = useCallback(async () => {
    if (rolling) return;
    setRolling(true);
    const flicker = () => {
      const current = rotationRef.current;
      spinTo(
        current.x + 90 + Math.random() * 90,
        current.y + 90 + Math.random() * 90,
        "transform 140ms linear",
      );
    };
    flicker();
    rollTimer.current = window.setInterval(flicker, ROLL_FLICKER_MS);
    const startedAt = Date.now();

    let media: MediaItem | null = null;
    try {
      media = await loadRandomTitle();
    } catch {
      media = null;
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed < ROLL_MIN_MS) {
      await new Promise((resolve) => setTimeout(resolve, ROLL_MIN_MS - elapsed));
    }
    if (!aliveRef.current) return;
    if (rollTimer.current !== undefined) {
      window.clearInterval(rollTimer.current);
      rollTimer.current = undefined;
    }
    setRolling(false);

    // Come to rest squarely on a random face.
    const face = 1 + Math.floor(Math.random() * 6);
    const base = FACE_ROTATION[face];
    const current = rotationRef.current;
    const landX = current.x + 720 + ((((base.x - current.x) % 360) + 360) % 360);
    const landY = current.y + 720 + ((((base.y - current.y) % 360) + 360) % 360);
    spinTo(landX, landY, `transform ${ROLL_LAND_MS}ms cubic-bezier(0.2, 0.75, 0.3, 1)`);
    await new Promise((resolve) => setTimeout(resolve, ROLL_LAND_MS + ROLL_SETTLE_MS));
    if (!aliveRef.current || !media) return;
    navigate(`/title/${encodeURIComponent(mediaItemToId(media))}`);
  }, [navigate, rolling, spinTo]);

  return (
    <button
      type="button"
      onClick={() => void pickRandom()}
      disabled={rolling}
      title={t("navigation.menu.random")}
      aria-label={t("navigation.menu.random")}
      className="group tabbable relative flex h-9 w-9 items-center justify-center rounded-full bg-buttons-purple text-white shadow-[0_4px_14px_rgba(236,72,153,0.35)] ring-1 ring-white/20 transition-transform duration-150 hover:scale-110 active:scale-95 disabled:opacity-70">
      <span
        aria-hidden="true"
        className={classNames(
          "pointer-events-none absolute bottom-[5px] left-1/2 h-[3px] w-[18px] -translate-x-1/2 rounded-full bg-black/45 blur-[1.5px]",
          rolling ? "dice-shadow-rolling" : "opacity-40",
        )}
      />
      <span
        aria-hidden="true"
        className={classNames(
          "relative flex h-[22px] w-[22px] items-center justify-center transition-transform duration-300 group-hover:-rotate-12",
          rolling ? "dice-rolling" : "",
        )}
        style={{ perspective: "160px" }}>
        <span
          className="relative block h-full w-full"
          style={{
            transformStyle: "preserve-3d",
            transform: `rotateZ(-8deg) rotateX(${rotation.x}deg) rotateY(${rotation.y}deg)`,
            transition,
          }}>
          {FACES.map((face) => (
            <DieFace key={face.value} value={face.value} transform={face.transform} />
          ))}
        </span>
      </span>
    </button>
  );
}
