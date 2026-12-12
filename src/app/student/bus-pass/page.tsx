"use client";

/**
 * Student Bus Pass Page
 * 
 * Simplified QR-based bus pass system using student's Firestore UID.
 * 
 * Key Design Decisions:
 * - Fetches student document ONCE when page loads
 * - Stores UID in memory/state
 * - Shows "Show QR Code" button
 * - Instantly displays QR code with student's UID (no additional Firestore reads)
 * - No dynamic token generation - UID is the single source of truth
 */

import InlineQRDisplay from "@/components/bus-pass/InlineQRDisplay";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { getStudentByUid } from "@/lib/dataService";
import { hasTransportEntitlement } from "@/lib/entitlement/transport-entitlement";
import {
	XCircle
} from "lucide-react";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

export default function StudentBusPassPage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const [studentData, setStudentData] = useState<any>(() => {
    if (userData) {
      return {
        ...userData,
        uid: userData.uid || currentUser?.uid,
        fullName: userData.fullName || userData.name,
        status: userData.status || 'active',
        shift: userData.shift || 'Not Set',
        stop_name: userData.stop_name || 'Not Set'
      };
    }
    return null;
  });
  const [loading, setLoading] = useState(!userData);

  // Single read on page load - fetches student document including UID
  useEffect(() => {
    const fetchStudentData = async () => {
      const targetUid = currentUser?.uid || userData?.uid;
      if (!targetUid) {
        if (!userData) setLoading(false);
        return;
      }

      try {
        const data = await getStudentByUid(targetUid);
        if (data) {
          startTransition(() => {
            setStudentData({
              ...data,
              uid: targetUid,
              fullName: data.fullName || data.name || userData?.name,
              enrollmentId: data.enrollmentId || userData?.enrollmentId,
              status: data.status || 'pending',
              shift: data.shift || 'Not Set',
              stop_name: data.stop_name || 'Not Set'
            });
          });
        }
      } catch (error) {
        console.error('Error fetching student data:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchStudentData();
  }, [currentUser, userData]);

  useEffect(() => {
    if (userData && userData.role !== "student") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  // CANONICAL entitlement (Phase 3)
  const effectiveData = studentData || userData;
  const isActive = effectiveData ? hasTransportEntitlement(effectiveData) : false;

  const isSessionActive = () => {
    if (!effectiveData?.validUntil) return true;
    try {
      const validUntilDate = effectiveData.validUntil.toDate
        ? effectiveData.validUntil.toDate()
        : new Date(effectiveData.validUntil);
      return validUntilDate >= new Date();
    } catch {
      return true;
    }
  };

  if (loading && !effectiveData) {
    return (
      <div className="w-full flex-1 flex flex-col items-center justify-center p-4 bg-[#FFF6F3] dark:bg-[#0a0f1f] transition-colors">
        <div className="w-full max-w-[420px] rounded-[32px] bg-white/60 dark:bg-white/[0.02] border border-rose-100/60 dark:border-white/5 animate-pulse p-6 flex flex-col items-center gap-4">
          <div className="h-20 w-full rounded-2xl bg-rose-100/50 dark:bg-white/10" />
          <div className="h-60 w-60 rounded-3xl bg-rose-100/60 dark:bg-white/10" />
          <div className="h-12 w-full rounded-2xl bg-rose-100/40 dark:bg-white/5" />
        </div>
      </div>
    );
  }

  if (!loading && !effectiveData) {
    return (
      <div className="w-full flex-1 flex items-center justify-center p-4 bg-[#FFF6F3] dark:bg-[#0a0f1f] transition-colors">
        <Card className="max-w-md w-full bg-white/90 dark:bg-slate-900/80 border-rose-100/70 dark:border-white/10 text-slate-800 dark:text-white shadow-xl">
          <CardContent className="pt-6 text-center">
            <XCircle className="h-16 w-16 mx-auto mb-4 text-rose-400 dark:text-slate-400" />
            <h2 className="text-xl font-bold mb-2">Profile Not Found</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
              Your profile data could not be loaded. Please re-login or contact transport support.
            </p>
            <Button onClick={() => router.push('/student')} className="bg-rose-500 hover:bg-rose-600 text-white font-semibold rounded-xl">
              Return to Dashboard
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const studentSession =
    effectiveData.session ||
    (effectiveData.sessionStartYear && effectiveData.sessionEndYear
      ? `${effectiveData.sessionStartYear}–${effectiveData.sessionEndYear}`
      : "Not Set");

  return (
    <div className="w-full h-full flex-1 flex flex-col items-center justify-center px-3 sm:px-4 pt-12 pb-2 md:pt-4 md:pb-4 overflow-hidden bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative transition-colors duration-200">
      {/* Animated Ambient Elements */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none -z-10">
        <div className="absolute top-20 left-10 w-72 h-72 bg-rose-400/15 dark:bg-blue-400/10 rounded-full blur-3xl animate-blob" />
        <div className="absolute top-40 right-10 w-72 h-72 bg-amber-400/15 dark:bg-purple-400/10 rounded-full blur-3xl animate-blob animation-delay-2000" />
        <div className="absolute bottom-20 left-1/3 w-72 h-72 bg-orange-400/15 dark:bg-cyan-400/10 rounded-full blur-3xl animate-blob animation-delay-4000" />
      </div>

      <InlineQRDisplay
        studentUid={currentUser?.uid || effectiveData.uid || ''}
        studentName={effectiveData.fullName || effectiveData.name || 'Student'}
        enrollmentId={effectiveData.enrollmentId}
        email={effectiveData.email || currentUser?.email || ''}
        profilePhotoUrl={effectiveData?.profilePhotoUrl || effectiveData?.photoURL || currentUser?.photoURL}
        isActive={isActive}
        route={effectiveData.routeName || effectiveData.routeId || effectiveData.bus_route}
        bus={effectiveData.busNumber || effectiveData.busId}
        shift={effectiveData.shift}
        session={studentSession}
        validUntil={effectiveData.validUntil}
        status={effectiveData.status}
      />
    </div>
  );
}
