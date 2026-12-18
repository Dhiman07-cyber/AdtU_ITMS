"use client";

import { Button } from '@/components/ui/button';
import { APP_NAME } from '@/config/runtime';
import { useAuth } from '@/contexts/auth-context';
import { auth } from '@/lib/firebase';
import { safeImageSrc } from '@/lib/security/url-sanitizer';
import { AnimatePresence,motion } from "motion/react";
import jsQR from 'jsqr';
import {
	AlertCircle,
	Bus,
	Camera,
	Check,
	CheckCircle,
	Copy,
	Layout,
	LayoutGrid,
	Loader2,
	RotateCcw,
	Scan,
	User,
	XCircle
} from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

// Verified student data interface
interface VerifiedStudentData {
  uid: string;
  fullName: string;
  enrollmentId?: string;
  phone?: string;
  phoneNumber?: string;
  mobileNumber?: string;
  profilePhotoUrl?: string;
  assignedBus?: string;
  busId?: string;
  assignedShift?: string;
  shift?: string;
  validUntil?: string;
  status?: string;
  department?: string;
  gender?: string;
  routeName?: string;
}


interface ScanResult {
  scanId: string;
  scanType: 'student';
  status: 'success' | 'invalid' | 'session_expired' | 'rate_limited';
  message: string;
  studentData: VerifiedStudentData | null;
  isAssigned: boolean;
  sessionActive: boolean;
  verifiedAt?: string;
  verifiedBy?: string;
}

