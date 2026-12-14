"use client";

import React, { useMemo, useState } from "react";
import { useApiCollection } from "@/hooks/useApiCollection";
import { QRCodeCanvas } from "qrcode.react";
import QRCode from "qrcode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/contexts/toast-context";
import { formatIdForDisplay, cn } from "@/lib/utils";
import { buildZipBlob, ZipEntry } from "@/lib/zip-builder";
import {
  QrCode,
  Download,
  Search,
  Bus,
  Route as RouteIcon,
  UserCheck,
  Archive,
  Loader2,
  RefreshCw,
} from "lucide-react";

function sanitizeFilename(input: string): string {
  return input.replace(/[\\/:*?"<>|]/g, "-").trim();
}

async function renderCompactStickerPng(params: {
  busId: string;
  busNumber: string;
  routeLabel: string;
}): Promise<Uint8Array> {
  const { busId, busNumber, routeLabel } = params;
  const width = 340;
  const height = 410;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  // White sticker background with dark border
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, width - 16, height - 16);

  // Header
  ctx.fillStyle = "#0f172a";
  ctx.font = "700 13px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("ADTU ITMS • BUS QR", width / 2, 38);

  // Render QR code into temporary canvas
  const qrCanvas = document.createElement("canvas");
  await QRCode.toCanvas(qrCanvas, `bus:${busId}`, {
    width: 220,
    margin: 1,
    errorCorrectionLevel: "H",
    color: { dark: "#0f172a", light: "#ffffff" },
  });
  ctx.drawImage(qrCanvas, (width - 220) / 2, 54, 220, 220);

  // Bus ID & Number
  ctx.fillStyle = "#0f172a";
  ctx.font = "800 22px system-ui, -apple-system, sans-serif";
  ctx.fillText(busNumber, width / 2, 312);

  ctx.fillStyle = "#475569";
  ctx.font = "600 13px system-ui, -apple-system, sans-serif";
  ctx.fillText(`ID: ${formatIdForDisplay(busId)}`, width / 2, 336);

  // Route pill
  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(40, 354, width - 80, 30);
  ctx.fillStyle = "#0f172a";
  ctx.font = "700 13px system-ui, -apple-system, sans-serif";
  ctx.fillText(routeLabel, width / 2, 374);

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG export failed"))),
      "image/png"
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export default function BusQRStickersView() {
  const { addToast } = useToast();
  const { data: rawBuses, loading: loadingBuses, refresh: refreshBuses } =
    useApiCollection("buses");
  const { data: routes, refresh: refreshRoutes } =
    useApiCollection("routes");
  const { data: drivers, refresh: refreshDrivers } =
    useApiCollection("drivers");

  const [searchTerm, setSearchTerm] = useState("");
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const routeMap = useMemo(() => {
    const map = new Map<string, any>();
    (routes || []).forEach((r: any) => {
      if (r.id) map.set(r.id, r);
      if (r.routeId) map.set(r.routeId, r);
    });
    return map;
  }, [routes]);

  const driverMap = useMemo(() => {
    const map = new Map<string, any>();
    (drivers || []).forEach((d: any) => {
      if (d.id) map.set(d.id, d);
      if (d.uid) map.set(d.uid, d);
      if (d.assignedBusId) map.set(`bus:${d.assignedBusId}`, d);
      if (d.busId) map.set(`bus:${d.busId}`, d);
    });
    return map;
  }, [drivers]);

  const buses = useMemo(() => {
    return (rawBuses || [])
      .map((bus: any) => {
        const busId = bus.busId || bus.id;
        const busNumber = bus.busNumber || formatIdForDisplay(busId);
        const routeObj = routeMap.get(bus.routeId || bus.assignedRouteId);
        const routeLabel =
          routeObj?.routeName ||
          routeObj?.name ||
          bus.routeName ||
          (bus.routeId ? formatIdForDisplay(bus.routeId) : "Unassigned Route");

        const driverObj =
          driverMap.get(bus.assignedDriverId || bus.driverUID) ||
          driverMap.get(`bus:${bus.id}`) ||
          driverMap.get(`bus:${busId}`);
        const driverName =
          driverObj?.fullName || driverObj?.name || "Unassigned";

        return {
          id: bus.id || busId,
          displayId: formatIdForDisplay(busId),
          busNumber,
          routeLabel,
          driverName,
        };
      })
      .sort((a, b) =>
        a.displayId.localeCompare(b.displayId, undefined, { numeric: true })
      );
  }, [rawBuses, routeMap, driverMap]);

  const filteredBuses = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return buses;
    return buses.filter(
      (b) =>
        b.displayId.toLowerCase().includes(q) ||
        b.busNumber.toLowerCase().includes(q) ||
        b.routeLabel.toLowerCase().includes(q) ||
        b.driverName.toLowerCase().includes(q)
    );
  }, [buses, searchTerm]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshBuses(), refreshRoutes(), refreshDrivers()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleDownloadSingle = async (bus: (typeof buses)[number]) => {
    try {
      const pngBytes = await renderCompactStickerPng({
        busId: bus.id,
        busNumber: bus.busNumber,
        routeLabel: bus.routeLabel,
      });
      const blob = new Blob([pngBytes as BlobPart], { type: "image/png" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${sanitizeFilename(`${bus.displayId}, ${bus.routeLabel}`)}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      addToast("Failed to download QR sticker", "error");
    }
  };

  const handleDownloadAllZip = async () => {
    if (filteredBuses.length === 0) return;
    setDownloadingZip(true);
    try {
      const entries: ZipEntry[] = [];
      for (const bus of filteredBuses) {
        const pngBytes = await renderCompactStickerPng({
          busId: bus.id,
          busNumber: bus.busNumber,
          routeLabel: bus.routeLabel,
        });
        const fileName = `${sanitizeFilename(`${bus.displayId}, ${bus.routeLabel}`)}.png`;
        entries.push({ name: fileName, data: pngBytes });
      }
      const zipBlob = buildZipBlob(entries);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ADTU_Bus_QR_Stickers_${new Date().toISOString().split("T")[0]}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      addToast(
        `Downloaded ${entries.length} bus QR stickers as ZIP`,
        "success"
      );
    } catch (err) {
      console.error("Batch QR ZIP error:", err);
      addToast("Failed to create QR stickers ZIP", "error");
    } finally {
      setDownloadingZip(false);
    }
  };

  return (
    <div className="itms-admin-container space-y-6">
      {/* Header */}
      <div className="itms-page-header-container">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-cyan-600/10 border border-cyan-500/20 text-cyan-600 dark:text-cyan-400">
                <QrCode className="w-6 h-6" />
              </div>
              <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-foreground tracking-tight leading-tight">
                Bus QR Stickers
              </h1>
            </div>
            <p className="text-xs text-muted-foreground">
              Print-ready QR stickers with bus ID, registration number, route, and assigned driver.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              onClick={handleDownloadAllZip}
              disabled={downloadingZip || filteredBuses.length === 0}
              className="h-9 px-3.5 bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-semibold rounded-lg gap-1.5 cursor-pointer"
            >
              {downloadingZip ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5" />
              )}
              <span>
                {downloadingZip ? "Generating ZIP..." : "Download All (ZIP)"}
              </span>
            </Button>
            <Button
              size="sm"
              onClick={handleRefresh}
              disabled={refreshing}
              className="h-9 px-3.5 bg-[#F5F7F9] dark:bg-zinc-800/80 hover:bg-[#EAECEF] dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-200 border border-[#D0D5DD] dark:border-zinc-700/60 text-xs font-semibold rounded-lg gap-1.5 cursor-pointer"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
              />
              <span>Refresh</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Search by bus ID, number, route, or driver..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pl-9 h-9 text-xs bg-[#F5F7F9] dark:bg-[#12131A] border-[#D0D5DD] dark:border-white/10"
        />
      </div>

      {/* Bus QR Grid */}
      {loadingBuses ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-72 rounded-2xl bg-[#F5F7F9] dark:bg-[#12131A] border border-[#D0D5DD] dark:border-white/5 animate-pulse"
            />
          ))}
        </div>
      ) : filteredBuses.length === 0 ? (
        <Card className="bg-[#F5F7F9] dark:bg-[#12131A] border-[#D0D5DD] dark:border-white/5">
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            No buses match your search.
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredBuses.map((bus) => (
            <Card
              key={bus.id}
              className="bg-[#F5F7F9] dark:bg-[#12131A] border-[#D0D5DD] dark:border-white/10 shadow-sm overflow-hidden"
            >
              <CardContent className="p-4 flex flex-col items-center text-center gap-3">
                {/* Compact QR Sticker Preview */}
                <div className="bg-white p-3 rounded-xl border border-slate-300 shadow-xs">
                  <QRCodeCanvas
                    value={`bus:${bus.id}`}
                    size={136}
                    level="H"
                    includeMargin={false}
                  />
                </div>

                {/* Bus Details */}
                <div className="w-full space-y-1.5">
                  <div className="flex items-center justify-center gap-1.5">
                    <Bus className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {bus.busNumber}
                    </span>
                  </div>
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                    Bus ID: {bus.displayId}
                  </p>
                  <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-700 dark:text-zinc-300">
                    <RouteIcon className="w-3 h-3 text-emerald-500 shrink-0" />
                    <span className="truncate">{bus.routeLabel}</span>
                  </div>
                  <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                    <UserCheck className="w-3 h-3 text-blue-500 shrink-0" />
                    <span className="truncate">{bus.driverName}</span>
                  </div>
                </div>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleDownloadSingle(bus)}
                  className="w-full h-8 text-xs font-medium bg-[#EAECEF] hover:bg-[#DFE3E8] border-[#D0D5DD] text-slate-800 dark:bg-white/5 dark:hover:bg-white/10 dark:border-white/10 dark:text-zinc-200 cursor-pointer gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Sticker</span>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
