import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui';
import { isComicUpc, normalizeScan, withAddon } from './upc';

// Minimal typing for the Barcode Detection API (Chrome/Android, Safari 17+ behind support).
interface DetectedBarcode {
  rawValue: string;
  format: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource | ImageBitmap): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorCtor {
  new (opts: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}
const WANTED = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];

async function nativeDetector(): Promise<BarcodeDetectorLike | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const supported = await Ctor.getSupportedFormats();
    const formats = WANTED.filter((f) => supported.includes(f));
    return formats.length ? new Ctor({ formats }) : null;
  } catch {
    return null;
  }
}

async function zxingReader() {
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType, ResultMetadataType }] = await Promise.all([
    import('@zxing/browser'),
    import('@zxing/library'),
  ]);
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
  /** The decoded code, with a comic's 5-digit add-on appended when ZXing read it too. */
  const codeOf = (res: import('@zxing/library').Result) =>
    withAddon(normalizeScan(res.getText(), BarcodeFormat[res.getBarcodeFormat()]), res.getResultMetadata()?.get(ResultMetadataType.UPC_EAN_EXTENSION));
  return { reader, codeOf };
}

/**
 * The native BarcodeDetector reads the main UPC but never the small add-on beside it.
 * For a comic, ZXing gets a few tries at the same image to pick up the add-on.
 */
async function addonFromImage(code: string, frames: () => CanvasImageSource | null, tries: number, gapMs: number): Promise<string> {
  if (!isComicUpc(code)) return code;
  try {
    const { reader, codeOf } = await zxingReader();
    const canvas = document.createElement('canvas');
    for (let i = 0; i < tries; i++) {
      const src = frames();
      if (!src) break;
      const w = (src as HTMLVideoElement).videoWidth || (src as ImageBitmap).width;
      const h = (src as HTMLVideoElement).videoHeight || (src as ImageBitmap).height;
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d')!.drawImage(src, 0, 0, w, h);
      try {
        const full = codeOf(reader.decodeFromCanvas(canvas));
        if (full.length === 17 && full.startsWith(code.slice(-12))) return full;
      } catch {
        /* no barcode in this frame */
      }
      if (i < tries - 1) await new Promise((r) => setTimeout(r, gapMs));
    }
  } catch {
    /* ZXing failed to load: keep the plain UPC */
  }
  return code;
}

