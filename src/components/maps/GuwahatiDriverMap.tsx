"use client";

import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Activity,Bell,MapPin,Maximize2,Minimize2,Moon,ScanLine,StopCircle,Sun,Users,X } from "lucide-react";
import { useEffect,useRef,useState } from "react";
import GuwahatiMap,{ type MapPoint } from "./GuwahatiMap";
import MapFallbackUI from "./MapFallbackUI";

interface WaitingStudent {
  id: string;
  student_uid: string;
  student_name: string;
  student_profile_photo?: string | null;
  bus_id: string;
  stop_lat?: number;
  stop_lng?: number;
  accuracy: number;
  stop_name?: string;
  message?: string;
  status: "waiting" | "acknowledged" | "boarded" | "raised";
  created_at: string;
  distance?: number;
  queue_number?: number;
}

interface GuwahatiDriverMapProps {
  driverLocation: { lat: number; lng: number; accuracy: number; heading?: number } | null;
  waitingStudents: WaitingStudent[];
  tripActive: boolean;
  busNumber?: string;
  routeName?: string;
  speed?: number;
  accuracy?: number;
  onAcknowledgeStudent?: (studentId: string) => void;
  onMarkBoarded?: (studentId: string) => void;
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
  showStatsOnMobile?: boolean; // legacy
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
  primaryActionColor?: "red" | "blue" | "green";
  onQrScan?: () => void;
  onSwitchToCockpit?: () => void;
}

