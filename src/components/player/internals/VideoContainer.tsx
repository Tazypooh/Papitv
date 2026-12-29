import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { mediaItemTypeToMediaType } from "@/backend/metadata/tmdb";
import { makeVideoElementDisplayInterface } from "@/components/player/display/base";
import { convertSubtitlesToObjectUrl } from "@/components/player/utils/captions";
import { playerStatus } from "@/stores/player/slices/source";
import { usePlayerStore } from "@/stores/player/store";

import { useInitializeSource } from "../hooks/useInitializePlayer";
import { useVideoElementGeneration } from "./videoElementGeneration";

// initialize display interface
function useDisplayInterface() {
  const display = usePlayerStore((s) => s.display);
  const setDisplay = usePlayerStore((s) => s.setDisplay);

  const displayRef = useRef(display);
  useEffect(() => {
    displayRef.current = display;
  }, [display]);

  useEffect(() => {
    if (!displayRef.current) {
      const newDisplay = makeVideoElementDisplayInterface();
      const meta = usePlayerStore.getState().meta;
      if (meta) {
        newDisplay.setMeta({
          title: meta.title,
          type: mediaItemTypeToMediaType(meta.type),
          originalLanguage: meta.originalLanguage,
        });
      }
      displayRef.current = newDisplay;
      setDisplay(newDisplay);
    }
    return () => {
      if (displayRef.current) {
        displayRef.current = null;
        setDisplay(null);
      }
    };
  }, [setDisplay]);
}

export function useShouldShowVideoElement() {
  const status = usePlayerStore((s) => s.status);

  if (status !== playerStatus.PLAYING) return false;
  return true;
}

function useObjectUrl(cb: () => string | null, deps: any[]) {
  const lastObjectUrl = useRef<string | null>(null);
  const output = useMemo(() => {
    if (lastObjectUrl.current) URL.revokeObjectURL(lastObjectUrl.current);
    const data = cb();
    lastObjectUrl.current = data;
    return data;
    // deps are passed in, cb is known not to be changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    return () => {
      // this is intentionally done only in cleanup
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (lastObjectUrl.current) URL.revokeObjectURL(lastObjectUrl.current);
    };
  }, []);

  return output;
}

function VideoElement() {
  const videoEl = useRef<HTMLVideoElement>(null);
  const boxEl = useRef<HTMLDivElement>(null);
  const trackEl = useRef<HTMLTrackElement>(null);
  const display = usePlayerStore((s) => s.display);
  const srtData = usePlayerStore((s) => s.caption.selected?.srtData);
  const captionAsTrack = usePlayerStore((s) => s.caption.asTrack);
  const language = usePlayerStore((s) => s.caption.selected?.language);
  const trackObjectUrl = useObjectUrl(() => (srtData ? convertSubtitlesToObjectUrl(srtData) : null), [srtData]);
  const videoGeneration = useVideoElementGeneration();
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);

  // Size the video element to the exact letterboxed picture instead of leaving
  // it at the full container with object-fit: contain. On iOS WebKit could
  // briefly draw the native video layer at a different scale whenever captions
  // over it changed, which showed up as the picture zooming in and out.
  const updateVideoSize = useCallback(() => {
    const box = boxEl.current;
    const video = videoEl.current;
    if (!box || !video) return;
    const boxWidth = box.clientWidth;
    const boxHeight = box.clientHeight;
    const intrinsicWidth = video.videoWidth;
    const intrinsicHeight = video.videoHeight;
    if (!boxWidth || !boxHeight || !intrinsicWidth || !intrinsicHeight) {
      setVideoSize((current) => (current === null ? current : null));
      return;
    }
    const scale = Math.min(boxWidth / intrinsicWidth, boxHeight / intrinsicHeight);
    const width = Math.round(intrinsicWidth * scale * 100) / 100;
    const height = Math.round(intrinsicHeight * scale * 100) / 100;
    setVideoSize((current) =>
      current && Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
        ? current
        : { width, height },
    );
  }, []);

  useEffect(() => {
    const box = boxEl.current;
    const video = videoEl.current;
    updateVideoSize();
    if (!box || !video) return;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateVideoSize) : null;
    observer?.observe(box);
    window.addEventListener("resize", updateVideoSize);
    window.addEventListener("orientationchange", updateVideoSize);
    video.addEventListener("loadedmetadata", updateVideoSize);
    video.addEventListener("resize", updateVideoSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateVideoSize);
      window.removeEventListener("orientationchange", updateVideoSize);
      video.removeEventListener("loadedmetadata", updateVideoSize);
      video.removeEventListener("resize", updateVideoSize);
    };
  }, [updateVideoSize, videoGeneration]);

  // report video element to display interface
  useEffect(() => {
    if (display && videoEl.current) {
      display.processVideoElement(videoEl.current);
    }
  }, [display, videoEl, videoGeneration]);

  // select track as showing if it exists
  useEffect(() => {
    if (trackEl.current) {
      trackEl.current.track.mode = "showing";
    }
  }, [trackEl]);

  let subtitleTrack: ReactNode = null;
  if (captionAsTrack && trackObjectUrl && language)
    subtitleTrack = <track label="Papi TV" kind="subtitles" srcLang={language} src={trackObjectUrl} default />;

  return (
    <div
      ref={boxEl}
      className="absolute inset-0 flex items-center justify-center overflow-hidden bg-black"
      style={{
        isolation: "isolate",
        transform: "translateZ(0)",
        backfaceVisibility: "hidden",
        WebkitBackfaceVisibility: "hidden",
      }}>
      <video
        key={videoGeneration}
        className="block flex-none bg-black"
        style={{
          width: videoSize ? `${videoSize.width}px` : "100%",
          height: videoSize ? `${videoSize.height}px` : "100%",
          transform: "translateZ(0)",
          backfaceVisibility: "hidden",
          WebkitBackfaceVisibility: "hidden",
          // A tiny corner radius keeps Chromium-based browsers (including Edge
          // on Xbox) from moving the video between the zero-copy overlay plane
          // and normal compositing whenever a caption layer above it changes,
          // which is what made the picture zoom in and out with the subtitles.
          borderRadius: "1px",
        }}
        autoPlay
        playsInline
        ref={videoEl}>
        {subtitleTrack}
      </video>
    </div>
  );
}

export function VideoContainer() {
  const show = useShouldShowVideoElement();
  useDisplayInterface();
  useInitializeSource();

  if (!show) return null;
  return <VideoElement />;
}
