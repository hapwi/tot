import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { QrCodeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

type Detect = (video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | null>;

type NativeBarcodeDetector = {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
};
type NativeBarcodeDetectorClass = {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
};

/** The platform detector where it reads QR codes; otherwise jsQR, loaded only when scanning starts. */
async function qrDetector(): Promise<Detect> {
  const Native = (globalThis as { BarcodeDetector?: NativeBarcodeDetectorClass }).BarcodeDetector;
  const formats: string[] = Native ? await Native.getSupportedFormats().catch(() => []) : [];
  if (Native && formats.includes("qr_code")) {
    const detector = new Native({ formats: ["qr_code"] });
    return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import("jsqr");
  return async (video, canvas) => {
    // Downscaling keeps each frame cheap; a pairing code fills much of the view when held up.
    const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (!width || !height) return null;
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(video, 0, 0, width, height);
    const frame = context.getImageData(0, 0, width, height);
    return jsQR(frame.data, width, height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

function cameraProblem(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera access is blocked. Allow it for Tot in your browser or system settings, or paste the link instead.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No camera was found on this device. Paste the link instead.";
  if (name === "NotReadableError")
    return "The camera is in use by another app. Close it and try again, or paste the link instead.";
  return "The camera could not start. Paste the link instead.";
}

/**
 * Opens the camera and reports the first QR code that `accept` takes. A code it rejects shows its
 * message and scanning continues, so a wrong code never closes the scanner. The camera stops as
 * soon as the dialog closes.
 */
export function QrScanButton({
  accept,
  disabled,
  label = "Scan QR code",
  title = "Scan a QR code",
  description = "Point the camera at the code.",
}: {
  /** Returns an error message for a code it cannot use, or nothing once the code is taken. */
  accept: (value: string) => string | void;
  disabled?: boolean;
  label?: string;
  title?: string;
  description?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <QrCodeIcon data-icon="inline-start" />
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {open && (
            <Scanner
              onValue={(value) => {
                const problem = accept(value);
                if (!problem) setOpen(false);
                return problem;
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Scanner({ onValue }: { onValue: (value: string) => string | void }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handler = useRef(onValue);
  useLayoutEffect(() => {
    handler.current = onValue;
  }, [onValue]);
  const [state, setState] = useState<"starting" | "scanning" | "failed">("starting");
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRejected = "";
    async function start() {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState("failed");
        setMessage(
          "This page cannot use the camera. Open Tot over HTTPS or in the Tot app, or paste the link instead.",
        );
        return;
      }
      try {
        // The decoder loads while the camera starts; neither depends on the other.
        // The stream is kept as soon as it opens, so cleanup stops it even if the decoder fails.
        const stopStream = () => {
          stream?.getTracks().forEach((track) => track.stop());
          stream = null;
        };
        const [detect] = await Promise.all([
          qrDetector(),
          navigator.mediaDevices
            .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
            .then((media) => {
              // Cleanup already ran, so nothing else will stop this stream.
              if (stopped) media.getTracks().forEach((track) => track.stop());
              else stream = media;
            }),
        ]);
        if (stopped || !video.current) {
          stopStream();
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        if (stopped) return;
        setState("scanning");
        const tick = async () => {
          if (stopped || !video.current || !canvas.current) return;
          const value = await detect(video.current, canvas.current).catch(() => null);
          if (stopped) return;
          if (value && value !== lastRejected) {
            const problem = handler.current(value);
            if (!problem) return;
            lastRejected = value;
            setMessage(problem);
          }
          timer = setTimeout(() => void tick(), 150);
        };
        void tick();
      } catch (error) {
        if (stopped) return;
        setState("failed");
        setMessage(cameraProblem(error));
      }
    }
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
    };
  }, []);
  return (
    <div className="flex flex-col gap-3">
      <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-black">
        <video
          ref={video}
          muted
          playsInline
          aria-label="Camera preview"
          className="size-full object-cover"
        />
        {state === "scanning" && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-[18%] rounded-2xl border-2 border-white/85 shadow-[0_0_0_100vmax_rgb(0_0_0/0.35)]"
          />
        )}
        {state === "starting" && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/80">
            <Spinner />
            Starting camera…
          </div>
        )}
        <canvas ref={canvas} hidden />
      </div>
      {message && (
        <p
          role={state === "failed" ? "alert" : "status"}
          className={
            state === "failed" ? "text-sm text-destructive" : "text-sm text-muted-foreground"
          }
        >
          {message}
        </p>
      )}
    </div>
  );
}
