"use client";

/**
 * InlineQRDisplay Component
 * ADTU Digital Boarding Pass matching official driver/transit specification.
 * 
 * Features:
 * - Proper unified boarding card matching the driver verification card structure
 * - Small, optimized Assam down town University logo at the top
 * - Interactive 3D smoothly-flipping card (Front: Bigger student photo, name, enrollment ID; Back: Bigger QR code & reticle)
 * - Route, bus, and shift removed from the card layout
 * - Full-height unscrollable layout bridging smoothly to the bottom navigation bar
 * - Single source of truth for pass status (no redundant active badges)
 * - Official Share and High-Res Canvas Download mechanisms
 * - Fully keyboard accessible (Enter / Space) with zero cumulative layout shift (CLS = 0)
 */

import { Button } from "@/components/ui/button";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { cn, formatIdForDisplay } from "@/lib/utils";
import {
  Calendar,
  Check,
  Clock,
  Copy,
  Download,
  QrCode,
  RotateCw,
  Share2,
  ShieldCheck,
  User,
} from "lucide-react";
import Image from "next/image";
import { QRCodeCanvas } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

interface InlineQRDisplayProps {
  studentUid: string;
  studentName?: string;
  enrollmentId?: string;
  email?: string;
  profilePhotoUrl?: string;
  isActive: boolean;
  route?: string;
  bus?: string;
  shift?: string;
  session?: string;
  validUntil?: any;
  status?: string;
}