export default function GuwahatiDriverMap({
  driverLocation,
  waitingStudents = [],
  tripActive,
  busNumber,
  routeName,
  speed,
  accuracy,
  isFullScreen = false,
  onToggleFullScreen,
  primaryActionLabel,
  onPrimaryAction,
  primaryActionColor = "red",
  onQrScan,
  onSwitchToCockpit,
  onAcknowledgeStudent,
  onMarkBoarded,
}: GuwahatiDriverMapProps) {
  const [fatal, setFatal] = useState(false);
  const [fatalMsg, setFatalMsg] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [mapTheme, setMapTheme] = useState<"light" | "dark">("dark");
  const { theme: globalTheme } = useTheme();

  const mapRef = useRef<any>(null);

  const [etaTimer, setEtaTimer] = useState(15);

  // Calculate ETA to University based on Haversine and current speed
  useEffect(() => {
    if (!driverLocation) return;

    const calculateEta = () => {
      const ADTU_COORDS = { lat: 26.2019, lng: 91.8615 };
      const R = 6371; // km
      const dLat = (ADTU_COORDS.lat - driverLocation.lat) * Math.PI / 180;
      const dLng = (ADTU_COORDS.lng - driverLocation.lng) * Math.PI / 180;
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(driverLocation.lat * Math.PI / 180) *
        Math.cos(ADTU_COORDS.lat * Math.PI / 180) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      const distanceKm = R * c;

      // Speed is standardized in km/h across the system
      const currentSpeedKmH = (speed && speed > 1.5) ? speed : 18;
      const minutes = (distanceKm / Math.max(currentSpeedKmH, 12)) * 60; // 12km/h floor
      setEtaTimer(Math.max(1, Math.round(minutes)));
    };

    calculateEta();
    const int = setInterval(calculateEta, 15000);
    return () => clearInterval(int);
  }, [driverLocation?.lat, driverLocation?.lng, speed]);

  const handleToggleTheme = () => setMapTheme(prev => prev === "dark" ? "light" : "dark");

  // Reset fatal state when trip state changes to ensure fresh map mount
  useEffect(() => {
    if (!tripActive && fatal) {
      setFatal(false);
      setFatalMsg(null);
    }
  }, [tripActive, fatal]);

  const points: MapPoint[] = (() => {
    const list: MapPoint[] = [];
    waitingStudents.forEach((s) => {
      if (s.stop_lat && s.stop_lng) {
        list.push({
          id: `student-${s.id}`,
          lat: s.stop_lat,
          lng: s.stop_lng,
          kind: "waiting",
          label: s.student_name,
          emphasis: s.status === "acknowledged" ? "secondary" : "primary",
        });
      }
    });
    return list;
  })();

  const handleFatal = (msg: string) => {
    setFatal(true);
    setFatalMsg(msg);
  };



  // Ensure the driver map is NEVER shown if the trip is not started yet
  if (!tripActive) {
    return (
      <div className="dark w-full h-full min-h-[420px] bg-[#0a0f1e] rounded-3xl flex items-center justify-center relative overflow-hidden border border-white/5">
        <div className="text-center p-8 relative z-10 max-w-md mx-auto">
          <div className="w-16 h-16 mx-auto mb-5 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
            <MapPin className="w-8 h-8 text-amber-500" />
          </div>

          <h3 className="text-2xl font-black text-white mb-2 tracking-tight">
            Trip Not Started
          </h3>
          <p className="text-slate-400 text-sm font-medium leading-relaxed mb-2">
            The driver live map and GPS navigation will activate as soon as you start your trip.
          </p>

          <div className="mt-4 flex items-center justify-center gap-2 px-3.5 py-1.5 rounded-full bg-white/5 border border-white/10 w-fit mx-auto">
            <div className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              {busNumber ? `Assigned to Bus ${busNumber}` : "Trip Inactive"}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Fatal error fallback
  if (fatal) {
    return (
      <div className="dark relative w-full h-full min-h-[400px] rounded-3xl overflow-hidden bg-slate-950">
        <MapFallbackUI onRetry={() => window.location.reload()} message={fatalMsg ?? undefined} />
      </div>
    );
  }

  return (
    <div className="dark relative w-full h-full min-h-[420px] flex-1 rounded-3xl overflow-hidden shadow-2xl bg-slate-900 border border-white/5 flex flex-col">

      {/* Map is positioned absolute so UI overlays float on top perfectly */}
      <div className="absolute inset-0 z-0">
        <GuwahatiMap
          ref={mapRef}
          theme={mapTheme}

          busPosition={(driverLocation && (driverLocation.lat !== 0 || driverLocation.lng !== 0)) ? {
            lat: driverLocation.lat,
            lng: driverLocation.lng,
            heading: driverLocation.heading,
            speed: speed,
            accuracy: accuracy ?? driverLocation.accuracy,
          } : null}
          primaryKind="driver"
          points={points}
          restrictToGuwahati={true}
          onFatalError={handleFatal}
          followBus={tripActive}
          className="w-full h-full !rounded-none"
        />
      </div>

      {isFullScreen ? (
        <>
          {/* Full Screen mode driver UI */}
          <div className="absolute top-4 left-4 right-4 z-20 flex justify-between items-start pointer-events-none gap-3">
            {/* Left: Bus Details Card styled to match Driver Dashboard Theme */}
            <div className="pointer-events-auto flex-1 bg-[#0c101d]/90 backdrop-blur-2xl rounded-2xl sm:rounded-3xl p-4 shadow-2xl border border-white/10 flex flex-col justify-between transition-all relative overflow-hidden">
              <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-500 via-cyan-400 to-indigo-500" />
              <div className="border-b border-white/10 pb-2.5 flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-blue-400 mb-0.5">Vehicle Asset</p>
                  <p className="text-lg sm:text-2xl font-black text-white truncate uppercase tracking-tight">
                    {busNumber || "AS-01-XXXX"}
                  </p>
                </div>
                {onSwitchToCockpit && (
                  <button
                    onClick={onSwitchToCockpit}
                    className="px-3 py-1.5 rounded-xl bg-blue-600/20 border border-blue-500/30 hover:bg-blue-600/40 text-blue-300 hover:text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm active:scale-95"
                    title="Switch to Driver Cockpit HUD"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Cockpit HUD</span>
                    <span className="sm:hidden">HUD</span>
                  </button>
                )}
              </div>

              <div className="flex gap-2.5 mt-2.5">
                <div className="flex-1 bg-white/[0.03] p-2.5 rounded-xl border border-white/5 flex flex-col justify-center min-w-0">
                  <p className="text-[9px] font-black uppercase text-slate-400 mb-0.5">Corridor</p>
                  <p className="text-xs sm:text-[13px] font-black text-slate-100 truncate">
                    {routeName ? routeName.replace(/^route[_-]/i, 'Route-') : "Corridor"}
                  </p>
                </div>
                <div className="flex-1 bg-blue-500/10 p-2.5 rounded-xl border border-blue-500/20 flex flex-col justify-center min-w-0">
                  <p className="text-[9px] font-black uppercase text-blue-400 mb-0.5">Speed</p>
                  <p className="text-xs sm:text-[13px] font-black text-blue-300">
                    {speed && speed > 1.5 ? `${Math.round(speed)} km/h` : "0 km/h"}
                  </p>
                </div>
              </div>
            </div>

            {/* Right Buttons: Minimize, Notification/Queue, Scanner */}
            <div className="flex flex-col gap-2.5 pointer-events-auto">
              {onToggleFullScreen && (
                <button title="Toggle View Size" onClick={onToggleFullScreen} className="w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-slate-200">
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
              <button title="Waiting Students" onClick={() => setPanelOpen(true)} className="w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all relative text-slate-200 group">
                <Bell className="w-4 h-4 group-hover:animate-swing" />
                {waitingStudents.length > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-5 w-5 bg-emerald-500 text-white rounded-full text-[10px] items-center justify-center font-black shadow-lg shadow-emerald-500/40 border border-[#0c101d]">
                    {waitingStudents.length}
                  </span>
                )}
              </button>
              {onQrScan && (
                <button title="Scan QR Pass" onClick={onQrScan} className="w-11 h-11 bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl shadow-xl flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-white border border-blue-400/30">
                  <ScanLine className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>

          <div className="absolute bottom-4 left-4 right-4 z-20 flex flex-col pointer-events-none">
            {/* Sub-bottom row: Recenter, Theme & Zoom */}
            <div className="flex justify-between items-end mb-3">
              <button onClick={handleToggleTheme} className="pointer-events-auto w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all outline-none">
                {mapTheme === "dark" ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-indigo-400" />}
              </button>
              <div className="flex items-center gap-2 pointer-events-auto">
                <button onClick={() => mapRef.current?.recenter()} title="Recenter Bus" className="w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-blue-400">
                  <MapPin className="w-4 h-4" />
                </button>
                <button onClick={() => mapRef.current?.zoomIn()} className="w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-slate-200 font-black text-lg">+</button>
                <button onClick={() => mapRef.current?.zoomOut()} className="w-11 h-11 bg-[#0c101d]/90 backdrop-blur-xl rounded-xl shadow-xl border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-slate-200 font-black text-lg">−</button>
              </div>
            </div>

            {/* Bottom Action Buttons: Scan Pass & End Trip */}
            <div className="pointer-events-auto w-full grid grid-cols-2 gap-3">
              {onQrScan && (
                <Button
                  onClick={onQrScan}
                  className="h-14 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-black text-base rounded-2xl shadow-lg shadow-blue-500/25 active:scale-95 transition-all border border-blue-400/30 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ScanLine className="w-5 h-5" />
                  <span>Scan Pass</span>
                </Button>
              )}
              {primaryActionLabel && (
                <Button
                  onClick={onPrimaryAction}
                  className={`h-14 font-black text-base rounded-2xl shadow-lg active:scale-95 transition-all border flex items-center justify-center gap-2 cursor-pointer ${
                    primaryActionColor === "red"
                      ? "bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white border-red-500/30 shadow-red-600/30"
                      : "bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 text-white"
                  } ${!onQrScan ? "col-span-2" : ""}`}
                >
                  <StopCircle className="w-5 h-5" />
                  <span>{primaryActionLabel}</span>
                </Button>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Small Screen mode driver UI */}
          <div className="absolute top-4 left-4 right-4 z-20 flex justify-between items-start pointer-events-none">
            <button onClick={handleToggleTheme} className="pointer-events-auto w-10 h-10 bg-[#0c101d]/90 backdrop-blur-md rounded-2xl shadow-lg border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all outline-none">
              {mapTheme === "dark" ? <Sun className="w-5 h-5 text-amber-400" /> : <Moon className="w-5 h-5 text-indigo-400" />}
            </button>
            <div className="flex items-center gap-2 pointer-events-auto">
              {onSwitchToCockpit && (
                <button
                  onClick={onSwitchToCockpit}
                  className="px-3 py-1.5 bg-[#0c101d]/90 backdrop-blur-md shadow-lg border border-blue-500/30 rounded-xl text-xs font-black text-blue-400 hover:text-white flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Cockpit</span>
                </button>
              )}
              <button title="Notifications" onClick={() => setPanelOpen(true)} className="w-10 h-10 bg-[#0c101d]/90 backdrop-blur-md rounded-2xl shadow-lg border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all relative text-slate-200 group">
                <Bell className="w-5 h-5 group-hover:animate-swing" />
                {waitingStudents.length > 0 && <span className="absolute -top-1 -right-1 flex h-5 w-5 bg-emerald-500 text-white rounded-full text-[10px] items-center justify-center font-black shadow-lg shadow-emerald-500/40 border border-[#0c101d]">{waitingStudents.length}</span>}
              </button>
              <div className="px-3 py-1.5 bg-[#0c101d]/90 backdrop-blur-md shadow-lg border border-white/10 rounded-xl text-xs font-black text-emerald-400 uppercase tracking-widest flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>{tripActive ? "Trip Active" : "Inactive"}</span>
              </div>
            </div>
          </div>

          <div className="absolute bottom-4 left-4 right-4 z-20 flex items-center justify-between gap-3 pointer-events-none">
            {primaryActionLabel && (
              <div className="pointer-events-auto flex items-center gap-2">
                {onQrScan && (
                  <Button
                    onClick={onQrScan}
                    className="rounded-2xl font-bold px-4 py-2.5 shadow-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white border border-blue-400/30"
                  >
                    <ScanLine className="w-4 h-4 mr-1.5" />
                    <span>Scan</span>
                  </Button>
                )}
                <Button
                  onClick={onPrimaryAction}
                  className={`rounded-2xl font-bold px-5 py-2.5 shadow-xl border ${
                    primaryActionColor === "red"
                      ? "bg-gradient-to-r from-red-600 to-rose-600 text-white border-red-500/30"
                      : "bg-blue-600 hover:bg-blue-700 text-white"
                  }`}
                >
                  {primaryActionLabel}
                </Button>
              </div>
            )}

            <div className="flex items-center gap-2 pointer-events-auto">
              <button onClick={() => mapRef.current?.recenter()} className="w-10 h-10 bg-[#0c101d]/90 backdrop-blur-md rounded-2xl shadow-lg border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-blue-400">
                <MapPin className="w-4 h-4" />
              </button>
              {onToggleFullScreen && (
                <button onClick={onToggleFullScreen} className="w-10 h-10 bg-[#0c101d]/90 backdrop-blur-md rounded-2xl shadow-lg border border-white/10 flex items-center justify-center hover:scale-105 active:scale-95 transition-all text-slate-200">
                  <Maximize2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Student Panel Overlay (Both Small & Full Screen Mode) */}
      {panelOpen && (
        <div
          role="presentation"
          className="absolute inset-0 bg-slate-950/60 z-[100] backdrop-blur-sm transition-all duration-300"
          onClick={() => setPanelOpen(false)}
        >
          <div
            className="absolute bottom-0 left-0 right-0 z-[101] bg-white dark:bg-slate-900 rounded-t-[2.5rem] shadow-2xl border-t border-white/5 p-8 transition-transform duration-500 ease-out"
            style={{ maxHeight: "70vh" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-8">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 flex items-center justify-center">
                  <Users className="w-5 h-5 text-emerald-500" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-slate-900 dark:text-white uppercase tracking-tight">Active Queue</h3>
                  <p className="text-xs text-slate-500 font-bold uppercase tracking-widest">{waitingStudents.length} Students Pending</p>
                </div>
              </div>
              <button
                onClick={() => setPanelOpen(false)}
                className="w-10 h-10 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center hover:scale-110 active:scale-90 transition-all text-slate-500 outline-none"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto max-h-[45vh] pb-10 custom-scrollbar pr-2">
              {waitingStudents.length === 0 ? (
                <div className="text-center py-20 opacity-30 select-none">
                  <Users className="w-16 h-16 mx-auto mb-4" />
                  <p className="font-bold">No students waiting</p>
                </div>
              ) : (
                waitingStudents.map((student) => (
                  <div key={student.id} className="group flex items-center gap-4 p-5 bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-3xl border border-black/5 dark:border-white/5 transition-all">
                    <div className="flex-1">
                      <p className="font-black text-slate-900 dark:text-white">{student.student_name}</p>
                      <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">{student.stop_name || 'Current Location'}</p>
                    </div>
                    <Button
                      onClick={() => {
                        if (student.status === "acknowledged") {
                          onMarkBoarded?.(student.id);
                        } else {
                          onAcknowledgeStudent?.(student.id);
                        }
                      }}
                      className={`rounded-xl px-6 font-bold shadow-lg transition-all active:scale-90 ${student.status === "acknowledged"
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                        : "bg-blue-600 hover:bg-blue-700 text-white"
                        }`}
                    >
                      {student.status === "acknowledged" ? "Mark Boarded" : "Acknowledge"}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
