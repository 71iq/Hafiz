import { useEffect, useLayoutEffect, useRef } from "react";
import { Alignment, decodeImage, Fit, Layout, Rive, type ImageAsset } from "@rive-app/react-webgl2";
import { loadZaytBytes } from "./rive-web-assets";
import type { ZaytRigProps } from "./rig-types";

const layout = new Layout({ fit: Fit.Contain, alignment: Alignment.Center });
export default function ZaytRig(props: ZaytRigProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const { scene } = props;
  const position = useRef({ token: "", ms: 0 });
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let active = true;
    let player: Rive | undefined;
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
    const offset = position.current.token === scene.token ? position.current.ms : 0;
    let start: number | undefined;
    const tick = () => {
      if (!active || !player) return;
      if (latest.current.playing) {
        const now = performance.now();
        start ??= now - offset;
        const ms = Math.min(scene.duration, Math.max(0, now - start));
        player.scrub(scene.timeline, ms / 1000);
        player.stopRendering();
        position.current = { token: scene.token, ms };
        if (ms === scene.duration) {
          if (!scene.idle) {
            latest.current.onEnd(scene.token);
            return;
          }
          start = now + 2200;
          timer = window.setTimeout(tick, 2200);
          return;
        }
      }
      timer = window.setTimeout(tick, 1000 / scene.fps);
    };
    loadZaytBytes(scene.source)
      .then((buffer) => {
        if (!active) return;
        player = new Rive({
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
              player.scrub(scene.timeline, offset / 1000);
              player.drawFrame();
              ctx.clearRect(0, 0, 8, 8);
              ctx.drawImage(canvas, 0, 0, 8, 8);
              if (!ctx.getImageData(0, 0, 8, 8).data.some((v, i) => i % 4 === 3 && v > 0)) {
                frame = requestAnimationFrame(firstFrame);
                return;
              }
              canvas.style.opacity = "1";
              parent.replaceChildren(canvas);
              latest.current.onPaint(scene.token);
              tick();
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
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", error);
      player?.cleanup();
    };
  }, [scene]);
  return <div ref={host} aria-hidden style={{ position: "relative", width: "100%", height: "100%" }} />;
}
