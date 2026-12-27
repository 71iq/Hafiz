import { useEffect, useLayoutEffect, useRef } from "react";
import type { ImageAsset, Rive } from "@rive-app/react-webgl2";
import type { ZaytRigProps } from "./rig-types";

export default function ZaytRig(props: ZaytRigProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const { scene, playing } = props;
  const position = useRef({ token: "", ms: 0 });
  const syncPlaybackRef = useRef<((shouldPlay: boolean) => void) | null>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let active = true;
    let player: Rive | undefined;
    let painted = false;
    let ended = false;
    let timer = 0;
    let frame = 0;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;opacity:0";
    parent.appendChild(canvas);
    const decoding: Promise<void>[] = [];
    const resize = () => {
      const box = parent.getBoundingClientRect();
      const width = Math.round(box.width * devicePixelRatio),
        height = Math.round(box.height * devicePixelRatio);
      if (canvas.width !== width || canvas.height !== height) {
        if (player) player.resizeDrawingSurfaceToCanvas();
        else {
          canvas.width = width;
          canvas.height = height;
        }
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    const error = () => {
      if (active) latest.current.onError();
    };
    canvas.addEventListener("webglcontextlost", error);
    const initialOffset = position.current.token === scene.token ? position.current.ms : 0;
    let currentMs = initialOffset;
    let start: number | undefined;
    const stopTimer = () => {
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
    };
    const tick = () => {
      timer = 0;
      if (!active || !player || !painted || ended) return;
      // Do not keep a 12-60Hz timer running while paused, offscreen, or backgrounded.
      if (!latest.current.playing) {
        start = undefined;
        return;
      }
      const now = performance.now();
      start ??= now - currentMs;
      const ms = Math.min(scene.duration, Math.max(0, now - start));
      currentMs = ms;
      player.scrub(scene.timeline, ms / 1000);
      player.stopRendering();
      position.current = { token: scene.token, ms };
      if (ms === scene.duration) {
        if (!scene.idle) {
          ended = true;
          latest.current.onEnd(scene.token);
          return;
        }
        currentMs = 0;
        start = now + 2200;
        timer = window.setTimeout(tick, 2200);
        return;
      }
      timer = window.setTimeout(tick, 1000 / scene.fps);
    };
    syncPlaybackRef.current = (shouldPlay: boolean) => {
      if (!active || !player || !painted || ended) return;
      if (!shouldPlay) {
        stopTimer();
        start = undefined;
      } else if (!timer) {
        tick();
      }
    };
    import("./rive-web-assets")
      .then(async (riveAssets) => {
        const buffer = await riveAssets.loadZaytBytes(scene.source);
        if (!active) return;
        const { Alignment, decodeImage, Fit, Layout, Rive: RiveCtor } = riveAssets;
        const layout = new Layout({ fit: Fit.Contain, alignment: Alignment.Center });
        player = new RiveCtor({
          canvas,
          buffer,
          layout,
          animations: scene.timeline,
          autoplay: false,
          autoBind: !!scene.tint,
          useOffscreenRenderer: true,
          enableRiveAssetCDN: false,
          shouldDisableRiveListeners: true,
          assetLoader: (asset, bytes) => {
            if (!asset.isImage) return false;
            decoding.push(
              decodeImage(bytes).then((image) => {
                try {
                  if (active) (asset as ImageAsset).setRenderImage(image);
                } finally {
                  image.unref();
                }
              }),
            );
            return true;
          },
          onLoadError: error,
          onLoad: () => {
            if (!active || !player) return;
            const glint = player.viewModelInstance?.color("color");
            if (glint) glint.value = scene.tint >>> 0;
            // WebGL can report load before an embedded texture is on the canvas. Scrub
            // the held first frame until the compositor has actual foreground pixels.
            const probe = document.createElement("canvas");
            probe.width = probe.height = 8;
            const deadline = performance.now() + 5000;
            const ctx = probe.getContext("2d", { willReadFrequently: true });
            const firstFrame = () => {
              if (!active || !player) return;
              if (!ctx || performance.now() > deadline) {
                error();
                return;
              }
              player.stopRendering();
              player.scrub(scene.timeline, initialOffset / 1000);
              player.drawFrame();
              ctx.clearRect(0, 0, 8, 8);
              ctx.drawImage(canvas, 0, 0, 8, 8);
              if (!ctx.getImageData(0, 0, 8, 8).data.some((v, i) => i % 4 === 3 && v > 0)) {
                frame = requestAnimationFrame(firstFrame);
                return;
              }
              painted = true;
              canvas.style.opacity = "1";
              parent.replaceChildren(canvas);
              latest.current.onPaint(scene.token);
              if (latest.current.playing) tick();
            };
            Promise.all(decoding)
              .then(() => {
                if (active) frame = requestAnimationFrame(firstFrame);
              })
              .catch(error);
          },
        });
      })
      .catch(error);
    return () => {
      active = false;
      syncPlaybackRef.current = null;
      stopTimer();
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", error);
      // A clip change keeps the host but releases its WebGL textures. Hold just the
      // painted pixels until firstFrame replaces them, including during a slow fetch.
      if (painted && parent.isConnected && canvas.parentNode === parent && canvas.width && canvas.height) {
        const still = document.createElement("canvas");
        still.width = canvas.width;
        still.height = canvas.height;
        still.style.cssText = canvas.style.cssText;
        still.getContext("2d")?.drawImage(canvas, 0, 0);
        canvas.replaceWith(still);
      }
      player?.cleanup();
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    };
  }, [scene]);
  useEffect(() => {
    syncPlaybackRef.current?.(playing);
  }, [playing]);
  return <div ref={host} aria-hidden style={{ position: "relative", width: "100%", height: "100%" }} />;
}
