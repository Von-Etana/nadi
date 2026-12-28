import { useEffect, useRef, useState } from 'react';
import { Camera, ImageUp, QrCode, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface CryptoQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (rawValue: string) => void;
}

type BarcodeDetectorLike = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

type WindowWithBarcodeDetector = Window & {
  BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
};

export const CryptoQrScannerModal = ({
  open,
  onClose,
  onDetected
}: CryptoQrScannerModalProps) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [statusMessage, setStatusMessage] = useState<string>('Starting camera...');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);

  const stopMediaStreams = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopMediaStreams();
      return;
    }

    let cancelled = false;
    const BarcodeDetectorCtor = (window as WindowWithBarcodeDetector).BarcodeDetector;

    const startCamera = async () => {
      setCameraActive(false);
      setCameraError(null);
      if (!BarcodeDetectorCtor) {
        setCameraError(
          'Live QR scanning is not supported in this browser. Please upload a QR image below or paste the wallet address directly.'
        );
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera access is unavailable on this device. You can upload a QR screenshot below instead.'
        );
        return;
      }

      try {
        setStatusMessage('Requesting camera permission...');
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        setStatusMessage('Point your camera at a wallet QR code');

        const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });

        const scanFrame = async () => {
          if (cancelled || !videoRef.current) return;
          try {
            if (videoRef.current.readyState >= 2) {
              const codes = await detector.detect(videoRef.current);
              const first = codes.find((c) => c.rawValue && c.rawValue.trim().length > 0);
              if (first?.rawValue) {
                stopMediaStreams();
                setCameraActive(false);
                onDetected(first.rawValue.trim());
                onClose();
                return;
              }
            }
          } catch {
            // Keep scanning on transient frame errors
          }
          rafRef.current = requestAnimationFrame(() => {
            void scanFrame();
          });
        };

        rafRef.current = requestAnimationFrame(() => {
          void scanFrame();
        });
      } catch (err: any) {
        if (!cancelled) {
          setCameraError(
            err?.name === 'NotAllowedError'
              ? 'Camera permission was denied. Allow camera access or upload a QR image below.'
              : 'Could not start camera. You can upload a QR screenshot below instead.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopMediaStreams();
    };
  }, [open, onClose, onDetected]);

  const handleUploadQrImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const BarcodeDetectorCtor = (window as WindowWithBarcodeDetector).BarcodeDetector;
    if (!BarcodeDetectorCtor) {
      setCameraError('QR image decoding is not supported in this browser. Please paste the address manually.');
      return;
    }

    try {
      const bitmap = await createImageBitmap(file);
      const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
      const codes = await detector.detect(bitmap);
      bitmap.close();
      const first = codes.find((c) => c.rawValue && c.rawValue.trim().length > 0);
      if (first?.rawValue) {
        stopMediaStreams();
        setCameraActive(false);
        onDetected(first.rawValue.trim());
        onClose();
      } else {
        setCameraError('No QR code was detected in that image. Try a clearer screenshot.');
      }
    } catch {
      setCameraError('Could not read QR code from that image. Please try another image or paste manually.');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="sm:max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <QrCode className="w-5 h-5 text-[#ea580c]" />
            Scan Recipient Wallet QR
          </DialogTitle>
          <DialogDescription className="text-xs">
            Scan a crypto wallet QR code to auto-fill the address and prevent copy-paste mistakes.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {!cameraError ? (
            <div className="relative rounded-2xl overflow-hidden bg-black aspect-square max-h-72 w-full flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              {cameraActive && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-48 h-48 rounded-2xl border-2 border-[#ea580c] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
                </div>
              )}
              <div className="absolute bottom-2 inset-x-3 text-center">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/70 text-white text-[11px] font-medium">
                  <Camera className="w-3.5 h-3.5 text-[#ea580c]" />
                  {statusMessage}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900">
              {cameraError}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => void handleUploadQrImage(e)}
              className="hidden"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 rounded-xl text-xs font-semibold gap-1.5"
            >
              <ImageUp className="w-4 h-4" />
              Upload QR Image
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              className="rounded-xl text-xs gap-1"
            >
              <X className="w-4 h-4" />
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