export default function DriverScanPassPage() {
  const { userData, currentUser } = useAuth();
  const appName = APP_NAME;
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number | null>(null);
  const isScanningRef = useRef<boolean>(false);

  const [isScanning, setIsScanning] = useState(false);
  const [scannedStudents, setScannedStudents] = useState<ScanResult[]>([]);
  const [latestScanResult, setLatestScanResult] = useState<ScanResult | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const [copied, setCopied] = useState(false);
  const [isVertical, setIsVertical] = useState(false);
  const [scannerModalOpen, setScannerModalOpen] = useState(false);


  const lastBusIdRef = useRef<string | null>(null);

  // Sync bus ID to ref for stable access during frequent scans
  useEffect(() => {
    const busId = userData?.busId || userData?.busId ||
      (userData?.busIds && userData.busIds?.[0]);
    if (busId) {
      lastBusIdRef.current = busId as string;
    }
  }, [userData]);

  // Redirect if user is not a driver
  useEffect(() => {
    if (userData && userData.role !== 'driver') {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  // Stop scanning function with complete cleanup
  const stopScanning = () => {
    isScanningRef.current = false;

    // Use ref to ensure we have the latest stream even if state is stale in closure
    const stream = cameraStreamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      cameraStreamRef.current = null;
    }

    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      setCameraStream(null);
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }

    setIsScanning(false);
  };

  // Cleanup camera on unmount only
  useEffect(() => {
    return () => {
      const stream = cameraStreamRef.current;
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, []); // Empty dependency array - only runs on mount/unmount

  // Start camera scanning
  const startScanning = async () => {
    setError(null);
    setCameraError(null);
    setLatestScanResult(null);
    setIsScanning(true);
    isScanningRef.current = true;

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera not supported.');
      }

      // Request camera (prefer environment/back camera)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280, min: 640 },
          height: { ideal: 720, min: 480 }
        },
        audio: false
      }).catch(async (err) => {
        console.log('Environment camera failed, trying user camera...', err);
        return navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280, min: 640 },
            height: { ideal: 720, min: 480 },
          },
          audio: false
        });
      });

      if (!stream) throw new Error('Unable to access camera.');

      setCameraStream(stream);
      cameraStreamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        videoRef.current.playsInline = true;

        // Mirror ONLY if using front/user camera
        const videoTrack = stream.getVideoTracks()[0];
        const settings = videoTrack.getSettings();

        if (settings.facingMode === 'user') {
          videoRef.current.style.transform = 'scaleX(-1)';
        } else {
          videoRef.current.style.transform = 'scaleX(1)';
        }

        // Wait for video metadata to load
        await new Promise((resolve) => {
          if (videoRef.current) {
            videoRef.current.onloadedmetadata = () => {
              resolve(null);
            };
          }
        });

        // Play the video
        try {
          await videoRef.current.play();
        } catch (playError) {
          console.error('Error playing video:', playError);
        }

        requestAnimationFrame(scanQRCode);
      }
    } catch (err: any) {
      console.error('Camera error:', err);
      setCameraError(err.message || 'Failed to access camera');
      setIsScanning(false);
    }
  };

  // QR code scanning loop - throttled for performance
  const scanQRCode = async () => {
    if (!isScanningRef.current) return;

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      setTimeout(scanQRCode, 500);
      return;
    }

    if (!videoRef.current || !canvasRef.current) {
      // Throttle: wait 100ms before retrying
      setTimeout(scanQRCode, 100);
      return;
    }

    const video = videoRef.current;
    const canvas = canvasRef.current;
    const context = canvas.getContext('2d', { willReadFrequently: true });

    // Ensure video has valid dimensions and is ready
    if (!context || video.readyState !== video.HAVE_ENOUGH_DATA || video.videoWidth === 0 || video.videoHeight === 0) {
      setTimeout(scanQRCode, 100);
      return;
    }

    // 1. Try Native BarcodeDetector (Fastest) - preferred method
    if ('BarcodeDetector' in window) {
      try {
        // @ts-ignore
        const barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const barcodes = await barcodeDetector.detect(video);

        if (barcodes.length > 0) {
          handleScanSuccess(barcodes[0].rawValue);
          return;
        }
      } catch (e) {
        // Native failed, continue to fallback
      }
    }

    // 2. Fallback: Optimized jsQR with proper dimension handling
    const scanWidth = Math.min(480, video.videoWidth);
    const scanHeight = Math.floor(video.videoHeight * (scanWidth / video.videoWidth));

    // Validate dimensions
    if (scanWidth <= 0 || scanHeight <= 0 || !Number.isFinite(scanWidth) || !Number.isFinite(scanHeight)) {
      setTimeout(scanQRCode, 100);
      return;
    }

    // Only update canvas dimensions if changed
    if (canvas.width !== scanWidth || canvas.height !== scanHeight) {
      canvas.width = scanWidth;
      canvas.height = scanHeight;
    }

    context.drawImage(video, 0, 0, scanWidth, scanHeight);

    try {
      const imageData = context.getImageData(0, 0, scanWidth, scanHeight);
      const code = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'dontInvert' // Faster: only try non-inverted first
      });

      if (code && code.data) {
        handleScanSuccess(code.data);
        return;
      }
    } catch (err) {
      // Canvas error - skip this frame
    }

    // Continue scanning with throttled interval (10 FPS instead of 60 FPS)
    setTimeout(scanQRCode, 100);
  };

  // Handle successful QR code scan
  const handleScanSuccess = (data: string) => {
    // Haptic feedback on mobile
    if (navigator.vibrate) {
      navigator.vibrate([100, 50, 100]);
    }
    stopScanning();

    // Verify student identity
    verifyStudent(data);
  };


  // Verify student with the new API
  const verifyStudent = async (studentUid: string) => {
    setIsVerifying(true);
    setError(null);

    try {
      if (!currentUser?.uid) {
        throw new Error('Not authenticated');
      }

      // Get auth token for secure API call
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error('Unable to get authentication token');
      }

      // Use reactive userData with ref fallback to handle intermittent context updates
      const scannerBusId = userData?.busId ||
        (userData?.busIds && userData.busIds[0]) ||
        lastBusIdRef.current || 'driver_bus';

      // 1. Basic Client-side Validation
      const isEncryptedToken = studentUid.length > 60 && /^[A-Za-z0-9_-]+$/.test(studentUid);

      if (!isEncryptedToken && (studentUid.length < 5 || studentUid.length > 128 || studentUid.includes('http'))) {
        const errorMsg = studentUid.includes('http')
          ? 'This is a website link, not a student ID.'
          : 'Invalid QR code. Please scan a valid Student Bus Pass.';

        setLatestScanResult({
          scanId: crypto.randomUUID(),
          scanType: 'student',
          status: 'invalid',
          message: errorMsg,
          studentData: null,
          isAssigned: false,
          sessionActive: false
        });
        setError(errorMsg);
        toast.error(errorMsg);
        setIsVerifying(false);
        return;
      }

      let response;
      if (isEncryptedToken) {
        response = await fetch('/api/bus-pass/verify-secure-qr', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            secureToken: studentUid,
            scannerBusId
          }),
        });
      } else {
        response = await fetch('/api/bus-pass/verify-student', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            studentUid,
            scannerBusId
          }),
        });
      }

      const result = await response.json();
      let sData = result.studentData;

      // Fetch profile photo from API if missing from API
      if (sData?.uid && (!sData.profilePhotoUrl || sData.profilePhotoUrl === '')) {
        try {
          const studentRes = await fetch(`/api/students/${sData.uid}`);
          if (studentRes.ok) {
            const studentDoc = await studentRes.json();
            sData = {
              ...sData,
              profilePhotoUrl: studentDoc.profilePhotoUrl || studentDoc.profileImage || studentDoc.photoURL
            };
          }
        } catch (e) {
          console.error('Student image fetch error:', e);
        }
      }

      const resultWithId = {
        ...result,
        studentData: sData,
        scanId: crypto.randomUUID(),
        scanType: 'student' as const
      };

      if (!response.ok) {
        // Handle server-side errors gracefully
        const errorMsg = result.message || (response.status >= 500 ? 'Server connectivity issue' : 'Verification failed');
        setLatestScanResult(resultWithId);
        setError(errorMsg);
        toast.error(errorMsg);
        return;
      }

      // Use existing resultWithId for success case

      setLatestScanResult(resultWithId);

      // Add to scanned students list
      if (resultWithId.status === 'success' && resultWithId.studentData) {
        startTransition(() => {
          setScannedStudents(prev => [resultWithId, ...prev]);
        });
        setScannerModalOpen(false); // Close modal on success
        stopScanning(); // Stop camera
        toast.success('Student verified successfully!');
      } else if (resultWithId.status === 'invalid' || resultWithId.status === 'session_expired') {
        const msg = resultWithId.message || 'Verification failed';
        setError(msg);
        toast.error(msg);
      } else {
        toast.warning(resultWithId.message || 'Verification issue');
      }
    } catch (err: any) {
      console.error('Verification error:', err);
      const errorMsg = 'Check your internet connection and try again.';
      setError(errorMsg);
      toast.error(errorMsg);
    } finally {
      setIsVerifying(false);
    }
  };

  // Helper to properly capitalize gender
  const formatGender = (gender: string | undefined) => {
    if (!gender) return 'N/A';
    return gender.charAt(0).toUpperCase() + gender.slice(1).toLowerCase();
  };

  // Format valid until date
  const getValidUntilDisplay = (result: ScanResult) => {
    if (!result?.studentData?.validUntil) return 'N/A';
    return new Date(result.studentData.validUntil).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  // Scan another - restart camera directly in card
  const scanAnother = () => {
    stopScanning();
    setScannedStudents([]);
    setLatestScanResult(null);
    setError(null);
    setCameraError(null);
    setScannerModalOpen(false);
    startScanning();
  };

  // Close scanner modal
  const closeScannerModal = () => {
    stopScanning();
    setScannerModalOpen(false);
  };

  // Reset all scans and stop camera
  const resetScan = () => {
    stopScanning();
    setScannerModalOpen(false);
    setScannedStudents([]);
    setLatestScanResult(null);
    setError(null);
    setCameraError(null);
  };

  // Copy enrollment ID
  const handleCopyId = async (enrollmentId: string | undefined) => {
    if (enrollmentId) {
      try {
        await navigator.clipboard.writeText(enrollmentId);
        setCopied(true);
        toast.success('Copied!');
        setTimeout(() => setCopied(false), 2000);
      } catch {
        toast.error('Failed to copy');
      }
    }
  };

  return (
    <div className="w-full h-full flex-1 flex flex-col items-center justify-center p-2 sm:p-4 overflow-hidden bg-slate-50 dark:bg-[#0A0D16] relative select-none">
      {/* Background Decorations */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-blue-500/10 rounded-full blur-[120px]" />
        <div className="absolute bottom-0 left-0 w-[500px] h-[500px] bg-indigo-500/10 rounded-full blur-[120px]" />
      </div>

      <div className="w-full max-w-[380px] sm:max-w-[420px] h-full max-h-[580px] min-h-0 my-auto relative z-10 flex flex-col items-center justify-center">
        <AnimatePresence mode="wait">
          {scannedStudents.length === 0 ? (
            <motion.div
              key="scanner-card"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.3 }}
              className="w-full h-full flex flex-col"
            >
              <div className="relative w-full h-full rounded-[28px] bg-white dark:bg-[#0c101d] border border-slate-200 dark:border-white/10 shadow-xl dark:shadow-2xl overflow-hidden flex flex-col justify-between">
                {/* Card Header */}
                <div className="px-5 pt-5 pb-2 shrink-0 flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <Image
                      src="/adtu-new-logo.svg"
                      alt="Assam down town University"
                      width={130}
                      height={34}
                      priority
                      className="h-8 sm:h-9 w-auto object-contain shrink-0"
                      style={{ width: 'auto', height: '32px' }}
                    />
                    <div className="flex flex-col min-w-0 border-l border-white/10 pl-2.5">
                      <span className="text-[8.5px] text-slate-400 font-bold uppercase tracking-wider">Bus Pass Scanner</span>
                      <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight truncate">Driver Verification</h2>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 shrink-0">
                    <Scan className="h-3.5 w-3.5" />
                    <span className="text-[10px] font-bold uppercase tracking-wider">Scanner</span>
                  </div>
                </div>

                {/* Main Viewfinder / Ready State */}
                <div className="flex-1 flex flex-col items-center justify-center p-4 relative min-h-0 overflow-hidden">
                  {isScanning && !cameraError ? (
                    <div className="absolute inset-2 sm:inset-3 rounded-2xl overflow-hidden bg-black flex flex-col items-center justify-center">
                      <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover" style={{ backgroundColor: '#000' }} />
                      <canvas ref={canvasRef} className="hidden" />

                      {/* Corner Target Markers */}
                      <div className="relative w-48 h-48 sm:w-56 sm:h-56 pointer-events-none">
                        <div className="absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-blue-400 rounded-tl-xl" />
                        <div className="absolute top-0 right-0 w-7 h-7 border-t-2 border-r-2 border-blue-400 rounded-tr-xl" />
                        <div className="absolute bottom-0 left-0 w-7 h-7 border-b-2 border-l-2 border-blue-400 rounded-bl-xl" />
                        <div className="absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-blue-400 rounded-br-xl" />
                        <motion.div
                          className="absolute left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-blue-400 to-transparent"
                          animate={{ top: ['0%', '100%', '0%'] }}
                          transition={{ duration: 2, repeat: Infinity, ease: 'linear' }}
                        />
                      </div>

                      {/* Stop Button */}
                      <button
                        onClick={stopScanning}
                        className="absolute bottom-3 left-1/2 -translate-x-1/2 px-5 py-2 bg-red-600/90 hover:bg-red-500 text-white rounded-full text-xs font-black transition-all shadow-lg backdrop-blur-md"
                      >
                        Stop Scanner
                      </button>
                    </div>
                  ) : isVerifying ? (
                    <div className="flex flex-col items-center gap-3">
                      <Loader2 className="h-10 w-10 text-blue-500 animate-spin" />
                      <span className="text-xs font-bold text-slate-300">Verifying Bus Pass...</span>
                    </div>
                  ) : cameraError ? (
                    <div className="text-center p-4">
                      <AlertCircle className="h-10 w-10 text-red-400 mx-auto mb-2" />
                      <p className="text-red-400 text-xs mb-3">{cameraError}</p>
                      <Button onClick={startScanning} className="h-9 px-4 text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white rounded-xl">
                        Retry Access
                      </Button>
                    </div>
                  ) : error ? (
                    <div className="text-center p-4">
                      <XCircle className="h-10 w-10 text-red-400 mx-auto mb-2" />
                      <p className="text-red-400 text-xs mb-3">{error}</p>
                      <Button onClick={() => { setError(null); startScanning(); }} className="h-9 px-4 text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white rounded-xl">
                        Try Again
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center text-center p-4">
                      <motion.button
                        whileTap={{ scale: 0.95 }}
                        onClick={startScanning}
                        className="group relative w-36 h-36 sm:w-40 sm:h-40 rounded-full bg-blue-500/10 hover:bg-blue-500/20 border-2 border-blue-500/30 hover:border-blue-400 flex flex-col items-center justify-center mb-4 text-blue-400 shadow-[0_0_35px_rgba(59,130,246,0.25)] transition-all cursor-pointer"
                      >
                        <div className="absolute inset-0 rounded-full bg-gradient-to-tr from-blue-500/20 to-cyan-400/20 blur-xl group-hover:blur-2xl transition-all" />
                        <Camera className="h-10 w-10 sm:h-12 sm:w-12 text-blue-400 mb-1.5 relative z-10 group-hover:scale-110 transition-transform" />
                        <span className="text-[11px] font-black uppercase tracking-wider text-white relative z-10">
                          Tap to Scan
                        </span>
                      </motion.button>
                      <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white mb-1">Ready to Scan</h3>
                      <p className="text-xs text-slate-400 max-w-[240px] mb-4">
                        Position student QR code within view to verify boarding validity
                      </p>
                      <Button
                        onClick={startScanning}
                        className="h-11 px-7 bg-gradient-to-r from-blue-600 via-indigo-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-xs font-black rounded-xl shadow-lg active:scale-95 transition-all flex items-center gap-2"
                      >
                        <Scan className="h-4 w-4" />
                        Tap to Scan Pass
                      </Button>
                    </div>
                  )}
                </div>

                {/* Footer Note */}
                <div className="px-5 py-3 border-t border-white/5 text-center shrink-0">
                  <p className="text-[10px] text-slate-400 font-medium">
                    Assam down town University • Official Transportation
                  </p>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="result-card"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.3 }}
              className="w-full h-full"
            >
              {(() => {
                const scanResult = latestScanResult || scannedStudents[0];
                const student = scanResult?.studentData;
                const isSuccess = scanResult?.status === 'success' && scanResult?.sessionActive;

                return (
                  <div className="relative w-full h-full rounded-[28px] bg-white dark:bg-[#0c101d] border border-slate-200 dark:border-white/10 shadow-xl dark:shadow-2xl overflow-hidden flex flex-col justify-between">
                    {/* Result Header */}
                    <div className="px-5 pt-5 pb-2 shrink-0 flex items-center justify-between">
                      <div className="flex items-center gap-3 min-w-0">
                        <Image
                          src="/adtu-new-logo.svg"
                          alt="Assam down town University"
                          width={130}
                          height={34}
                          priority
                          className="h-8 sm:h-9 w-auto object-contain shrink-0"
                          style={{ width: 'auto', height: '32px' }}
                        />
                        <div className="flex flex-col min-w-0 border-l border-white/10 pl-2.5">
                          <span className="text-[8.5px] text-slate-400 font-bold uppercase tracking-wider">Passenger Identity</span>
                          <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight truncate">Verification Result</h2>
                        </div>
                      </div>
                      <div className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                        isSuccess
                          ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                          : 'bg-red-500/10 text-red-400 border border-red-500/20'
                      }`}>
                        {isSuccess ? <CheckCircle className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                        <span>{isSuccess ? 'Verified' : 'Denied'}</span>
                      </div>
                    </div>

                    {/* Result Body */}
                    <div className="flex-1 flex flex-col items-center justify-center p-4 min-h-0">
                      {student ? (
                        <div className="w-full flex flex-col items-center text-center">
                          <div className="w-20 h-20 rounded-full bg-gradient-to-br from-blue-500/20 to-indigo-500/20 border-2 border-blue-500/30 overflow-hidden shadow-xl mb-2.5">
                            {student.profilePhotoUrl ? (
                              <Image src={safeImageSrc(student.profilePhotoUrl)} width={80} height={80} className="w-full h-full object-cover" alt="Profile" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <User className="h-10 w-10 text-blue-400/40" />
                              </div>
                            )}
                          </div>

                          <h3 className="text-lg sm:text-xl font-black text-white tracking-tight truncate max-w-full">
                            {student.fullName}
                          </h3>

                          <div onClick={() => handleCopyId(student.enrollmentId)} className="inline-flex items-center gap-1.5 bg-white/[0.04] border border-white/5 px-2.5 py-1 rounded-lg mt-1 cursor-pointer hover:bg-white/[0.08] transition-colors">
                            <span className="text-[10px] font-mono font-bold text-blue-400">{student.enrollmentId || 'N/A'}</span>
                            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 text-slate-400" />}
                          </div>

                          {/* 4 Details Grid */}
                          <div className="w-full grid grid-cols-2 gap-2 mt-3.5 text-left">
                            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                              <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Assigned Bus</span>
                              <span className="text-xs font-bold text-white truncate block">
                                Bus-{(student.assignedBus || student.busId || '1').replace(/^bus_/i, '')}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                              <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Route</span>
                              <span className="text-xs font-bold text-white truncate block">
                                {student.routeName || 'Assigned Route'}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                              <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Shift</span>
                              <span className="text-xs font-bold text-white truncate block capitalize">
                                {student.shift || student.assignedShift || 'Morning'}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5">
                              <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Status</span>
                              <span className={`text-xs font-black truncate block ${isSuccess ? 'text-emerald-400' : 'text-red-400'}`}>
                                {isSuccess ? 'ACTIVE' : 'EXPIRED'}
                              </span>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-center p-4">
                          <XCircle className="h-12 w-12 text-red-400 mx-auto mb-2" />
                          <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">Access Denied</h3>
                          <p className="text-xs text-slate-400 max-w-[240px]">
                            {scanResult?.message || 'Unable to verify this student pass.'}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Result Actions */}
                    <div className="px-5 pb-4 pt-1.5 shrink-0 grid grid-cols-2 gap-3 border-t border-white/5">
                      <Button
                        onClick={scanAnother}
                        className="h-11 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5"
                      >
                        <Scan className="h-3.5 w-3.5" />
                        Scan Another
                      </Button>
                      <Button
                        onClick={resetScan}
                        className="h-11 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle className="h-3.5 w-3.5" />
                        Done
                      </Button>
                    </div>
                  </div>
                );
              })()}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
