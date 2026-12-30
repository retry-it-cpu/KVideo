'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { VideoEnhanceMode } from '@/lib/store/settings-store';
import {
  WebGLVideoEnhancer,
  computeEnhancerCanvasSize,
} from '@/lib/player/webgl-enhancer';

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

interface VideoEnhancerCanvasProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  mode: VideoEnhanceMode;
  onActiveChange?: (active: boolean) => void;
  onOutputSizeChange?: (size: { width: number; height: number } | null) => void;
}

export function VideoEnhancerCanvas({
  videoRef,
  mode,
  onActiveChange,
  onOutputSizeChange,
}: VideoEnhancerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef<VideoEnhanceMode>(mode);
  const redrawRef = useRef<(() => void) | null>(null);
  const [failed, setFailed] = useState(false);

  modeRef.current = mode;
  const isEnabled = mode !== 'off' && !failed;

  // Reset failure state if mode is turned off and back on
  useEffect(() => {
    if (mode === 'off') {
      setFailed(false);
      onActiveChange?.(false);
      onOutputSizeChange?.(null);
    } else {
      // Instant redraw when switching between active modes (no WebGL context rebuild)
      redrawRef.current?.();
    }
  }, [mode, onActiveChange, onOutputSizeChange]);

  useEffect(() => {
    if (!isEnabled) {
      onActiveChange?.(false);
      onOutputSizeChange?.(null);
      return;
    }

    const video = videoRef.current as VideoWithFrameCallback | null;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    let enhancer: WebGLVideoEnhancer | null = null;
    let disposed = false;
    let isActive = false;
    let isInPiP = false;
    let rafHandle: number | null = null;
    let vfcHandle: number | null = null;

    const setActive = (next: boolean) => {
      if (isActive !== next) {
        isActive = next;
        onActiveChange?.(next);
      }
    };

    try {
      enhancer = new WebGLVideoEnhancer(canvas);
    } catch (err) {
      console.warn('[VideoEnhancer] WebGL initialization failed, falling back to native video:', err);
      setFailed(true);
      setActive(false);
      return;
    }

    const syncCanvasSize = () => {
      if (!video || !canvas || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      const rect = canvas.getBoundingClientRect();
      const target = computeEnhancerCanvasSize(
        video.videoWidth,
        video.videoHeight,
        rect.width,
        rect.height,
        window.devicePixelRatio || 1
      );
      if (target.width > 0 && target.height > 0) {
        if (canvas.width !== target.width || canvas.height !== target.height) {
          canvas.width = target.width;
          canvas.height = target.height;
          onOutputSizeChange?.({ width: target.width, height: target.height });
        }
      }
    };

    const drawFrame = () => {
      if (disposed || !enhancer || isInPiP || document.hidden) return;
      if (modeRef.current === 'off') {
        setActive(false);
        return;
      }
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }

      syncCanvasSize();
      try {
        const rendered = enhancer.render(video, modeRef.current);
        if (rendered) {
          setActive(true);
        }
      } catch (err) {
        // Likely CORS tainted video on a non-HLS direct stream: fall back gracefully
        console.warn('[VideoEnhancer] Frame upload failed, falling back to native video:', err);
        setFailed(true);
        setActive(false);
      }
    };

    const cancelScheduled = () => {
      if (vfcHandle !== null && video.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(vfcHandle);
        } catch {
          // Ignore cancellation errors
        }
        vfcHandle = null;
      }
      if (rafHandle !== null) {
        window.cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
    };

    const scheduleNext = () => {
      if (disposed || isInPiP || document.hidden || video.paused || video.ended) {
        return;
      }

      if (typeof video.requestVideoFrameCallback === 'function') {
        vfcHandle = video.requestVideoFrameCallback(() => {
          vfcHandle = null;
          drawFrame();
          scheduleNext();
        });
      } else {
        rafHandle = window.requestAnimationFrame(() => {
          rafHandle = null;
          drawFrame();
          scheduleNext();
        });
      }
    };

    const handleRedraw = () => {
      drawFrame();
      cancelScheduled();
      scheduleNext();
    };
    redrawRef.current = handleRedraw;

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      cancelScheduled();
      setActive(false);
    };

    const handleEnterPiP = () => {
      isInPiP = true;
      cancelScheduled();
      setActive(false);
    };

    const handleLeavePiP = () => {
      isInPiP = false;
      handleRedraw();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelScheduled();
      } else {
        handleRedraw();
      }
    };

    video.addEventListener('play', handleRedraw);
    video.addEventListener('playing', handleRedraw);
    video.addEventListener('seeked', drawFrame);
    video.addEventListener('loadeddata', handleRedraw);
    video.addEventListener('resize', drawFrame);
    video.addEventListener('pause', drawFrame);
    video.addEventListener('enterpictureinpicture', handleEnterPiP);
    video.addEventListener('leavepictureinpicture', handleLeavePiP);
    canvas.addEventListener('webglcontextlost', handleContextLost);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', drawFrame);

    // Draw initial frame immediately (works even if video is currently paused)
    handleRedraw();

    return () => {
      disposed = true;
      cancelScheduled();
      video.removeEventListener('play', handleRedraw);
      video.removeEventListener('playing', handleRedraw);
      video.removeEventListener('seeked', drawFrame);
      video.removeEventListener('loadeddata', handleRedraw);
      video.removeEventListener('resize', drawFrame);
      video.removeEventListener('pause', drawFrame);
      video.removeEventListener('enterpictureinpicture', handleEnterPiP);
      video.removeEventListener('leavepictureinpicture', handleLeavePiP);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', drawFrame);
      enhancer?.destroy();
      redrawRef.current = null;
      setActive(false);
      onOutputSizeChange?.(null);
    };
  }, [videoRef, isEnabled, onActiveChange, onOutputSizeChange]);

  if (mode === 'off' || failed) {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 w-full h-full object-contain pointer-events-none"
    />
  );
}