export default function InlineQRDisplay({
  studentUid,
  studentName = "Student",
  enrollmentId,
  email,
  profilePhotoUrl,
  isActive,
  route,
  bus,
  shift,
  session,
  validUntil,
  status,
}: InlineQRDisplayProps) {
  const [copiedId, setCopiedId] = useState(false);
  const [isFlipped, setIsFlipped] = useState(false);
  const qrRef = useRef<HTMLDivElement>(null);

  const handleFlip = () => {
    setIsFlipped((prev) => !prev);
  };

  const displayEnrollmentId =
    enrollmentId || (studentUid ? formatIdForDisplay(studentUid) : "Not Set");
  const displaySession = session || "Not Set";

  const formattedValidUntil = (() => {
    if (!validUntil) return "Unable to fetch right now";
    try {
      const d = validUntil.toDate ? validUntil.toDate() : new Date(validUntil);
      if (isNaN(d.getTime())) return "Unable to fetch right now";
      return d.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch {
      return "Unable to fetch right now";
    }
  })();

  const handleCopyEnrollment = async () => {
    try {
      await navigator.clipboard.writeText(displayEnrollmentId);
      setCopiedId(true);
      toast.success("Enrollment ID copied to clipboard");
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error("Could not copy enrollment ID");
    }
  };

  const handleDownloadQR = async () => {
    try {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const scale = 3;
      const cardWidth = 420;
      const cardHeight = 540;
      const cornerRadius = 30;
      canvas.width = cardWidth * scale;
      canvas.height = cardHeight * scale;
      ctx.scale(scale, scale);

      // Card Background (Clean rounded rectangle)
      ctx.beginPath();
      ctx.roundRect(0, 0, cardWidth, cardHeight, cornerRadius);
      ctx.clip();

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cardWidth, cardHeight);

      // Card border
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Load AdtU Logo
      const logoImg = await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new window.Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = "/adtu-new-logo.svg";
      });

      // 1. Header (Centered AdtU Branding)
      const headerH = 70;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cardWidth, headerH);

      if (logoImg && logoImg.naturalWidth) {
        const logoH = 30;
        const logoW = (logoImg.naturalWidth / logoImg.naturalHeight) * logoH;
        const totalHeaderW = logoW + 14 + 180;
        const startX = (cardWidth - totalHeaderW) / 2;

        ctx.drawImage(logoImg, startX, 20, logoW, logoH);

        // Vertical divider
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(startX + logoW + 10, 20);
        ctx.lineTo(startX + logoW + 10, 50);
        ctx.stroke();

        ctx.textAlign = "left";
        ctx.fillStyle = "#2563eb"; // Brand Blue
        ctx.font = "bold 10px system-ui, -apple-system, sans-serif";
        ctx.fillText("DIGITAL BOARDING PASS", startX + logoW + 20, 32);

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 13px system-ui, -apple-system, sans-serif";
        ctx.fillText("Assam down town University", startX + logoW + 20, 48);
      } else {
        ctx.textAlign = "center";
        ctx.fillStyle = "#2563eb";
        ctx.font = "bold 10px system-ui, -apple-system, sans-serif";
        ctx.fillText("DIGITAL BOARDING PASS", cardWidth / 2, 30);

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 14px system-ui, -apple-system, sans-serif";
        ctx.fillText("Assam down town University", cardWidth / 2, 48);
      }

      // Header bottom border
      ctx.strokeStyle = "#f1f5f9";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(16, headerH);
      ctx.lineTo(cardWidth - 16, headerH);
      ctx.stroke();

      // 2. Card Body Area (Unified Photo + Name + QR Code)
      const bodyX = 18;
      const bodyY = headerH + 12;
      const bodyW = cardWidth - 36;
      const bodyH = 345;

      // Inner card container
      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.roundRect(bodyX, bodyY, bodyW, bodyH, 18);
      ctx.fill();
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Student Photo (Crisp circular avatar)
      const photoSize = 64;
      const photoX = (cardWidth - photoSize) / 2;
      const photoY = bodyY + 12;

      let photoImg: HTMLImageElement | null = null;
      if (profilePhotoUrl) {
        photoImg = await new Promise<HTMLImageElement | null>((resolve) => {
          const img = new window.Image();
          img.crossOrigin = "anonymous";
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = safeImageSrc(profilePhotoUrl);
        });
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(cardWidth / 2, photoY + photoSize / 2, photoSize / 2, 0, Math.PI * 2);
      ctx.clip();
      if (photoImg && photoImg.naturalWidth) {
        ctx.drawImage(photoImg, photoX, photoY, photoSize, photoSize);
      } else {
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(photoX, photoY, photoSize, photoSize);
        ctx.textAlign = "center";
        ctx.fillStyle = "#64748b";
        ctx.font = "bold 12px system-ui, -apple-system, sans-serif";
        ctx.fillText("Student", cardWidth / 2, photoY + photoSize / 2 + 4);
      }
      ctx.restore();

      // Photo border ring
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cardWidth / 2, photoY + photoSize / 2, photoSize / 2, 0, Math.PI * 2);
      ctx.stroke();

      // Student Name
      ctx.textAlign = "center";
      ctx.fillStyle = "#0f172a";
      ctx.font = "900 16px system-ui, -apple-system, sans-serif";
      ctx.fillText(studentName, cardWidth / 2, photoY + photoSize + 22);

      // Enrollment ID badge
      const enrollPillY = photoY + photoSize + 29;
      const enrollPillW = 180;
      const enrollPillH = 24;
      const enrollPillX = (cardWidth - enrollPillW) / 2;

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.roundRect(enrollPillX, enrollPillY, enrollPillW, enrollPillH, 7);
      ctx.fill();
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 12px monospace";
      ctx.fillText(displayEnrollmentId, cardWidth / 2, enrollPillY + 16);

      // Scannable QR Code on Downloaded Pass
      const qrCanvas = qrRef.current?.querySelector("canvas");
      const qrBoxSize = 142;
      const qrBoxX = (cardWidth - qrBoxSize) / 2;
      const qrBoxY = enrollPillY + enrollPillH + 10;

      // QR container box
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.roundRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 12);
      ctx.fill();
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Reticle corners around QR
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2.5;
      const rSize = 14;
      // TL
      ctx.beginPath();
      ctx.moveTo(qrBoxX, qrBoxY + rSize);
      ctx.lineTo(qrBoxX, qrBoxY);
      ctx.lineTo(qrBoxX + rSize, qrBoxY);
      ctx.stroke();
      // TR
      ctx.beginPath();
      ctx.moveTo(qrBoxX + qrBoxSize - rSize, qrBoxY);
      ctx.lineTo(qrBoxX + qrBoxSize, qrBoxY);
      ctx.lineTo(qrBoxX + qrBoxSize, qrBoxY + rSize);
      ctx.stroke();
      // BL
      ctx.beginPath();
      ctx.moveTo(qrBoxX, qrBoxY + qrBoxSize - rSize);
      ctx.lineTo(qrBoxX, qrBoxY + qrBoxSize);
      ctx.lineTo(qrBoxX + rSize, qrBoxY + qrBoxSize);
      ctx.stroke();
      // BR
      ctx.beginPath();
      ctx.moveTo(qrBoxX + qrBoxSize - rSize, qrBoxY + qrBoxSize);
      ctx.lineTo(qrBoxX + qrBoxSize, qrBoxY + qrBoxSize);
      ctx.lineTo(qrBoxX + qrBoxSize, qrBoxY + qrBoxSize - rSize);
      ctx.stroke();

      // Draw QR Canvas
      if (qrCanvas) {
        const qrDrawSize = 126;
        const qrDrawX = (cardWidth - qrDrawSize) / 2;
        const qrDrawY = qrBoxY + 8;
        ctx.drawImage(qrCanvas, qrDrawX, qrDrawY, qrDrawSize, qrDrawSize);

        // Center circular badge on QR
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(cardWidth / 2, qrDrawY + qrDrawSize / 2, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#3b82f6";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (photoImg && photoImg.naturalWidth) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(cardWidth / 2, qrDrawY + qrDrawSize / 2, 12, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(photoImg, cardWidth / 2 - 12, qrDrawY + qrDrawSize / 2 - 12, 24, 24);
          ctx.restore();
        }
      }

      // Subtext under QR
      ctx.textAlign = "center";
      ctx.fillStyle = "#64748b";
      ctx.font = "600 10px system-ui, -apple-system, sans-serif";
      ctx.fillText("Scan for Bus Boarding & Verification", cardWidth / 2, qrBoxY + qrBoxSize + 17);

      // 3. Status Section: PASS ACTIVE
      const statusY = headerH + bodyH + 20;

      // Top divider before status
      ctx.strokeStyle = "#f1f5f9";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(16, statusY - 8);
      ctx.lineTo(cardWidth - 16, statusY - 8);
      ctx.stroke();

      // Badge pill
      const badgeW = 150;
      const badgeH = 28;
      const badgeX = (cardWidth - badgeW) / 2;

      ctx.fillStyle = isActive ? "#dcfce7" : "#fee2e2";
      ctx.beginPath();
      ctx.roundRect(badgeX, statusY, badgeW, badgeH, 14);
      ctx.fill();
      ctx.strokeStyle = isActive ? "#86efac" : "#fca5a5";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Dot
      ctx.fillStyle = isActive ? "#10b981" : "#ef4444";
      ctx.beginPath();
      ctx.arc(badgeX + 18, statusY + badgeH / 2, 4, 0, Math.PI * 2);
      ctx.fill();

      // Badge text
      ctx.textAlign = "center";
      ctx.fillStyle = isActive ? "#15803d" : "#b91c1c";
      ctx.font = "900 12px system-ui, -apple-system, sans-serif";
      ctx.fillText(isActive ? "PASS ACTIVE" : "PASS INACTIVE", badgeX + badgeW / 2 + 5, statusY + 18);

      // 4. Validity & Session (WITHOUT share or download buttons)
      ctx.textAlign = "center";
      ctx.fillStyle = "#475569";
      ctx.font = "bold 11px system-ui, -apple-system, sans-serif";
      ctx.fillText(
        `Valid: ${formattedValidUntil}   •   Session: ${displaySession}`,
        cardWidth / 2,
        statusY + badgeH + 19
      );

      // Save to file
      const link = document.createElement("a");
      link.download = `AdtU_BusPass_${displayEnrollmentId.replace(/[^a-zA-Z0-9]/g, "_")}.png`;
      link.href = canvas.toDataURL("image/png", 1.0);
      link.click();
      toast.success("Boarding pass downloaded successfully!");
    } catch (e) {
      console.error("Boarding pass download error:", e);
      toast.error("Failed to export boarding pass");
    }
  };

  const handleShareQR = async () => {
    try {
      const shareData = {
        title: "AdtU Digital Bus Pass",
        text: `Assam down town University - Digital Bus Pass\nStudent: ${studentName}\nEnrollment: ${displayEnrollmentId}\nValid Until: ${formattedValidUntil} | Status: ${isActive ? "ACTIVE" : "INACTIVE"}`,
      };
      if (navigator.share) {
        await navigator.share(shareData);
      } else {
        await navigator.clipboard.writeText(shareData.text);
        toast.success("Pass details copied to clipboard!");
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        toast.error("Sharing failed");
      }
    }
  };

  return (
    <div className="w-full max-w-[390px] sm:max-w-[430px] h-full max-h-[600px] sm:max-h-[630px] my-auto flex flex-col select-none">
      {/* UNIFIED ADTU BOARDING PASS CARD WRAPPER WITH GRADIENT RIM */}
      <div className="relative w-full h-full p-[1px] rounded-[30px] sm:rounded-[34px] bg-gradient-to-br from-rose-200/60 via-transparent to-amber-200/40 dark:from-purple-500/30 dark:via-blue-500/20 dark:to-cyan-500/30 shadow-[0_16px_48px_rgba(244,114,94,0.14)] dark:shadow-[0_20px_60px_rgba(0,0,0,0.55)]">
        <div className="relative w-full h-full rounded-[29px] sm:rounded-[33px] bg-white dark:bg-[#0e1326] border border-rose-100 dark:border-white/10 p-4 sm:p-5 flex flex-col justify-between overflow-hidden">
          {/* 1. Card Header: Centered AdtU Branding */}
          <div className="px-1 pt-1 pb-2.5 shrink-0 flex items-center justify-center border-b border-rose-100/80 dark:border-white/10">
            <div className="flex items-center justify-center gap-3">
              <Image
                src="/adtu-new-logo.svg"
                alt="Assam down town University"
                width={125}
                height={34}
                priority
                loading="eager"
                className="h-7 sm:h-8 w-auto object-contain shrink-0"
                style={{ width: "auto", height: "30px" }}
              />
              <div className="flex flex-col text-left border-l-2 border-blue-500/40 dark:border-blue-400/40 pl-2.5">
                <span className="text-[9px] sm:text-[10px] text-blue-600 dark:text-blue-400 font-bold uppercase tracking-wider">
                  Digital Boarding Pass
                </span>
                <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white tracking-tight">
                  Assam down town University
                </span>
              </div>
            </div>
          </div>

          {/* 2. Interactive 3D Card Body (Front: Student ID, Back: QR Code) */}
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center py-2 sm:py-3 relative">
            <div
              role="button"
              tabIndex={0}
              aria-label={
                isFlipped
                  ? "Bus pass QR code displayed. Tap to flip and view Student ID"
                  : "Student ID displayed. Tap to flip and reveal QR code"
              }
              aria-expanded={isFlipped}
              onClick={handleFlip}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleFlip();
                }
              }}
              className="relative w-full max-w-[320px] aspect-square cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:focus-visible:ring-blue-400 rounded-2xl select-none [perspective:1000px]"
            >
              {/* Inner 3D rotating flipper container */}
              <div
                className="w-full h-full relative transition-transform duration-500 ease-in-out [transform-style:preserve-3d]"
                style={{
                  transform: isFlipped ? "rotateY(180deg)" : "rotateY(0deg)",
                }}
              >
                {/* FRONT FACE: Crisp Student Photo & Clear Details */}
                <div
                  className={cn(
                    "absolute inset-0 w-full h-full rounded-2xl bg-rose-50/60 dark:bg-[#182038] border border-rose-100/80 dark:border-white/15 p-3.5 sm:p-4 flex flex-col items-center justify-between text-center shadow-xs [backface-visibility:hidden] [-webkit-backface-visibility:hidden]",
                    isFlipped ? "pointer-events-none" : "pointer-events-auto"
                  )}
                  style={{
                    transform: "rotateY(0deg)",
                    WebkitTransform: "rotateY(0deg)",
                    WebkitFontSmoothing: "antialiased",
                  }}
                >
                  {/* Circular Photo */}
                  <div className="relative my-auto flex items-center justify-center">
                    <div className="w-32 h-32 sm:w-36 sm:h-36 rounded-full overflow-hidden border-4 border-rose-300/90 dark:border-blue-400/30 shadow-md bg-white dark:bg-slate-900 flex items-center justify-center">
                      {profilePhotoUrl ? (
                        <img
                          src={safeImageSrc(profilePhotoUrl)}
                          alt={studentName}
                          loading="eager"
                          className="w-full h-full object-cover rounded-full select-none pointer-events-none"
                          style={{
                            imageRendering: "auto",
                          }}
                        />
                      ) : (
                        <div className="w-full h-full rounded-full bg-rose-100 dark:bg-white/10 flex items-center justify-center">
                          <User className="w-16 h-16 text-rose-500 dark:text-blue-300" />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Name & Enrollment ID */}
                  <div className="w-full space-y-1.5">
                    <h3 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-tight truncate px-2">
                      {studentName}
                    </h3>
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCopyEnrollment();
                      }}
                      className="inline-flex items-center gap-2 bg-white dark:bg-[#0e1326] border border-rose-200/90 dark:border-white/15 px-4 py-1.5 rounded-xl cursor-pointer hover:bg-rose-50 dark:hover:bg-slate-800 transition-colors shadow-xs"
                      title="Copy Enrollment ID"
                    >
                      <span className="text-sm sm:text-base font-mono font-bold text-slate-900 dark:text-white tracking-wide">
                        {displayEnrollmentId}
                      </span>
                      {copiedId ? (
                        <Check className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <Copy className="h-4 w-4 text-slate-400 hover:text-slate-600 dark:hover:text-white" />
                      )}
                    </div>
                  </div>

                  {/* Flip guidance with proper vertical breathing room */}
                  <div className="mt-3 sm:mt-4 text-[11px] font-bold text-blue-600 dark:text-blue-400 flex items-center gap-1.5 opacity-95">
                    <RotateCw className="h-3.5 w-3.5" />
                    <span>Tap card to view QR Code</span>
                  </div>
                </div>

                {/* BACK FACE: Bigger QR Code */}
                <div
                  className={cn(
                    "absolute inset-0 w-full h-full rounded-2xl bg-rose-50/60 dark:bg-[#182038] border border-rose-100/80 dark:border-white/15 p-3.5 sm:p-4 flex flex-col items-center justify-between text-center shadow-xs [backface-visibility:hidden] [-webkit-backface-visibility:hidden]",
                    isFlipped ? "pointer-events-auto" : "pointer-events-none"
                  )}
                  style={{
                    transform: "rotateY(180deg)",
                    WebkitTransform: "rotateY(180deg)",
                    WebkitFontSmoothing: "antialiased",
                  }}
                >
                  {/* Centerpiece Reticle & Bigger QR Code */}
                  <div className="relative p-2 flex items-center justify-center my-auto">
                    <div className="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 border-rose-400 dark:border-blue-400 rounded-tl-xl pointer-events-none" />
                    <div className="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 border-rose-400 dark:border-blue-400 rounded-tr-xl pointer-events-none" />
                    <div className="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 border-rose-400 dark:border-blue-400 rounded-bl-xl pointer-events-none" />
                    <div className="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 border-rose-400 dark:border-blue-400 rounded-br-xl pointer-events-none" />

                    <div
                      ref={qrRef}
                      className="relative rounded-2xl bg-white p-3 shadow-md border border-rose-100 dark:border-white/10 flex items-center justify-center"
                    >
                      <QRCodeCanvas
                        value={studentUid || enrollmentId || "adtu-transit-pass"}
                        size={195}
                        level="H"
                        includeMargin={false}
                        imageSettings={{
                          src: safeImageSrc(profilePhotoUrl, "/icons/icon-192x192.png"),
                          height: 40,
                          width: 40,
                          excavate: true,
                          crossOrigin: "anonymous",
                        }}
                      />
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <div className="w-[42px] h-[42px] rounded-full overflow-hidden border-2 border-white shadow bg-white flex items-center justify-center">
                          <img
                            src={safeImageSrc(profilePhotoUrl, "/icons/icon-192x192.png")}
                            alt="Avatar"
                            loading="eager"
                            className="w-full h-full object-cover rounded-full"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Return instruction */}
                  <div className="space-y-0.5">
                    <p className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200">
                      Ready to Scan • Show code to staff
                    </p>
                    <div className="mt-2.5 sm:mt-3 text-[11px] font-bold text-blue-600 dark:text-blue-400 flex items-center justify-center gap-1.5 opacity-95">
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>Tap card to view Student ID</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 3. Prominent Status & Validity Section */}
          <div className="shrink-0 flex flex-col items-center pt-3 pb-1.5 border-t border-rose-100/80 dark:border-white/10 space-y-2.5">
            {/* Big Prominent Active / Inactive Badge */}
            <div
              className={`inline-flex items-center gap-2.5 px-6 py-2 rounded-full font-black text-xs sm:text-sm tracking-wider shadow-sm transition-all ${
                isActive
                  ? "bg-emerald-500/15 border-2 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 shadow-emerald-500/10"
                  : "bg-rose-500/15 border-2 border-rose-500/30 text-rose-700 dark:bg-red-500/15 dark:border-red-500/30 dark:text-red-400 shadow-rose-500/10"
              }`}
            >
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  isActive ? "bg-emerald-500 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.7)]" : "bg-rose-500 dark:bg-red-500"
                }`}
              />
              <span>{isActive ? "PASS ACTIVE" : "PASS INACTIVE"}</span>
            </div>

            {/* Clear Valid Until & Session Details */}
            <div className="flex items-center justify-center gap-3 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 py-0.5">
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="text-slate-500 dark:text-slate-400">Valid:</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {formattedValidUntil}
                </span>
              </span>
              <span className="text-slate-300 dark:text-slate-600 font-bold">•</span>
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="text-slate-500 dark:text-slate-400">Session:</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {displaySession}
                </span>
              </span>
            </div>
          </div>

          {/* 4. Action Buttons: Share & Download */}
          <div className="grid grid-cols-2 gap-3 pt-2.5 shrink-0">
            <Button
              type="button"
              onClick={handleShareQR}
              variant="outline"
              className="w-full h-11 rounded-xl bg-rose-50/70 dark:bg-white/[0.04] hover:bg-rose-100 dark:hover:bg-white/10 border-rose-200/80 dark:border-white/15 text-slate-800 dark:text-slate-200 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] shadow-sm cursor-pointer"
            >
              <Share2 className="h-4 w-4 text-slate-600 dark:text-slate-300" />
              <span>Share</span>
            </Button>

            <Button
              type="button"
              onClick={handleDownloadQR}
              variant="outline"
              className="w-full h-11 rounded-xl bg-rose-50/70 dark:bg-white/[0.04] hover:bg-rose-100 dark:hover:bg-white/10 border-rose-200/80 dark:border-white/15 text-slate-800 dark:text-slate-200 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] shadow-sm cursor-pointer"
            >
              <Download className="h-4 w-4 text-slate-600 dark:text-slate-300" />
              <span>Download</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
