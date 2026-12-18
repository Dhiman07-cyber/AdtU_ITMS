"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableRowLoader } from "@/components/LoadingSpinner";
import { useAuth } from "@/contexts/auth-context";
import { useWaitingFlags } from "@/hooks/useWaitingFlags";
import { cachedFetch, getDriverById as getDriverByUid, getStudentsByBusId } from "@/lib/dataService";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import {
  CheckCircle,
  ChevronRight,
  Filter,
  Flag,
  Mail,
  MapPin,
  Phone,
  Search,
  User,
  Users,
  X
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

// Custom Image component with fallback
const StudentImage = ({
  src,
  alt,
  size = 48,
  className = ""
}: {
  src?: string;
  alt: string;
  size?: number;
  className?: string;
}) => {
  const sanitizeOptionalImage = (value: string | undefined) => value ? safeImageSrc(value) : undefined;
  const [imgSrc, setImgSrc] = useState(sanitizeOptionalImage(src));
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setImgSrc(sanitizeOptionalImage(src));
    setHasError(false);
  }, [src]);

  const processImageUrl = (url: string | undefined) => {
    if (!url) return url;
    const trimmedUrl = url.trim();

    if (trimmedUrl.startsWith('http')) {
      const safeUrl = safeImageSrc(trimmedUrl);
      if (safeUrl.includes('cloudinary.com')) {
        const separator = safeUrl.includes('?') ? '&' : '?';
        return `${safeUrl}${separator}q_auto,f_auto`;
      }
      return safeUrl;
    }

    if (trimmedUrl.startsWith('/')) {
      const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
      if (cloudName) {
        return safeImageSrc(`https://res.cloudinary.com/${cloudName}/image/upload/q_auto,f_auto${trimmedUrl}`);
      }
    }

    if (/^[A-Za-z0-9_-]{1,200}$/.test(trimmedUrl)) {
      const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
      if (cloudName) {
        return safeImageSrc(`https://res.cloudinary.com/${cloudName}/image/upload/q_auto,f_auto/${trimmedUrl}`);
      }
    }

    return sanitizeOptionalImage(trimmedUrl);
  };

  const processedSrc = processImageUrl(imgSrc);

  if (!processedSrc || hasError) {
    return (
      <div
        className={`rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center border border-blue-200 dark:border-blue-800 ${className}`}
        style={{ width: size, height: size }}
      >
        <User className="text-blue-600 dark:text-blue-400" style={{ width: size * 0.5, height: size * 0.5 }} />
      </div>
    );
  }

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <Image
        src={processedSrc}
        alt={alt}
        fill
        sizes="56px"
        quality={80}
        unoptimized={false}
        className={`rounded-full object-cover ${className}`}
        onError={() => setHasError(true)}
      />
    </div>
  );
};

