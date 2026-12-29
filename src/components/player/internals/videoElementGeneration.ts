import { useSyncExternalStore } from "react";

let generation = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getGeneration() {
  return generation;
}

/**
 * Asks the player to mount a fresh <video> element. Web Audio reroutes an
 * element's audio for good once it is wired to a MediaElementAudioSourceNode,
 * so a new element is the only way to get direct sound back.
 */
export function replaceVideoElement() {
  generation += 1;
  listeners.forEach((listener) => listener());
}

export function useVideoElementGeneration() {
  return useSyncExternalStore(subscribe, getGeneration, getGeneration);
}
