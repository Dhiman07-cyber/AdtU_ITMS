"use client";

import StudentQRDisplay from "@/components/bus-pass/StudentQRDisplay";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card,CardContent,CardHeader } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { authApiFetch } from '@/lib/secure-api-client';
import { motion } from "motion/react";
import {
	Activity,
	AlertCircle,
	ArrowRight,
	Bell,
	BookOpen,
	Bus,
	Calendar,
	Clock,
	CreditCard,
	GraduationCap,
	Info,
	MapPin,
	Monitor,
	Navigation,
	QrCode,
	RefreshCcw,
	ShieldCheck,
	Star,
	Timer,
	User,
	Users
} from "lucide-react";
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from 'react';
// SPARK PLAN SAFETY: Migrated to usePaginatedCollection

// In-memory 60s TTL cache to prevent redundant re-fetching and eliminate loading flicker during tab switching
interface CachedStudentDashboard {
  data: any;
  timestamp: number;
}
let cachedStudentDashboard: CachedStudentDashboard | null = null;
const CACHE_TTL_MS = 60_000;

export default function StudentDashboard() {
  const { userData, currentUser } = useAuth();
  const router = useRouter();
  const [showQRModal, setShowQRModal] = useState(false);

  const isCacheFresh = Boolean(
    cachedStudentDashboard && (Date.now() - cachedStudentDashboard.timestamp < CACHE_TTL_MS)
  );

  const [studentData, setStudentData] = useState<any>(() => cachedStudentDashboard?.data?.student ?? null);
  const [busData, setBusData] = useState<any>(() => cachedStudentDashboard?.data?.bus ?? null);
  const [routeData, setRouteData] = useState<any>(() => cachedStudentDashboard?.data?.route ?? null);
  const [driverData, setDriverData] = useState<any>(() => cachedStudentDashboard?.data?.driver ?? null);
  const [loading, setLoading] = useState(!isCacheFresh);
  const [tripActive, setTripActive] = useState<boolean>(() => cachedStudentDashboard?.data?.tripActive ?? false);
  const [daysUntilExpiry, setDaysUntilExpiry] = useState<number | null>(() => {
    if (cachedStudentDashboard?.data?.student?.validUntil) {
      const v = cachedStudentDashboard.data.student.validUntil;
      const expiryDate = v.seconds ? new Date(v.seconds * 1000) : new Date(v);
      return Math.ceil((expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    }
    return null;
  });

  // CONSOLIDATED DATA FETCH WITH TTL CACHE
  useEffect(() => {
    if (!currentUser?.uid) return;

    const isFresh = cachedStudentDashboard && (Date.now() - cachedStudentDashboard.timestamp < CACHE_TTL_MS);
    if (isFresh) {
      // Data is already fresh in memory, no need to hit DB or trigger loading skeleton
      return;
    }

    const fetchDashboardData = async () => {
      try {
        const { authApiFetch } = await import('@/lib/secure-api-client');
        const response = await authApiFetch(currentUser, '/api/student/dashboard-data');
        
        if (response.ok) {
          const result = await response.json();
          cachedStudentDashboard = {
            data: result,
            timestamp: Date.now()
          };

          startTransition(() => {
            setStudentData(result.student);
            setBusData(result.bus);
            setRouteData(result.route);
            setDriverData(result.driver);
            setTripActive(result.tripActive);

            // Calculate expiry if present
            if (result.student?.validUntil) {
              const expiryDate = result.student.validUntil.seconds 
                ? new Date(result.student.validUntil.seconds * 1000)
                : new Date(result.student.validUntil);
              const diffDays = Math.ceil((expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
              setDaysUntilExpiry(diffDays);
            }
          });
        }
      } catch (error) {
        console.error('Error fetching dashboard data:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDashboardData();
  }, [currentUser]);

  // Automatic Payment Recovery Trigger (Phase 4)
  useEffect(() => {
    if (!currentUser || !studentData) return;

    const isOnlinePayment = studentData?.paymentInfo?.paymentMode?.toLowerCase() === 'online' ||
                            studentData?.paymentMode?.toLowerCase() === 'online';
    const isPending = studentData?.status === 'pending' || studentData?.status === 'submitted' || !studentData?.status;

    if (isOnlinePayment && isPending) {
      console.log('🔄 Triggering automatic online payment recovery from dashboard...');
      authApiFetch(currentUser, '/api/payment/recover')
      .then(res => res.json())
      .then(data => {
        const { status } = data;
        if (status === 'success' || status === 'already_processed') {
          console.log('✅ Payment recovered successfully! Refreshing dashboard...');
          window.location.reload();
        } else if (status === 'processing' || status === 'verification_pending') {
          // Silent — student can go to renew page for details
          console.log(`[Dashboard Recovery] status=${status} — silent, recovery ongoing`);
        } else {
          // failed / not_found — do nothing, don't alarm the student
          console.log(`[Dashboard Recovery] status=${status} — no action needed`);
        }
      })
      .catch(err => {
        console.error('❌ Payment recovery check failed:', err);
      });
    }
  }, [currentUser, studentData]);

  // REALTIME SUBSCRIPTIONS — WebSocket primary + 5s active trip check fallback
  useEffect(() => {
    const busId = studentData?.bus_id || studentData?.busId || busData?.id || busData?.busId || busData?.bus_id;
    if (!busId || !currentUser) return;

    let wsClient: WebSocketClient | null = null;
    let isCancelled = false;
    let inFlight = false;
    let lastCheckTime = 0;

    const checkActiveTrip = async () => {
      if (inFlight || isCancelled) return;
      const now = Date.now();
      if (now - lastCheckTime < 2500) return;
      lastCheckTime = now;
      inFlight = true;
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch(`/api/student/trip-status?busId=${encodeURIComponent(busId)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (response.ok) {
          const result = await response.json();
          if (!isCancelled) {
            setTripActive(result.tripActive);
          }
        }
      } catch (err) {
        if (!isCancelled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
          console.warn('Non-fatal error checking active trip on dashboard:', (err as Error)?.message || err);
        }
      } finally {
        inFlight = false;
      }
    };

    // Run active trip check immediately
    checkActiveTrip();

    // Passive 30s background safety check — runs ONLY when WS is disconnected
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (!wsClient || !wsClient.isConnected()) {
          checkActiveTrip();
        }
      }
    }, 30000);

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (!wsClient || !wsClient.isConnected()) {
          checkActiveTrip();
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    const init = async () => {
      try {
        const token = await currentUser.getIdToken();
        const url = getClientWsUrl();
        wsClient = new WebSocketClient({ url, token });
        wsClient.setPresence({ busId });
        wsClient.connect();

        wsClient.onStatus((status) => {
          if (status === 'disconnected' || status === 'error') {
            checkActiveTrip();
          }
        });

        wsClient.subscribe(`trip-status-${busId}`, (payload: any) => {
          const data = payload.payload || payload;
          const eventType = data.event || payload.event;
          if (eventType === 'trip_started' || data.status === 'active') {
            setTripActive(true);
          } else if (eventType === 'trip_ended' || data.status === 'ended') {
            setTripActive(false);
          }
        });
      } catch (err) {
        console.warn('Dashboard WS init failed:', err);
      }
    };

    init();

    return () => {
      isCancelled = true;
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      wsClient?.disconnect();
    };
  }, [studentData?.bus_id, studentData?.busId, busData?.id, busData?.busId, busData?.bus_id, currentUser]);


  useEffect(() => {
    if (userData && userData.role !== "student") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  // Note: Expiration checking is handled by AuthContext's isExpired state
  // No need for additional blocking logic here as it's already handled in StudentAuthWrapper



  // Extract key information with better fallbacks
  const hasPayment = studentData?.paymentInfo?.amountPaid > 0 || studentData?.amountPaid > 0;
  const paymentAmount = studentData?.paymentInfo?.amountPaid || studentData?.amountPaid || 0;
  const paymentVerified = studentData?.paymentInfo?.paymentVerified || studentData?.paymentVerified;
  // If student is approved (status === 'active'), payment should be considered approved
  const isPaymentApproved = paymentVerified || (studentData?.status === 'active' && hasPayment);
  const validUntil = studentData?.validUntil ? new Date(studentData.validUntil) : null;
  // Display-only hint for the renewal banner. NOT used for transport gating.
  const isExpired = validUntil ? validUntil < new Date() : false;
  // FIX 19: Prioritize active student profile or assigned bus for dashboard view
  const isActiveApproved = studentData?.status === 'active' || !!studentData?.busId || !!studentData?.bus_id;
  const transportEntitled = isActiveApproved || getTransportEntitlement(studentData ?? userData).entitled;
  const rawStudentName = studentData?.fullName || studentData?.name || userData?.name || 'Student';
  const studentName = rawStudentName;
  const studentFirstName = rawStudentName.trim().split(/\s+/)[0];
  const studentShift = studentData?.shift || 'Not Set';

  // Get session years properly
  const sessionStartYear = studentData?.sessionStartYear || studentData?.sessionHistory?.[0]?.start;
  const sessionEndYear = studentData?.sessionEndYear || studentData?.sessionHistory?.[0]?.end;

  return (
    <>
      <div className="w-full max-w-full min-w-0 flex-1 flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-x-hidden transition-colors duration-200">
        {/* Animated Background Elements */}
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-20 left-10 w-72 h-72 bg-rose-400/15 dark:bg-blue-400/10 rounded-full blur-3xl animate-blob" />
          <div className="absolute top-40 right-10 w-72 h-72 bg-amber-400/15 dark:bg-purple-400/10 rounded-full blur-3xl animate-blob animation-delay-2000" />
          <div className="absolute bottom-20 left-1/3 w-72 h-72 bg-orange-400/15 dark:bg-cyan-400/10 rounded-full blur-3xl animate-blob animation-delay-4000" />
        </div>

        <div className="w-full max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-16 sm:pt-20 pb-12 sm:pb-16 lg:pb-24 space-y-4 sm:space-y-6 relative z-10 min-w-0">

          {/* Premium Header Section with Enhanced Gradient & Glass Morphism */}
          <div className="w-full min-w-0 relative overflow-hidden rounded-2xl md:rounded-3xl bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-purple-600 dark:via-blue-600 dark:to-cyan-600 p-[1px] md:p-[2px] animate-fade-in shadow-xl md:shadow-2xl">
            <div className="absolute inset-0 bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-purple-600 dark:via-blue-600 dark:to-cyan-600 opacity-20 blur-2xl animate-pulse" />
            <div className="relative bg-white/85 dark:bg-gray-900/98 backdrop-blur-2xl rounded-2xl md:rounded-3xl p-3.5 sm:p-6 md:p-8 min-w-0 border border-rose-100/60 dark:border-transparent overflow-hidden">
              {/* Subtle Campus Theme Background for Light Mode */}
              <div className="absolute right-0 top-0 w-72 sm:w-96 md:w-[480px] h-full pointer-events-none opacity-30 dark:hidden overflow-hidden [mask-image:linear-gradient(to_left,rgba(0,0,0,1)_0%,rgba(0,0,0,0.6)_45%,transparent_100%)]">
                <Image
                  src="/bg/theme-bg.png"
                  alt="Campus Theme"
                  fill
                  sizes="(max-width: 640px) 288px, (max-width: 768px) 384px, 480px"
                  className="object-cover object-right"
                  priority
                />
              </div>

              <div className="relative z-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 md:gap-6 min-w-0">
                <div className="space-y-3 md:space-y-4 w-full lg:w-auto">
                  <div className="flex items-start gap-3 md:gap-4">
                    <div className="relative p-2 md:p-3 rounded-xl md:rounded-2xl bg-gradient-to-br from-rose-500 to-red-600 dark:from-purple-500 dark:via-blue-600 dark:to-cyan-500 shadow-lg shadow-rose-500/20 dark:shadow-cyan-500/40 flex-shrink-0 mt-1 md:mt-0">
                      <div className="hidden dark:block absolute inset-0 bg-gradient-to-br from-purple-500 via-blue-600 to-cyan-500 rounded-xl md:rounded-2xl blur-md opacity-50" />
                      <GraduationCap className="h-5 w-5 md:h-7 md:w-7 text-white relative z-10" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h1 className="text-xl md:text-3xl lg:text-4xl font-bold bg-gradient-to-r from-rose-950 to-amber-900 dark:from-white dark:to-gray-300 bg-clip-text text-transparent leading-tight break-words">
                        <span className="hidden md:inline">Welcome back, {studentFirstName}!</span>
                        <span className="inline md:hidden">Welcome {studentFirstName}!</span>
                      </h1>
                      <p className="text-xs md:text-sm text-slate-500 dark:text-gray-400 mt-1 font-medium">
                        {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                      </p>
                    </div>
                  </div>

                  {/* Status Badges with Enhanced Design - Compact Grid on Mobile */}
                  <div className="flex flex-wrap items-center gap-2 md:gap-3 pl-0 md:pl-[4.5rem]">
                    {loading && !studentData ? (
                      /* Status skeleton: never show a guessed status while the DB value is in flight */
                      <div
                        aria-hidden="true"
                        className="inline-flex items-center px-2.5 py-1 md:px-4 md:py-1.5 rounded-full bg-rose-100 dark:bg-gray-800 animate-pulse w-20 h-6 md:w-28 md:h-8"
                      />
                    ) : (
                      <Badge className={`px-2.5 py-1 md:px-4 md:py-1.5 text-xs md:text-sm font-semibold shadow-sm md:shadow-lg backdrop-blur-sm ${studentData?.status === 'active'
                        ? 'bg-gradient-to-r from-emerald-100 to-green-100 text-emerald-700 dark:from-green-900/40 dark:to-emerald-900/40 dark:text-green-400 border border-emerald-200 dark:border-green-800'
                        : studentData?.status === 'verified_upcoming'
                        ? 'bg-gradient-to-r from-rose-100 to-amber-100 text-rose-700 dark:from-indigo-900/40 dark:to-purple-900/40 dark:text-indigo-300 border border-rose-200 dark:border-indigo-800'
                        : studentData?.status === 'pending_seat_allocation'
                        ? 'bg-gradient-to-r from-amber-100 to-orange-100 text-amber-700 dark:from-amber-900/40 dark:to-orange-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                        : 'bg-gradient-to-r from-yellow-100 to-orange-100 text-yellow-700 dark:from-yellow-900/40 dark:to-orange-900/40 dark:text-yellow-400 border border-yellow-200 dark:border-yellow-800'
                        }`}>
                        <span className={`inline-block w-1.5 h-1.5 md:w-2 md:h-2 rounded-full mr-1.5 md:mr-2 ${studentData?.status === 'active' ? 'bg-emerald-500 animate-pulse' : studentData?.status === 'verified_upcoming' ? 'bg-rose-500 animate-pulse' : 'bg-yellow-500'
                          }`} />
                        {studentData?.status === 'active' ? 'Active' :
                          studentData?.status === 'verified_upcoming' ? 'Verified (Upcoming Session)' :
                          studentData?.status === 'pending_seat_allocation' ? 'Seat Queue Active' :
                          studentData?.status === 'soft_blocked' ? 'Service Expired (Restricted)' :
                          studentData?.status || '—'}
                      </Badge>
                    )}
                    {studentData?.semester && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-4 md:py-1.5 text-xs md:text-sm bg-rose-50/70 dark:bg-gray-800/60 backdrop-blur-sm border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-sm">
                        <BookOpen className="h-3 w-3 mr-1 md:mr-1.5 text-rose-500 dark:text-gray-300" />
                        {studentData.semester}
                      </Badge>
                    )}
                    {studentData?.shift && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-4 md:py-1.5 text-xs md:text-sm bg-rose-50/70 dark:bg-gray-800/60 backdrop-blur-sm border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-sm">
                        <Clock className="h-3 w-3 mr-1 md:mr-1.5 text-amber-500 dark:text-gray-300" />
                        {studentData.shift.toString().replace(/\s*Shift\s*$/i, '')} Shift
                      </Badge>
                    )}
                  </div>
                </div>

                {/* Premium Action Buttons — Clean styling without glowing aura */}
                {transportEntitled ? (
                  <div className="grid grid-cols-2 sm:flex sm:flex-row gap-2.5 sm:gap-3 w-full lg:w-auto mt-2 lg:mt-0 min-w-0">
                    <Link href="/student/track-bus" className="w-full sm:w-auto min-w-0">
                      <Button className="w-full sm:w-auto group relative overflow-hidden bg-gradient-to-r from-rose-500 via-rose-600 to-rose-700 hover:from-rose-400 hover:to-rose-600 text-white font-semibold shadow-md shadow-rose-500/20 dark:bg-gradient-to-r dark:from-purple-500 dark:via-blue-600 dark:to-cyan-500 dark:hover:from-purple-600 dark:hover:via-blue-700 dark:hover:to-cyan-600 dark:shadow-none transform hover:-translate-y-0.5 transition-all duration-300 h-10 md:h-11 text-xs md:text-sm px-3 sm:px-4 rounded-xl cursor-pointer">
                        <span className="hidden dark:block absolute inset-0 bg-gradient-to-r from-white/0 via-white/30 to-white/0 translate-x-[-200%] group-hover:translate-x-[200%] transition-transform duration-700" />
                        <span className="relative flex items-center justify-center truncate">
                          <Navigation className="h-3.5 w-3.5 md:h-4 md:w-4 mr-1.5 md:mr-2 shrink-0" />
                          Track Bus
                        </span>
                      </Button>
                    </Link>
                    <Link href="/student/bus-pass" className="w-full sm:w-auto min-w-0">
                      <Button className="w-full sm:w-auto group relative overflow-hidden bg-white hover:bg-rose-50 text-rose-600 border border-rose-200/60 font-semibold shadow-md dark:bg-gradient-to-r dark:from-cyan-500 dark:via-teal-600 dark:to-emerald-500 dark:hover:from-cyan-600 dark:hover:via-teal-700 dark:hover:to-emerald-600 dark:text-white dark:border-transparent dark:shadow-none transform hover:-translate-y-0.5 transition-all duration-300 h-10 md:h-11 text-xs md:text-sm px-3 sm:px-4 rounded-xl cursor-pointer">
                        <span className="hidden dark:block absolute inset-0 bg-gradient-to-r from-white/0 via-white/30 to-white/0 translate-x-[-200%] group-hover:translate-x-[200%] transition-transform duration-700" />
                        <span className="relative flex items-center justify-center truncate">
                          <QrCode className="h-3.5 w-3.5 md:h-4 md:w-4 mr-1.5 md:mr-2 shrink-0" />
                          View Pass
                        </span>
                      </Button>
                    </Link>
                  </div>
                ) : studentData?.status === 'verified_upcoming' || studentData?.status === 'pending_seat_allocation' || studentData?.status === 'submitted' ? (
                  <Link href={`/apply/status/${studentData?.applicationId || studentData?.uid || ''}`} className="w-full lg:w-auto mt-2 lg:mt-0">
                    <Button className="w-full sm:w-auto group relative overflow-hidden bg-gradient-to-r from-rose-500 via-rose-600 to-red-600 hover:from-rose-600 hover:to-red-700 text-white font-semibold shadow-lg dark:from-indigo-500 dark:via-purple-600 dark:to-blue-600 dark:hover:from-indigo-600 dark:hover:via-purple-700 dark:hover:to-blue-700 transform hover:-translate-y-0.5 transition-all duration-300 h-10 md:h-11 text-xs md:text-sm rounded-xl">
                      <span className="relative flex items-center justify-center">
                        <Clock className="h-3.5 w-3.5 md:h-4 md:w-4 mr-1.5 md:mr-2" />
                        View Application Status
                      </span>
                    </Button>
                  </Link>
                ) : (
                  <Link href="/student/renew" className="w-full lg:w-auto mt-2 lg:mt-0">
                    <Button className="w-full sm:w-auto group relative overflow-hidden bg-gradient-to-r from-rose-500 via-red-500 to-amber-600 hover:from-rose-600 hover:to-amber-700 text-white font-semibold shadow-lg dark:from-amber-500 dark:via-orange-600 dark:to-red-500 dark:hover:from-amber-600 dark:hover:via-orange-700 dark:hover:to-red-600 transform hover:-translate-y-0.5 transition-all duration-300 h-10 md:h-11 text-xs md:text-sm rounded-xl">
                      <span className="relative flex items-center justify-center">
                        <RefreshCcw className="h-3.5 w-3.5 md:h-4 md:w-4 mr-1.5 md:mr-2" />
                        Renew Service
                      </span>
                    </Button>
                  </Link>
                )}
              </div>
            </div>
          </div>

          {/* Renewal Alert - Prominent for Expired or Expiring Soon */}
          {isExpired && (
            <div className="bg-gradient-to-r from-red-50 via-orange-50 to-red-50 dark:from-red-900/20 dark:via-orange-900/20 dark:to-red-900/20 border-2 border-red-400 dark:border-red-600 rounded-2xl p-6 shadow-xl">
              <div className="flex items-start gap-4">
                <div className="p-3 bg-red-500 rounded-xl shadow-lg">
                  <AlertCircle className="h-6 w-6 text-white" />
                </div>
                <div className="flex-1">
                  <h3 className="text-lg font-bold text-red-900 dark:text-red-200 mb-1">
                    Service Expired - Action Required
                  </h3>
                  <p className="text-sm font-medium text-red-800 dark:text-red-300 mb-2">
                    Your bus pass expired on {validUntil?.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                  </p>
                  <p className="text-sm text-red-700 dark:text-red-400 mb-4">
                    Renew now to restore access to Track Bus and other services. After you pay, your renewal is reviewed and approved by an administrator — access is restored once it&apos;s approved.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <Link href="/student/renew" className="flex-1">
                      <Button className="w-full bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-700 hover:to-orange-700 text-white font-semibold shadow-lg" size="lg">
                        <RefreshCcw className="mr-2 h-5 w-5" />
                        Renew Service Now
                        <ArrowRight className="ml-2 h-5 w-5" />
                      </Button>
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Warning for Services Expiring Soon (30 days or less) */}
          {!isExpired && daysUntilExpiry !== null && daysUntilExpiry > 0 && daysUntilExpiry <= 30 && (
            <div className={`rounded-2xl p-5 shadow-lg border-2 ${daysUntilExpiry <= 7
              ? 'bg-gradient-to-r from-red-50 via-orange-50 to-yellow-50 dark:from-red-900/20 dark:via-orange-900/20 dark:to-yellow-900/20 border-red-400 dark:border-red-600'
              : 'bg-gradient-to-r from-yellow-50 via-amber-50 to-orange-50 dark:from-yellow-900/20 dark:via-amber-900/20 dark:to-orange-900/20 border-yellow-400 dark:border-yellow-600'
              }`}>
              <div className="flex items-start gap-4">
                <div className={`p-3 rounded-xl shadow-lg ${daysUntilExpiry <= 7 ? 'bg-red-500' : 'bg-yellow-500'
                  }`}>
                  <Clock className="h-6 w-6 text-white" />
                </div>
                <div className="flex-1">
                  <h3 className={`text-lg font-bold mb-1 ${daysUntilExpiry <= 7
                    ? 'text-red-900 dark:text-red-200'
                    : 'text-yellow-900 dark:text-yellow-200'
                    }`}>
                    {daysUntilExpiry <= 7 ? '⚠️ Urgent: ' : ''}Renewal Reminder
                  </h3>
                  <p className={`text-sm font-medium mb-2 ${daysUntilExpiry <= 7
                    ? 'text-red-800 dark:text-red-300'
                    : 'text-yellow-800 dark:text-yellow-300'
                    }`}>
                    Your bus pass expires in {daysUntilExpiry} day{daysUntilExpiry !== 1 ? 's' : ''} on {validUntil?.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                  </p>
                  <p className={`text-sm mb-4 ${daysUntilExpiry <= 7
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-yellow-700 dark:text-yellow-400'
                    }`}>
                    Renew early to avoid service interruption. Online renewal available with instant activation after admin approval.
                  </p>
                  <Link href="/student/renew">
                    <Button className={`font-semibold shadow-lg ${daysUntilExpiry <= 7
                      ? 'bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-700 hover:to-orange-700'
                      : 'bg-gradient-to-r from-yellow-600 to-amber-600 hover:from-yellow-700 hover:to-amber-700'
                      } text-white`} size="lg">
                      <RefreshCcw className="mr-2 h-5 w-5" />
                      Renew Service
                      <ArrowRight className="ml-2 h-5 w-5" />
                    </Button>
                  </Link>
                </div>
              </div>
            </div>
          )}

          {/* Enhanced Premium Stats Grid - Mobile Optimized */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 md:gap-6 lg:gap-8 animate-slide-in-up w-full min-w-0">
            {/* Current Status Card - Uses tripActive from Supabase active_trips (dynamic) */}
            <div className="group cursor-pointer h-full min-w-0 w-full">
              <Card className={`relative overflow-hidden border-2 transition-all duration-500 hover:scale-[1.02] h-full w-full min-w-0 ${tripActive
                ? 'border-emerald-400/80 shadow-lg shadow-emerald-500/20 bg-gradient-to-br from-emerald-900/40 via-green-900/40 to-teal-900/40' // Active Green Theme - Trip is running
                : 'border-amber-200/90 dark:border-white/10 shadow-md shadow-amber-950/5 hover:shadow-xl hover:border-amber-300/80 bg-gradient-to-br from-orange-50/90 via-white to-amber-50/70 dark:from-orange-900/40 dark:via-yellow-950/40 dark:to-amber-950/30' // Idle Orange Theme - No active trip
                }`}>
                <div className={`absolute inset-0 transition-all duration-500 rounded-lg pointer-events-none ${tripActive
                  ? 'bg-gradient-to-br from-green-500/10 via-emerald-500/10 to-teal-500/10 animate-pulse' // Active Glow
                  : 'bg-gradient-to-br from-orange-500/5 via-yellow-500/5 to-amber-500/5 md:group-hover:from-orange-500/15 md:group-hover:via-yellow-500/15 md:group-hover:to-amber-500/15'
                  }`} />

                <CardContent className="p-3 md:p-4 lg:p-6 relative z-10 h-full flex flex-col justify-between min-w-0">
                  <div className="flex items-start justify-between mb-2 md:mb-3 min-w-0">
                    <div className="space-y-0.5 md:space-y-1 flex-1 min-w-0">
                      <p className="text-[10px] md:text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide truncate">
                        Current Status
                      </p>
                      <p className={`text-lg md:text-2xl lg:text-3xl font-black bg-clip-text text-transparent leading-tight transition-all duration-500 truncate ${tripActive
                        ? 'bg-gradient-to-r from-green-400 to-emerald-300 drop-shadow-[0_0_10px_rgba(34,197,94,0.5)]' // Glowing Green Text
                        : 'bg-gradient-to-r from-gray-900 to-gray-700 dark:from-white dark:to-gray-300 md:group-hover:from-orange-600 md:group-hover:to-amber-600'
                        }`}>
                        {tripActive ? 'EnRoute' : 'Idle'}
                      </p>
                      <p className={`text-[10px] md:text-xs transition-colors duration-500 truncate ${tripActive
                        ? 'text-green-300 font-medium'
                        : 'text-gray-600 dark:text-gray-400 md:group-hover:text-orange-600 dark:md:group-hover:text-orange-400'
                        }`}>
                        {tripActive ? 'Bus is on the way' : 'No active trip'}
                      </p>
                    </div>
                    <div className="relative ml-1.5 sm:ml-2 flex-shrink-0">
                      <div className={`relative p-2 md:p-2.5 lg:p-3 rounded-xl shadow-lg transition-all duration-500 ${tripActive
                        ? 'bg-gradient-to-br from-green-500 to-emerald-600 shadow-green-500/50 animate-pulse' // Active Green Icon
                        : 'bg-gradient-to-br from-gray-500 to-gray-600 md:group-hover:shadow-xl md:group-hover:scale-110 md:group-hover:from-orange-500 md:group-hover:to-amber-600'
                        }`}>
                        {tripActive ? (
                          <Activity className="h-4 w-4 sm:h-5 sm:w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 text-white" />
                        ) : (
                          <Bus className="h-4 w-4 sm:h-5 sm:w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 text-white" />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className={`px-2 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-semibold shadow-md text-center transition-all duration-500 truncate ${tripActive
                    ? 'bg-green-500 text-white shadow-green-500/30' // Active Badge
                    : 'bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 dark:from-gray-800 dark:to-gray-700 dark:text-gray-400 border border-gray-200 dark:border-gray-700 md:group-hover:scale-110 md:group-hover:from-orange-100 md:group-hover:to-amber-100 md:group-hover:text-orange-700'
                    }`}>
                    {tripActive ? 'Active' : busData?.status || 'Idle'}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Shift & Timing Card - Vibrant with Desktop Hover */}
            <div className="group cursor-pointer h-full min-w-0 w-full">
              <Card className="relative overflow-hidden border-2 border-purple-200/90 dark:border-white/10 shadow-md shadow-purple-950/5 hover:shadow-xl hover:border-purple-300/80 md:hover:shadow-purple-500/30 bg-gradient-to-br from-purple-50/80 via-white to-pink-50/70 dark:from-gray-900 dark:via-purple-950/40 dark:to-pink-950/30 transition-all duration-500 hover:scale-[1.02] h-full w-full min-w-0">
                <div className="absolute inset-0 bg-gradient-to-br from-purple-500/5 via-pink-500/5 to-rose-500/5 md:group-hover:from-purple-500/15 md:group-hover:via-pink-500/15 md:group-hover:to-rose-500/15 transition-all duration-500 rounded-lg pointer-events-none" />

                <CardContent className="p-3 md:p-4 lg:p-6 relative z-10 h-full flex flex-col justify-between min-w-0">
                  <div className="flex items-start justify-between mb-2 md:mb-3 min-w-0">
                    <div className="space-y-0.5 md:space-y-1 flex-1 min-w-0">
                      <p className="text-[10px] md:text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide truncate">
                        Shift Timing
                      </p>
                      <p className="text-lg md:text-2xl lg:text-3xl font-black bg-gradient-to-r from-gray-900 to-gray-700 dark:from-white dark:to-gray-300 md:group-hover:from-purple-600 md:group-hover:to-pink-600 bg-clip-text text-transparent leading-tight transition-all duration-500 truncate">
                        {studentShift !== 'Not Set' ? studentShift.toString().replace(/\s*Shift\s*$/i, '') : studentShift}
                      </p>
                      <p className="text-[10px] md:text-xs text-gray-600 dark:text-gray-400 md:group-hover:text-purple-600 dark:md:group-hover:text-purple-400 truncate transition-colors duration-500">
                        {studentShift.toString().toLowerCase().includes('morning') ? '9:00 AM - 4:00 PM' : studentShift.toString().toLowerCase().includes('evening') ? '1:00 PM - 7:00 PM' : 'Not scheduled'}
                      </p>
                    </div>
                    <div className="relative ml-1.5 sm:ml-2 flex-shrink-0">
                      <div className="relative p-2 md:p-2.5 lg:p-3 rounded-xl shadow-lg md:group-hover:shadow-xl md:group-hover:scale-110 transition-all duration-500 bg-gradient-to-br from-purple-500 to-pink-600">
                        <Clock className="h-4 w-4 sm:h-5 sm:w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 text-white" />
                      </div>
                    </div>
                  </div>

                  <div className={`px-2 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-semibold shadow-md text-center md:group-hover:scale-110 transition-all duration-500 truncate ${studentShift !== 'Not Set'
                    ? 'bg-gradient-to-r from-purple-100 to-pink-100 text-purple-700 dark:from-purple-900/40 dark:to-pink-900/40 dark:text-purple-400 border border-purple-200 dark:border-purple-800'
                    : 'bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 dark:from-gray-800 dark:to-gray-700 dark:text-gray-400 border border-gray-200 dark:border-gray-700'
                    }`}>
                    {studentShift !== 'Not Set' ? 'Scheduled' : 'Not Set'}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Bus Operator Card - Vibrant with Desktop Hover */}
            <div className="group cursor-pointer h-full min-w-0 w-full">
              <Card className="relative overflow-hidden border-2 border-cyan-200/90 dark:border-white/10 shadow-md shadow-cyan-950/5 hover:shadow-xl hover:border-cyan-300/80 md:hover:shadow-cyan-500/30 bg-gradient-to-br from-cyan-50/80 via-white to-teal-50/70 dark:from-cyan-900/40 dark:via-blue-950/40 dark:to-teal-950/30 transition-all duration-500 hover:scale-[1.02] h-full w-full min-w-0">
                <div className="absolute inset-0 bg-gradient-to-br from-cyan-500/5 via-blue-500/5 to-teal-500/5 md:group-hover:from-cyan-500/15 md:group-hover:via-blue-500/15 md:group-hover:to-teal-500/15 transition-all duration-500 rounded-lg pointer-events-none" />

                <CardContent className="p-3 md:p-4 lg:p-6 relative z-10 h-full flex flex-col justify-between min-w-0">
                  <div className="flex items-start justify-between mb-2 md:mb-3 min-w-0">
                    <div className="space-y-0.5 md:space-y-1 flex-1 min-w-0">
                      <p className="text-[10px] md:text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide truncate">
                        Bus Operator
                      </p>
                      <p className="text-lg md:text-2xl lg:text-3xl font-black bg-gradient-to-r from-gray-900 to-gray-700 dark:from-white dark:to-gray-300 md:group-hover:from-cyan-600 md:group-hover:to-teal-600 bg-clip-text text-transparent leading-tight transition-all duration-500 truncate">
                        {driverData ? (driverData.fullName || driverData.name || 'Not Set') : 'Not Assigned'}
                      </p>
                      <p className="text-[10px] md:text-xs text-gray-600 dark:text-gray-400 md:group-hover:text-cyan-600 dark:md:group-hover:text-cyan-400 truncate transition-colors duration-500">
                        {driverData ? (() => {
                          if (!driverData.joiningDate) return 'Service duration unknown';
                          try {
                            const joiningDate = new Date(driverData.joiningDate);
                            const now = new Date();
                            const diffTime = now.getTime() - joiningDate.getTime();
                            const diffYears = diffTime / (1000 * 60 * 60 * 24 * 365.25);

                            if (diffYears < 1) {
                              const diffMonths = Math.floor(diffYears * 12);
                              return diffMonths === 0 ? 'Joined recently' : `Served ${diffMonths} month${diffMonths !== 1 ? 's' : ''}`;
                            }

                            const years = Math.floor(diffYears);
                            return `Served ${years} year${years !== 1 ? 's' : ''}`;
                          } catch (e) {
                            return 'Service duration unknown';
                          }
                        })() : 'No driver assigned'}
                      </p>
                    </div>
                    <div className="relative ml-1.5 sm:ml-2 flex-shrink-0">
                      <div className="relative p-2 md:p-2.5 lg:p-3 rounded-xl shadow-lg md:group-hover:shadow-xl md:group-hover:scale-110 transition-all duration-500 bg-gradient-to-br from-cyan-500 to-teal-600">
                        <User className="h-4 w-4 sm:h-5 sm:w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 text-white" />
                      </div>
                    </div>
                  </div>

                  <div className={`px-2 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-semibold shadow-md text-center md:group-hover:scale-110 transition-all duration-500 truncate ${driverData
                    ? 'bg-gradient-to-r from-cyan-100 to-teal-100 text-cyan-700 dark:from-cyan-900/40 dark:to-teal-900/40 dark:text-cyan-400 border border-cyan-200 dark:border-cyan-800'
                    : 'bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 dark:from-gray-800 dark:to-gray-700 dark:text-gray-400 border border-gray-200 dark:border-gray-700'
                    }`}>
                    {driverData ? (driverData.driverStatus === 'on_duty_live' ? '🟢 Live On-Duty' : driverData.driverStatus === 'off_duty_primary' ? 'Primary Driver' : driverData.driverStatus === 'relief_pool' ? 'Relief Pool' : 'Assigned') : 'Not Set'}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Route Stops Card - Vibrant with Desktop Hover */}
            <div className="group cursor-pointer h-full min-w-0 w-full">
              <Card className="relative overflow-hidden border-2 border-rose-200/90 dark:border-white/10 shadow-md shadow-rose-950/5 hover:shadow-xl hover:border-rose-300/80 md:hover:shadow-pink-500/30 bg-gradient-to-br from-rose-50/80 via-white to-red-50/70 dark:from-pink-900/40 dark:via-rose-950/40 dark:to-red-950/30 transition-all duration-500 hover:scale-[1.02] h-full w-full min-w-0">
                <div className="absolute inset-0 bg-gradient-to-br from-pink-500/5 via-rose-500/5 to-red-500/5 md:group-hover:from-pink-500/15 md:group-hover:via-rose-500/15 md:group-hover:to-red-500/15 transition-all duration-500 rounded-lg pointer-events-none" />

                <CardContent className="p-3 md:p-4 lg:p-6 relative z-10 h-full flex flex-col justify-between min-w-0">
                  <div className="flex items-start justify-between mb-2 md:mb-3 min-w-0">
                    <div className="space-y-0.5 md:space-y-1 flex-1 min-w-0">
                      <p className="text-[10px] md:text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide truncate">
                        Route Stops
                      </p>
                      <p className="text-lg md:text-2xl lg:text-3xl font-black bg-gradient-to-r from-gray-900 to-gray-700 dark:from-white dark:to-gray-300 md:group-hover:from-pink-600 md:group-hover:to-rose-600 bg-clip-text text-transparent leading-tight transition-all duration-500 truncate">
                        {routeData?.stops ? routeData.stops.length : 0}
                      </p>
                      <p className="text-[10px] md:text-xs text-gray-600 dark:text-gray-400 md:group-hover:text-pink-600 dark:md:group-hover:text-pink-400 transition-colors duration-500 truncate">
                        Total stops on route
                      </p>
                    </div>
                    <div className="relative ml-1.5 sm:ml-2 flex-shrink-0">
                      <div className="relative p-2 md:p-2.5 lg:p-3 rounded-xl shadow-lg md:group-hover:shadow-xl md:group-hover:scale-110 transition-all duration-500 bg-gradient-to-br from-pink-500 to-rose-600">
                        <MapPin className="h-4 w-4 sm:h-5 sm:w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 text-white" />
                      </div>
                    </div>
                  </div>

                  <div className={`px-2 md:px-3 py-1 rounded-full text-[10px] md:text-xs font-semibold shadow-md text-center md:group-hover:scale-110 transition-all duration-500 truncate ${routeData?.stops && routeData.stops.length > 0
                    ? 'bg-gradient-to-r from-pink-100 to-rose-100 text-pink-700 dark:from-pink-900/40 dark:to-rose-900/40 dark:text-pink-400 border border-pink-200 dark:border-pink-800'
                    : 'bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 dark:from-gray-800 dark:to-gray-700 dark:text-gray-400 border border-gray-200 dark:border-gray-700'
                  }`}>
                    {routeData?.stops && routeData.stops.length > 0 ? 'Available' : 'No Route'}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Bus Assigned - Distinct Card with Light Theme Contrast */}
          <div className="w-full min-w-0 rounded-2xl md:rounded-3xl border border-rose-200/90 dark:border-white/10 bg-white/95 dark:bg-gray-900/98 backdrop-blur-2xl shadow-xl shadow-rose-950/5 dark:shadow-xl overflow-hidden p-5 sm:p-7 space-y-5">
            <div className="flex items-center justify-between pb-1">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                  <Bus className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 dark:text-white">Bus Assigned</h3>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 font-medium">Transit details & allocation</p>
                </div>
              </div>
            </div>
            <div className="w-full min-w-0 max-w-full overflow-hidden">
              {loading && !studentData ? (
                <div className="space-y-4 animate-pulse">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-3 w-full min-w-0">
                    {[1, 2, 3, 4].map((i) => (
                      <div key={i} className="space-y-1.5 min-w-0">
                        <div className="h-3 w-14 bg-white/10 rounded" />
                        <div className="h-4 w-20 bg-white/20 rounded" />
                      </div>
                    ))}
                  </div>
                  <div className="h-9 w-full bg-white/10 rounded-lg" />
                </div>
              ) : (busData || routeData) ? (
                <div className="space-y-4 w-full min-w-0">

                  {/* Clean Details Grid */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4 mb-3 w-full min-w-0">

                    {/* 1. ROUTE */}
                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Navigation className="h-3 w-3 text-blue-500 dark:text-blue-400 shrink-0" />
                        Route
                      </p>
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {routeData?.routeName || (busData ? `Route-${busData.id?.replace('bus_', '') || busData.busId?.replace('bus_', '') || '1'}` : 'Assigned Route')}
                      </p>
                    </div>

                    {/* 2. BUS IDENTIFIER */}
                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Bus className="h-3 w-3 text-cyan-500 dark:text-cyan-400 shrink-0" />
                        Bus Vehicle
                      </p>
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {busData?.busNumber ? busData.busNumber : (busData ? `Bus-${busData.busId?.replace('bus_', '') || '1'}` : 'Assigned')}
                      </p>
                    </div>

                    {/* 3. CAPACITY */}
                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Users className="h-3 w-3 text-teal-500 dark:text-teal-400 shrink-0" />
                        Capacity
                      </p>
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {busData?.totalCapacity ? `${busData.currentMembers || 0}/${busData.totalCapacity} Seats` : `${busData?.capacity || 40} Seats`}
                      </p>
                    </div>

                    {/* 4. SHIFT & STATUS */}
                    <div className="p-2.5 sm:p-3 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Activity className="h-3 w-3 text-emerald-500 dark:text-emerald-400 shrink-0" />
                        Shift
                      </p>
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate capitalize">
                        {studentShift}
                      </p>
                    </div>
                  </div>

                  {/* Enhanced Divider */}
                  <div className="relative my-4 sm:my-5">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-rose-100/80 dark:border-white/10"></div>
                    </div>
                    <div className="relative flex justify-start">
                      <span className="bg-transparent pr-3 text-[10px] sm:text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                        Route Details
                      </span>
                    </div>
                  </div>

                  {/* All Stops - Structured Responsive Grid */}
                  {routeData?.stops && routeData.stops.length > 0 ? (
                    <div className="w-full min-w-0 max-w-full space-y-2.5">
                      <div className="flex items-center gap-1.5 sm:gap-2">
                        <MapPin className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-blue-500 dark:text-blue-400 shrink-0" />
                        <p className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200">All Route Stops</p>
                        <Badge variant="secondary" className="text-[10px] sm:text-xs bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 px-1.5 py-0.5">
                          {routeData.stops.length} stops
                        </Badge>
                      </div>

                      {/* Structured Stops Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 w-full min-w-0">
                        {routeData.stops.map((stop: any, idx: number) => {
                          const stopName = typeof stop === 'string' ? stop : (stop.name || stop.stop_name || `Stop ${idx + 1}`);
                          const isFirst = idx === 0;
                          const isLast = idx === routeData.stops.length - 1;
                          const isStudentStop = studentData?.stop && (
                            stopName.toLowerCase().includes(studentData.stop.toLowerCase()) ||
                            studentData.stop.toLowerCase().includes(stopName.toLowerCase())
                          );

                          return (
                            <div
                              key={idx}
                              className={`flex items-center gap-2 p-2 sm:p-2.5 rounded-xl border transition-all duration-200 min-w-0 ${
                                isStudentStop
                                  ? 'bg-rose-500/10 border-rose-400 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 font-bold shadow-xs'
                                  : isFirst || isLast
                                  ? 'bg-blue-50/80 dark:bg-blue-900/20 border-blue-200/90 dark:border-blue-800/40 text-blue-900 dark:text-blue-200'
                                  : 'bg-rose-50/50 dark:bg-white/[0.03] border-rose-200/70 dark:border-white/10 text-slate-800 dark:text-slate-200 hover:bg-rose-100/60 dark:hover:bg-white/[0.06]'
                              }`}
                            >
                              <div className={`flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold shrink-0 ${
                                isStudentStop
                                  ? 'bg-rose-600 text-white'
                                  : isFirst || isLast
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                              }`}>
                                {idx + 1}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold truncate leading-tight">
                                  {stopName}
                                </p>
                                {isStudentStop ? (
                                  <span className="text-[9px] font-bold text-rose-600 dark:text-rose-400 uppercase tracking-wider block">
                                    Your Stop
                                  </span>
                                ) : isFirst ? (
                                  <span className="text-[9px] font-medium text-blue-600 dark:text-blue-400 block">
                                    Origin
                                  </span>
                                ) : isLast ? (
                                  <span className="text-[9px] font-medium text-blue-600 dark:text-blue-400 block">
                                    Campus
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <div className="inline-flex p-4 bg-rose-50 dark:bg-white/5 border border-rose-100 dark:border-white/10 rounded-full mb-3">
                        <MapPin className="h-6 w-6 text-slate-400" />
                      </div>
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">No Route Stops Available</p>
                      <p className="text-xs text-slate-500">Route information will be updated soon</p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-8">
                  <div className="inline-flex p-4 bg-rose-50 dark:bg-white/5 border border-rose-100 dark:border-white/10 rounded-full mb-3">
                    <Bus className="h-8 w-8 text-slate-400" />
                  </div>
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">No Bus & Route Assigned</p>
                  <p className="text-xs text-slate-500">Contact admin for assignment</p>
                </div>
              )}
            </div>
          </div>

          {/* Session Validity Card - Distinct Card with Elevation & Meaningful Progress */}
          <div className="w-full min-w-0 rounded-2xl md:rounded-3xl border border-rose-200/90 dark:border-white/10 bg-white/95 dark:bg-gray-900/98 backdrop-blur-2xl shadow-xl shadow-rose-950/5 dark:shadow-xl overflow-hidden p-5 sm:p-7 space-y-5">
            <div className="flex items-center justify-between gap-3 pb-1">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                  <Timer className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 dark:text-white">Session Status</h3>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 font-medium">Bus pass validity & duration</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full ${isExpired ? 'bg-red-400' : 'bg-emerald-400'} animate-pulse`} />
                <span className={`text-xs font-semibold ${isExpired ? 'text-red-400' : 'text-emerald-500 dark:text-emerald-400'}`}>
                  {isExpired ? 'Expired' : 'Active'}
                </span>
              </div>
            </div>

            <div className="space-y-4 w-full min-w-0 max-w-full overflow-hidden">
              {/* Graphical Tenure & Validity Timeline (Integrated directly, no nested card) */}
              <div className="w-full pt-1 pb-1 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-300">
                    <Calendar className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    Academic Transportation Timeline
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {sessionStartYear && sessionEndYear ? `${sessionStartYear}–${sessionEndYear}` : 'Current Academic Tenure'}
                  </span>
                </div>

                {/* Graphical Timeline Bar with Nodes */}
                <div className="relative pt-1">
                  <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-white/10 overflow-hidden relative shadow-inner">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-500 transition-all duration-700"
                      style={{
                        width: `${Math.min(100, Math.max(8, daysUntilExpiry !== null ? Math.round(((365 - Math.max(0, daysUntilExpiry)) / 365) * 100) : 50))}%`
                      }}
                    />
                  </div>

                  {/* Graphical Milestone Labels */}
                  <div className="flex justify-between items-center text-[10px] font-semibold text-slate-400 dark:text-slate-500 mt-1.5 px-0.5">
                    <span>{sessionStartYear ? `Jul ${sessionStartYear}` : 'Start'}</span>
                    <span className="text-[9px] uppercase tracking-wider text-slate-400/80">Term Progress</span>
                    <span>{sessionEndYear ? `Jun ${sessionEndYear}` : 'End'}</span>
                  </div>
                </div>
              </div>

              {/* Clean Stats Row */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4 w-full min-w-0">
                {/* 1. Session Start */}
                <div className="p-3 sm:p-3.5 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Calendar className="h-3 w-3 text-blue-500 dark:text-blue-400 shrink-0" />
                    Session Start
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                    {sessionStartYear ? `July 1, ${sessionStartYear}` : 'Not Set'}
                  </p>
                </div>

                {/* 2. Duration */}
                <div className="p-3 sm:p-3.5 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Clock className="h-3 w-3 text-cyan-500 dark:text-cyan-400 shrink-0" />
                    Duration
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                    {sessionStartYear && sessionEndYear ? `${sessionEndYear - sessionStartYear} Year${sessionEndYear - sessionStartYear > 1 ? 's' : ''}` : 'Not Set'}
                  </p>
                </div>

                {/* 3. Valid Until */}
                <div className="p-3 sm:p-3.5 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <ShieldCheck className="h-3 w-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
                    Valid Until
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                    {validUntil ? validUntil.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Not Set'}
                  </p>
                </div>

                {/* 4. Days Remaining */}
                <div className="p-3 sm:p-3.5 rounded-xl bg-rose-50/60 dark:bg-white/[0.04] border border-rose-200/70 dark:border-white/10 space-y-1 min-w-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Activity className="h-3 w-3 text-emerald-500 dark:text-emerald-400 shrink-0" />
                    Remaining
                  </span>
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                    {daysUntilExpiry !== null ? (daysUntilExpiry > 0 ? `${daysUntilExpiry} Days Left` : '0 Days (Expired)') : 'Active'}
                  </p>
                </div>
              </div>

              {/* Renewal Action if expiring */}
              {daysUntilExpiry !== null && daysUntilExpiry <= 30 && (
                <div className={`p-3.5 rounded-xl flex items-center justify-between gap-3 ${
                  daysUntilExpiry <= 7
                    ? 'bg-red-500/10 border border-red-500/20'
                    : 'bg-amber-500/10 border border-amber-500/20'
                }`}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AlertCircle className={`h-4 w-4 shrink-0 ${daysUntilExpiry <= 7 ? 'text-red-400' : 'text-amber-400'}`} />
                    <p className="text-xs text-slate-800 dark:text-slate-200 truncate font-medium">
                      {daysUntilExpiry <= 0
                        ? 'Bus pass has expired. Please renew service.'
                        : `Bus pass expires in ${daysUntilExpiry} days.`}
                    </p>
                  </div>
                  <Link href="/student/renew" className="shrink-0">
                    <Button size="sm" className="h-8 px-3 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg">
                      Renew Pass
                    </Button>
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <StudentQRDisplay
        isOpen={showQRModal}
        onClose={() => setShowQRModal(false)}
        studentUid={currentUser?.uid || ''}
        studentName={studentName}
        enrollmentId={studentData?.enrollmentId}
        busNumber={busData?.busNumber || studentData?.busId || studentData?.busId}
        routeName={routeData?.routeName || studentData?.routeId || studentData?.routeId}
        validUntil={studentData?.validUntil}
        isActive={transportEntitled}
      />
    </>
  );
}