export default function DriverStudentsPage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const [driverData, setDriverData] = useState<any>(() => userData ? {
    uid: userData.uid,
    fullName: userData.name || 'Driver',
    busId: (userData as any).busId || (userData as any).bus_id || null,
  } : null);
  const [students, setStudents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [acknowledging, setAcknowledging] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [shiftFilter, setShiftFilter] = useState<string>("all");

  const getWaitingFlagToken = async () => {
    if (!currentUser) return null;
    return currentUser.getIdToken();
  };
  const { flags: waitingFlags } = useWaitingFlags(driverData?.busId || '', getWaitingFlagToken);

  useEffect(() => {
    const fetchData = async () => {
      if (!currentUser?.uid) return;

      try {
        const manifestData = await cachedFetch(
          `driver_students_${currentUser.uid}`,
          async () => {
            const token = await currentUser.getIdToken();
            const manifestRes = await fetch('/api/driver/students', {
              headers: { 'Authorization': `Bearer ${token}` }
            }).catch(() => null);
            if (manifestRes && manifestRes.ok) {
              return await manifestRes.json();
            }
            return null;
          },
          24 * 60 * 60 * 1000
        );

        let driver: any = null;
        let busStudents: any[] = [];

        if (manifestData) {
          const resolvedBusId = manifestData.busId || null;
          driver = {
            uid: currentUser.uid,
            fullName: userData?.name || 'Driver',
            busId: resolvedBusId,
            routeId: manifestData.routeId || null,
            isReliefPool: manifestData.isReliefPool ?? !resolvedBusId,
            isLiveTrip: manifestData.isLiveTrip ?? false,
            activeShift: manifestData.shift || null,
          };
          busStudents = manifestData.students || [];
        } else {
          driver = await getDriverByUid(currentUser.uid).catch(() => null);
          const resolvedBusId = driver?.busId || null;
          driver = {
            ...(driver || { uid: currentUser.uid, fullName: userData?.name || 'Driver' }),
            busId: resolvedBusId,
            isReliefPool: !resolvedBusId,
            isLiveTrip: false,
            activeShift: null,
          };
          busStudents = resolvedBusId ? await getStudentsByBusId(resolvedBusId).catch(() => []) : [];
        }

        startTransition(() => {
          setDriverData(driver);
          setStudents(busStudents);
        });
      } catch (err) {
        console.error("Error fetching data:", err);
        setError("Failed to load data");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [currentUser, userData]);

  useEffect(() => {
    if (userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  const acknowledgeWaitingFlag = async (flagId: string) => {
    if (!currentUser) return;

    setAcknowledging(flagId);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/driver/ack-flag', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ flagId })
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        console.error('Failed to acknowledge waiting flag:', result.error || result);
      }
    } catch (err) {
      console.error('Error acknowledging waiting flag:', err);
    } finally {
      setAcknowledging(null);
    }
  };

  const filteredStudents = students.filter(student => {
    const matchesSearch =
      !searchTerm ||
      (student.fullName && student.fullName.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (student.name && student.name.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (student.enrollmentId && student.enrollmentId.toLowerCase().includes(searchTerm.toLowerCase()));

    const matchesShift = shiftFilter === "all" ||
      (student.shift && student.shift.toLowerCase().includes(shiftFilter.toLowerCase())) ||
      (student.assignedShift && student.assignedShift.toLowerCase().includes(shiftFilter.toLowerCase())) ||
      (student.busShift && student.busShift.toLowerCase().includes(shiftFilter.toLowerCase()));

    return matchesSearch && matchesShift;
  });

  const morningCount = students.filter(s => {
    const shift = (s.shift || s.assignedShift || s.busShift || '').toLowerCase();
    return shift.includes('morning') || shift === 'both';
  }).length;

  const eveningCount = students.filter(s => {
    const shift = (s.shift || s.assignedShift || s.busShift || '').toLowerCase();
    return shift.includes('evening') || shift === 'both';
  }).length;

  if (loading && !driverData && students.length === 0) {
    return (
      <div className="flex-1 pb-24 max-w-4xl mx-auto px-4 pt-4 sm:pt-6 space-y-4 animate-pulse">
        <div className="h-10 bg-gray-200 dark:bg-white/5 rounded-2xl" />
        <div className="h-8 w-48 bg-gray-200 dark:bg-white/5 rounded-xl" />
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-gray-200 dark:bg-white/5 border border-gray-100 dark:border-white/5" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 pb-24 md:pb-12 min-h-screen bg-gray-50/50 dark:bg-[#090a0f]">
      <div className="max-w-4xl mx-auto px-4 pt-4 sm:pt-6 space-y-4">

        {/* Waiting Flags Alert (if any active) */}
        {waitingFlags.length > 0 && (
          <div className="rounded-2xl border border-amber-200 dark:border-amber-900/40 bg-amber-50/70 dark:bg-amber-950/20 p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-xl bg-amber-500 text-white">
                  <Flag className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-amber-900 dark:text-amber-200">Students Waiting at Stop</h2>
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    {waitingFlags.length} student{waitingFlags.length > 1 ? 's' : ''} signaled waiting
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-amber-500 text-white">
                {waitingFlags.length}
              </span>
            </div>

            <div className="space-y-2">
              {waitingFlags.map((flag: any) => {
                const student = students.find(s => s.uid === flag.studentUid);
                return (
                  <div
                    key={flag.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-white/90 dark:bg-white/[0.04] border border-amber-100 dark:border-amber-900/20"
                  >
                    <div className="min-w-0 flex-1 pr-3">
                      <p className="text-sm font-bold text-gray-900 dark:text-white truncate">
                        {student?.fullName || student?.name || 'Student Waiting'}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 mt-0.5">
                        <MapPin className="h-3 w-3 text-amber-500 shrink-0" />
                        <span className="truncate">{flag.stopName || student?.pickupStop || 'Assigned Stop'}</span>
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs font-semibold h-8 rounded-xl border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/30 shrink-0"
                      disabled={acknowledging === flag.id}
                      onClick={() => acknowledgeWaitingFlag(flag.id)}
                    >
                      {acknowledging === flag.id ? 'Saving...' : 'Acknowledge'}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Compact Search Bar & Theme-Aware Shift Filter Dropdown */}
        <div className="flex items-center justify-between gap-2.5 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-xs sm:max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
            <Input
              placeholder="Search name or ID..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9 pr-8 h-10 rounded-xl border-gray-200/80 dark:border-white/10 bg-white/80 dark:bg-[#12141c]/80 backdrop-blur-md text-sm shadow-sm"
            />
            {searchTerm && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchTerm("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Select value={shiftFilter} onValueChange={setShiftFilter}>
              <SelectTrigger
                aria-label="Filter by shift"
                className="w-[155px] sm:w-[175px] h-10 rounded-xl border-gray-200/80 dark:border-white/10 bg-white/80 dark:bg-[#12141c]/80 backdrop-blur-md text-xs sm:text-sm font-medium text-gray-800 dark:text-gray-100 shadow-sm"
              >
                <div className="flex items-center gap-1.5 truncate">
                  <Filter className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <SelectValue placeholder="All Shifts" />
                </div>
              </SelectTrigger>
              <SelectContent className="rounded-xl border-gray-200 dark:border-white/10 bg-white dark:bg-[#12141c] text-gray-900 dark:text-gray-100 shadow-xl">
                <SelectItem value="all" className="text-xs sm:text-sm cursor-pointer">
                  All Shifts ({students.length})
                </SelectItem>
                <SelectItem value="morning" className="text-xs sm:text-sm cursor-pointer">
                  Morning ({morningCount})
                </SelectItem>
                <SelectItem value="evening" className="text-xs sm:text-sm cursor-pointer">
                  Evening ({eveningCount})
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Student Cards - Directly on Page, One-by-One Full Width */}
        <div className="space-y-3 pt-1">
          {loading ? (
            <TableRowLoader rows={6} />
          ) : filteredStudents.length === 0 ? (
            <div className="rounded-2xl border border-gray-200/60 dark:border-white/10 bg-white/70 dark:bg-[#12141c]/80 backdrop-blur-md p-10 text-center">
              <Users className="h-12 w-12 text-gray-400 dark:text-gray-600 mx-auto mb-3 opacity-60" />
              <h3 className="text-base font-bold text-gray-900 dark:text-white">No Students Found</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-sm mx-auto">
                {searchTerm || shiftFilter !== 'all'
                  ? 'No students match your filter criteria.'
                  : 'No students are currently assigned to this bus route.'}
              </p>
            </div>
          ) : (
            filteredStudents.map((student) => (
              <div
                key={student.uid}
                style={{ contentVisibility: 'auto', containIntrinsicSize: '0 80px' }}
                className="w-full rounded-2xl border border-gray-200/60 dark:border-white/10 bg-white/70 dark:bg-[#12141c]/80 backdrop-blur-md p-3.5 sm:p-4 hover:border-blue-500/30 transition-all cursor-pointer flex items-center justify-between gap-3 shadow-sm"
                onClick={() => router.push(`/driver/students/${encodeURIComponent(student.uid || student.id)}`)}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <StudentImage
                    src={student.profilePhotoUrl || student.profilePicture || student.photoUrl}
                    alt={student.fullName || student.name || "Student"}
                    size={46}
                    className="rounded-full border border-gray-200/80 dark:border-white/10"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-bold text-sm sm:text-base text-gray-900 dark:text-white truncate">
                        {student.fullName || student.name || "Student"}
                      </h3>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 shrink-0">
                        {student.shift || student.assignedShift || "Morning"}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 font-medium truncate mt-0.5">
                      ID: {student.enrollmentId || student.studentId || "N/A"}
                    </p>
                  </div>
                </div>

                <ChevronRight className="h-5 w-5 text-gray-400 dark:text-gray-500 shrink-0" />
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