/** Decodes a barcode from a still photo (works without HTTPS, unlike live camera access). */
export async function decodeImageFile(file: File): Promise<string | null> {
  const native = await nativeDetector();
  if (native) {
    try {
      const bmp = await createImageBitmap(file);
      const found = await native.detect(bmp);
      if (found[0]) return addonFromImage(normalizeScan(found[0].rawValue, found[0].format), () => bmp, 1, 0);
    } catch {
      /* fall through to ZXing */
    }
  }
  const { reader, codeOf } = await zxingReader();
  const url = URL.createObjectURL(file);
  try {
    return codeOf(await reader.decodeFromImageUrl(url));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type CameraState = { kind: 'starting' } | { kind: 'running'; torch: boolean } | { kind: 'unavailable'; reason: string };

/**
 * Live camera barcode scanner. Calls onDetected once per detection; the parent
 * unmounts or pauses it while the result is shown.
 */
/**
 * Opens the back camera. Some phones (Firefox on Android, phones with several back
 * lenses) refuse the first choice with "Starting videoinput failed" (NotReadableError)
 * even when nothing else has the camera, so this falls back to plainer settings and then
 * to each camera in turn. Permission and no-camera errors are thrown straight away.
 */
async function openCamera(): Promise<MediaStream> {
  const attempts: MediaTrackConstraints[] = [
    { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    { facingMode: { ideal: 'environment' } },
    {},
  ];
  let lastError: unknown;
  const tryOpen = async (video: MediaTrackConstraints | true) => {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (err) {
      const name = (err as Error).name;
      if (name === 'NotAllowedError' || name === 'SecurityError') throw err;
      lastError = err;
      // Give the browser a moment to release a camera it failed to start.
      await new Promise((r) => setTimeout(r, 300));
      return null;
    }
  };
  for (const video of attempts) {
    const stream = await tryOpen(Object.keys(video).length ? video : true);
    if (stream) return stream;
  }
  // Each camera by id, back cameras first.
  const devices = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput' && d.deviceId);
  devices.sort((a, b) => Number(/back|rear|environment/i.test(b.label)) - Number(/back|rear|environment/i.test(a.label)));
  for (const d of devices) {
    const stream = await tryOpen({ deviceId: { exact: d.deviceId } });
    if (stream) return stream;
  }
  throw lastError;
}

export function Scanner({ onDetected }: { onDetected: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<CameraState>({ kind: 'starting' });
  const [torchOn, setTorchOn] = useState(false);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const cb = useRef(onDetected);
  cb.current = onDetected;

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let stopLoop: (() => void) | null = null;

    // An 8-digit EAN is rare on retail media, and a partly seen UPC or ISBN can decode as one
    // by accident. It is only accepted after three reads in a row agree; any other read resets it.
    let short = { code: '', reads: 0 };
    const found = (code: string) => {
      if (stopped || code.length < 8) return;
      if (code.length === 8) {
        short = short.code === code ? { code, reads: short.reads + 1 } : { code, reads: 1 };
        if (short.reads < 3) return;
      }
      stopped = true;
      navigator.vibrate?.(60);
      cb.current(code);
    };

    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState({
          kind: 'unavailable',
          reason: 'Live camera scanning needs HTTPS (or localhost). Choose a photo or type the barcode instead.',
        });
        return;
      }
      try {
        stream = await openCamera();
      } catch (err) {
        const name = (err as Error).name;
        const reason =
          name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'No camera found on this device. Choose a photo of the barcode or type the number below. On a phone, open this page there to scan live.'
            : name === 'NotAllowedError'
              ? 'Camera access was blocked. Allow the camera for this site in the browser settings, or choose a photo or type the number below.'
              : `Camera not available: ${(err as Error).message}. Close other apps or tabs using the camera and reload, or choose a photo or type the number below.`;
        setState({ kind: 'unavailable', reason });
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play().catch(() => {});
      const track = stream.getVideoTracks()[0] ?? null;
      trackRef.current = track;
      const caps = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
      setState({ kind: 'running', torch: !!caps.torch });

      const native = await nativeDetector();
      if (native) {
        let busy = false;
        const timer = window.setInterval(async () => {
          if (busy || stopped || video.readyState < 2) return;
          busy = true;
          try {
            const codes = await native.detect(video);
            if (codes[0]) {
              const code = normalizeScan(codes[0].rawValue, codes[0].format);
              // Up to ~1.5 s of extra frames to catch a comic's add-on.
              found(await addonFromImage(code, () => (stopped ? null : video), 10, 150));
              return;
            }
          } catch {
            /* transient decode errors */
          } finally {
            busy = false;
          }
        }, 150);
        stopLoop = () => window.clearInterval(timer);
      } else {
        const { reader, codeOf } = await zxingReader();
        if (stopped) return;
        // A comic read without its add-on waits up to ~1.5 s for a frame that has it.
        let plainComic: { code: string; at: number } | null = null;
        const controls = await reader.decodeFromVideoElement(video, (result) => {
          if (!result) {
            if (plainComic && Date.now() - plainComic.at > 1500) found(plainComic.code);
            return;
          }
          const code = codeOf(result);
          if (!isComicUpc(code)) return found(code);
          plainComic ??= { code, at: Date.now() };
          if (Date.now() - plainComic.at > 1500) found(code);
        });
        stopLoop = () => controls.stop();
      }
    })();

    return () => {
      stopped = true;
      stopLoop?.();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function toggleTorch() {
    const track = trackRef.current;
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch {
      /* ignore */
    }
  }

  if (state.kind === 'unavailable') {
    return <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-6 text-sm text-neutral-300">{state.reason}</div>;
  }

  return (
    <div className="relative overflow-hidden rounded-xl bg-black">
      <video ref={videoRef} className="aspect-[4/3] w-full object-cover" muted playsInline />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-1/3 w-4/5 rounded-lg border-2 border-accent/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
      </div>
      {state.kind === 'starting' && <div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-300">Starting camera…</div>}
      {state.kind === 'running' && state.torch && (
        <Button className="absolute right-3 bottom-3" onClick={toggleTorch} aria-pressed={torchOn}>
          {torchOn ? 'Light off' : 'Light'}
        </Button>
      )}
    </div>
  );
}
