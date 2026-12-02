"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  Usb,
  AlertCircle,
  Flashlight,
  FlashlightOff,
} from "lucide-react";

/** Plays a short, crisp POS scan beep using Web Audio API */
export function playScanBeep(success = true) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = success ? "sine" : "sawtooth";
    osc.frequency.setValueAtTime(success ? 1050 : 280, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
  } catch {
    // Audio context blocked or unsupported
  }
}

/**
 * Listens for USB / Bluetooth barcode scanners (they type characters rapidly
 * and press Enter). Ignores typing inside form inputs/textareas.
 */
export function useUsbBarcodeScanner(
  onScan: (code: string) => void,
  enabled = true
) {
  const bufferRef = useRef("");
  const lastKeyTimeRef = useRef(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") {
        return;
      }

      const now = Date.now();
      if (now - lastKeyTimeRef.current > 120) {
        bufferRef.current = "";
      }
      lastKeyTimeRef.current = now;

      if (e.key === "Enter") {
        const scanned = bufferRef.current.trim();
        bufferRef.current = "";
        if (scanned.length >= 3) {
          e.preventDefault();
          onScanRef.current(scanned);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        bufferRef.current += e.key;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled]);
}

interface BarcodeScannerProps {
  onScan: (code: string) => void;
}

interface ScannerHandle {
  stop: () => Promise<void>;
  clear: () => void;
  getRunningTrackCameraCapabilities?: () => {
    torchFeature?: () => {
      isSupported: () => boolean;
      apply: (value: boolean) => Promise<void>;
    };
  };
  applyVideoConstraints?: (constraints: MediaTrackConstraints) => Promise<void>;
}

export function BarcodeScanner({ onScan }: BarcodeScannerProps) {
  const [cameraActive, setCameraActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const scannerRef = useRef<ScannerHandle | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const stopCamera = async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch {
        // Ignore stop errors if already stopped
      }
      scannerRef.current = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  };

  const toggleTorch = async () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    const next = !torchOn;
    try {
      const torchFeature = scanner
        .getRunningTrackCameraCapabilities?.()
        ?.torchFeature?.();
      if (torchFeature && torchFeature.isSupported()) {
        await torchFeature.apply(next);
        setTorchOn(next);
        return;
      }
      if (scanner.applyVideoConstraints) {
        await scanner.applyVideoConstraints({
          advanced: [{ torch: next } as MediaTrackConstraintSet],
        });
        setTorchOn(next);
      }
    } catch {
      setTorchSupported(false);
    }
  };

  const startCamera = async () => {
    setCameraError(null);
    setCameraActive(true);
    setTorchOn(false);
    try {
      const { Html5Qrcode } = await import("html5-qrcode");
      const html5QrCode = new Html5Qrcode("marcelinos-qr-reader");
      scannerRef.current = html5QrCode as unknown as ScannerHandle;

      await html5QrCode.start(
        { facingMode: "environment" },
        {
          fps: 10,
          qrbox: { width: 250, height: 110 },
          aspectRatio: 1.6,
        },
        (decodedText) => {
          onScanRef.current(decodedText.trim());
        },
        () => {
          // Per-frame no-match callback (intentionally silent)
        }
      );

      // Detect torch / flashlight capability on rear mobile camera
      try {
        const caps = (
          html5QrCode as unknown as ScannerHandle
        ).getRunningTrackCameraCapabilities?.();
        const supported = Boolean(caps?.torchFeature?.()?.isSupported?.());
        setTorchSupported(supported);
      } catch {
        setTorchSupported(false);
      }
    } catch (err) {
      setCameraActive(false);
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}. Use manual search or a USB/Bluetooth scanner below.`
          : "Camera permission denied. Use manual search or a USB/Bluetooth scanner."
      );
    }
  };

  useEffect(() => {
    return () => {
      if (scannerRef.current) {
        scannerRef.current.stop().catch(() => {});
      }
    };
  }, []);

  return (
    <div className="bg-white rounded-2xl border border-border-warm p-3.5 sm:p-4 space-y-3 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1.5 rounded-full bg-pine/12 text-pine">
          <Usb className="w-3.5 h-3.5" />
          USB / BT Scanner Ready
        </span>

        <div className="flex items-center gap-2">
          {cameraActive && torchSupported && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl font-bold text-sm border cursor-pointer transition-colors ${
                torchOn
                  ? "bg-gold text-espresso border-gold shadow-xs"
                  : "bg-parchment text-mahogany border-border-warm hover:bg-parchment-deep"
              }`}
              aria-label={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
            >
              {torchOn ? (
                <>
                  <FlashlightOff className="w-4 h-4" />
                  <span>Flash Off</span>
                </>
              ) : (
                <>
                  <Flashlight className="w-4 h-4" />
                  <span>Flash</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={cameraActive ? stopCamera : startCamera}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm shadow-xs cursor-pointer transition-colors ${
              cameraActive
                ? "bg-mahogany text-parchment hover:bg-mahogany-dark"
                : "bg-cranberry text-white hover:bg-cranberry-hover"
            }`}
          >
            {cameraActive ? (
              <>
                <CameraOff className="w-4 h-4" />
                <span>Stop Camera</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>Scan with Camera</span>
              </>
            )}
          </button>
        </div>
      </div>

      {cameraError && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <span>{cameraError}</span>
        </div>
      )}

      <div
        id="marcelinos-qr-reader"
        className={`w-full overflow-hidden rounded-xl bg-espresso/5 ${
          cameraActive ? "min-h-[210px] border border-border-warm" : "hidden"
        }`}
      />
    </div>
  );
}
