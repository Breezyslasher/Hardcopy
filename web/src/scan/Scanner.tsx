import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui';
import { normalizeScan } from './upc';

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
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
    import('@zxing/browser'),
    import('@zxing/library'),
  ]);
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  return { reader: new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 }), BarcodeFormat };
}

/** Decodes a barcode from a still photo (works without HTTPS, unlike live camera access). */
export async function decodeImageFile(file: File): Promise<string | null> {
  const native = await nativeDetector();
  if (native) {
    try {
      const bmp = await createImageBitmap(file);
      const found = await native.detect(bmp);
      if (found[0]) return normalizeScan(found[0].rawValue, found[0].format);
    } catch {
      /* fall through to ZXing */
    }
  }
  const { reader, BarcodeFormat } = await zxingReader();
  const url = URL.createObjectURL(file);
  try {
    const res = await reader.decodeFromImageUrl(url);
    return normalizeScan(res.getText(), BarcodeFormat[res.getBarcodeFormat()]);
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

    const found = (code: string) => {
      if (stopped || code.length < 8) return;
      stopped = true;
      navigator.vibrate?.(60);
      cb.current(code);
    };

    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState({
          kind: 'unavailable',
          reason: 'Live camera scanning needs HTTPS (or localhost). Use “Take photo” or type the barcode instead.',
        });
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
      } catch (err) {
        setState({ kind: 'unavailable', reason: `Camera not available: ${(err as Error).message}` });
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
            if (codes[0]) found(normalizeScan(codes[0].rawValue, codes[0].format));
          } catch {
            /* transient decode errors */
          } finally {
            busy = false;
          }
        }, 150);
        stopLoop = () => window.clearInterval(timer);
      } else {
        const { reader, BarcodeFormat } = await zxingReader();
        if (stopped) return;
        const controls = await reader.decodeFromVideoElement(video, (result) => {
          if (result) found(normalizeScan(result.getText(), BarcodeFormat[result.getBarcodeFormat()]));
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
