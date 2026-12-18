"use client";

import dynamic from "next/dynamic";
import SessionStatusBanner from "@/components/student/SessionStatusBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { hasTransportEntitlement } from "@/lib/entitlement/transport-entitlement";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { getCachedStudentDashboard, setCachedStudentDashboard } from "@/lib/student-cache";
import { formatDateFlexible } from "@/lib/utils/date-utils";
import {
  AlertTriangle,
  BookOpen,
  Building,
  Calendar,
  Clock,
  GraduationCap,
  Hash,
  Heart,
  Home,
  IndianRupee,
  Mail,
  Phone,
  QrCode,
  Shield,
  ShieldCheck,
  User,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const StudentQRDisplay = dynamic(
  () => import("@/components/bus-pass/StudentQRDisplay"),
  { ssr: false }
);

const ProfileImageUpdateModal = dynamic(
  () => import("@/components/ProfileImageUpdateModal"),
  { ssr: false }
);

export default function StudentProfilePage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();
  const [showQRModal, setShowQRModal] = useState(false);
  const [showProfileUpdateModal, setShowProfileUpdateModal] = useState(false);
  const [studentDataFirestore, setStudentDataFirestore] = useState<any>(() => {
    const cachedStudent = typeof window !== 'undefined' ? getCachedStudentDashboard(currentUser?.uid || userData?.uid)?.data?.student : null;
    const base = cachedStudent || userData;
    if (base) {
      return {
        ...base,
        fullName: base.fullName || base.name,
        busId: base.busId || base.bus_id,
        routeId: base.routeId || base.bus_route,
        status: base.status || "active",
        shift: base.shift || "Not Set",
        stop_name: base.stop_name || "Not Set",
        paymentAmount: base.paymentAmount || base.amountPaid || 0,
        paid_on: base.paid_on,
        paymentInfo: base.paymentInfo || {
          amountPaid: base.amountPaid || 0,
          paymentVerified: base.paymentVerified || false,
          currency: "INR",
        },
      };
    }
    return null;
  });
  const [studentDataLoading, setStudentDataLoading] = useState(() => !studentDataFirestore);
  const [imageError, setImageError] = useState(false);
  const [hasPendingProfileUpdate, setHasPendingProfileUpdate] = useState(false);

  // Fetch student data with UID cache + background revalidation
  useEffect(() => {
    const fetchStudentData = async () => {
      if (!currentUser?.uid) return;

      const cached = getCachedStudentDashboard(currentUser.uid);
      if (cached?.data?.student && !studentDataFirestore) {
        const d = cached.data.student;
        setStudentDataFirestore({
          ...d,
          fullName: d.fullName || d.name,
          busId: d.busId || d.bus_id,
          routeId: d.routeId || d.route_id,
          status: d.status || "pending",
          shift: d.shift || "Not Set",
          stop_name: d.stop_name || "Not Set",
          paymentAmount: d.paymentAmount,
          paid_on: d.paid_on,
          paymentInfo: d.paymentInfo || {
            amountPaid: d.amountPaid || 0,
            paymentVerified: d.paymentVerified || false,
            currency: "INR",
          },
        });
        setStudentDataLoading(false);
      }

      try {
        const { getStudentByUid } = await import("@/lib/dataService");
        const data = await getStudentByUid(currentUser.uid);

        if (data) {
          setCachedStudentDashboard(currentUser.uid, {
            ...(cached?.data || {}),
            student: data,
          });
          setStudentDataFirestore({
            ...data,
            fullName: data.fullName || data.name,
            busId: data.busId || data.busId,
            routeId: data.routeId || data.routeId,
            status: data.status || "pending",
            shift: data.shift || "Not Set",
            stop_name: data.stop_name || "Not Set",
            paymentAmount: data.paymentAmount,
            paid_on: data.paid_on,
            paymentInfo: data.paymentInfo || {
              amountPaid: data.amountPaid || 0,
              paymentVerified: data.paymentVerified || false,
              currency: "INR",
            },
          });
          setImageError(false);

          if (data.pendingProfileUpdate && currentUser) {
            try {
              const idToken = await currentUser.getIdToken();
              const response = await fetch("/api/student/check-pending-status", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  idToken,
                  requestId: data.pendingProfileUpdate,
                }),
              });

              const result = await response.json();

              if (result.success && result.exists && result.status === "pending") {
                setHasPendingProfileUpdate(true);
              } else {
                setHasPendingProfileUpdate(false);
              }
            } catch (error) {
              console.error("Error checking pending profile update:", error);
              setHasPendingProfileUpdate(false);
            }
          } else {
            setHasPendingProfileUpdate(false);
          }
        }
      } catch (error) {
        console.error("Error fetching student data:", error);
      } finally {
        setStudentDataLoading(false);
      }
    };

    fetchStudentData();
  }, [currentUser]);

  const studentData = studentDataFirestore;

  useEffect(() => {
    if (userData && userData.role !== "student") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  const formatDate = formatDateFlexible;

  const formatCurrency = (amount: number | undefined) => {
    if (amount === undefined || amount === null) return "₹0";
    return `₹${amount.toLocaleString()}`;
  };

  const handleProfileImageUpdate = async (newImageUrl: string) => {
    if (!currentUser) {
      addToast("Please log in to update your profile", "error");
      return;
    }

    try {
      const idToken = await currentUser.getIdToken();

      const response = await fetch("/api/student/request-profile-update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idToken,
          newImageUrl,
          fullName: studentData?.fullName,
        }),
      });

      const result = await response.json();

      if (response.ok && result.success) {
        addToast(
          "Profile update request sent to your driver for approval",
          "success"
        );
        setHasPendingProfileUpdate(true);
      } else {
        throw new Error(result.error || "Failed to submit request");
      }
    } catch (error: any) {
      console.error("Error requesting profile update:", error);
      addToast(
        error.message || "Failed to submit profile update request",
        "error"
      );
      throw error;
    }
  };

  if (studentDataLoading) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
        <div
          className="absolute inset-0 pointer-events-none -z-10"
          style={{
            background:
              'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
          }}
        />
        <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-6 pt-20 pb-4 md:pt-24 md:pb-6 space-y-6">
          <div className="rounded-2xl p-8 bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse flex flex-col md:flex-row items-center gap-6 shadow-sm">
            <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-rose-100/70 dark:bg-white/10 shrink-0" />
            <div className="space-y-3 flex-1 text-center md:text-left">
              <div className="h-8 w-48 bg-rose-100/70 dark:bg-white/10 rounded-lg mx-auto md:mx-0" />
              <div className="h-4 w-64 bg-rose-100/50 dark:bg-white/5 rounded mx-auto md:mx-0" />
            </div>
          </div>
          <div className="grid md:grid-cols-2 gap-6">
            <div className="h-64 rounded-2xl bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse p-6 shadow-sm" />
            <div className="h-64 rounded-2xl bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse p-6 shadow-sm" />
          </div>
        </div>
      </div>
    );
  }

  if (!studentData) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] flex items-center justify-center bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
        <div
          className="absolute inset-0 pointer-events-none -z-10"
          style={{
            background:
              'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
          }}
        />
        <Card className="max-w-md mx-4 bg-white/90 dark:bg-gray-900/90 border-rose-200/80 dark:border-white/10 text-slate-900 dark:text-white shadow-xl">
          <CardContent className="pt-6 text-center">
            <User className="h-16 w-16 mx-auto mb-4 text-slate-400" />
            <h2 className="text-xl font-bold mb-2">Profile Not Found</h2>
            <p className="text-slate-500 dark:text-gray-400 mb-4">
              Your profile data could not be loaded. Please contact support.
            </p>
            <Button
              onClick={() => router.push("/student")}
              className="bg-rose-500 hover:bg-rose-600 text-white font-semibold rounded-xl"
            >
              Go to Dashboard
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const sessionExpired = studentData?.validUntil
    ? new Date(studentData.validUntil) < new Date()
    : false;

  return (
    <div className="flex-1 min-h-[calc(100dvh-120px)] bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
      <div
        className="absolute inset-0 pointer-events-none -z-10"
        style={{
          background:
            'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
        }}
      />
      <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-6 pt-20 pb-4 md:pt-24 md:pb-6">
        {/* Distinct Recognizable Top Profile Header Card */}
        <div className="relative bg-gradient-to-br from-white via-[#FFF5EE] to-[#FFEBE1] dark:from-slate-900 dark:via-slate-800 dark:to-slate-900 rounded-2xl md:rounded-3xl shadow-[0_12px_36px_rgba(235,110,90,0.16)] dark:shadow-2xl overflow-hidden mb-4 md:mb-6 border-2 border-rose-200/90 dark:border-white/10">
          <div className="relative px-4 py-6 md:px-6 md:py-8">
            <div className="flex flex-col md:flex-row items-center gap-4 md:gap-6">
              {/* Premium Profile Photo - Static */}
              <div className="relative group">
                <div className="relative h-24 w-24 md:h-32 md:w-32">
                  <div className="absolute inset-[-2px] rounded-full bg-gradient-to-tr from-rose-200/60 via-pink-200/40 to-white/60 dark:from-white/60 dark:via-purple-200/40 dark:to-white/60 opacity-60" />

                  {/* Profile photo ring */}
                  <div className="relative w-full h-full rounded-full bg-white dark:bg-slate-800 border-[3px] border-rose-200/80 dark:border-white/30 p-1 flex items-center justify-center overflow-hidden z-10 shadow-lg">
                    {studentData.profilePhotoUrl && !imageError && safeImageSrc(studentData.profilePhotoUrl, '') ? (
                      <div className="w-full h-full rounded-full overflow-hidden ring-2 ring-rose-200/40 dark:ring-white/20">
                        <img
                          src={safeImageSrc(studentData.profilePhotoUrl, '')}
                          alt={studentData.fullName || "Student"}
                          loading="eager"
                          fetchPriority="high"
                          decoding="async"
                          className="w-full h-full object-cover rounded-full"
                          onError={() => {
                            console.warn("Profile image failed to load");
                            setImageError(true);
                          }}
                        />
                      </div>
                    ) : (
                      <div className="w-full h-full rounded-full bg-rose-100/60 dark:bg-white/10 flex items-center justify-center">
                        <User className="w-10 h-10 md:w-16 md:h-16 text-rose-500 dark:text-white/70" />
                      </div>
                    )}

                    {/* Pending indicator */}
                    {hasPendingProfileUpdate && (
                      <div className="absolute inset-0 rounded-full bg-yellow-500/30 flex items-center justify-center">
                        <span className="text-[8px] md:text-[10px] font-medium text-white bg-yellow-600 px-1.5 py-0.5 rounded-full">
                          Pending
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Verified/Status badge - positioned more centered */}
                  <div
                    className={`absolute bottom-0 right-1 md:right-1.5 w-7 h-7 md:w-9 md:h-9 rounded-full border-[3px] md:border-4 border-white dark:border-blue-600 flex items-center justify-center shadow-xl z-20 ${
                      sessionExpired
                        ? "bg-gradient-to-br from-red-500 to-rose-600"
                        : "bg-gradient-to-br from-emerald-400 to-teal-500"
                    }`}
                  >
                    {sessionExpired ? (
                      <AlertTriangle className="w-3 h-3 md:w-4 md:h-4 text-white" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 md:w-4 md:h-4 text-white" />
                    )}
                  </div>
                </div>
              </div>

              {/* Compact Name and Info */}
              <div className="flex-1 text-center md:text-left">
                <h1 className="text-xl md:text-3xl font-bold text-slate-900 dark:text-white mb-1 md:mb-2">
                  {studentData.fullName || "Student Name"}
                </h1>
                <div className="flex flex-col md:flex-row flex-wrap items-center justify-center md:justify-start gap-2 mb-2 md:mb-3">
                  <Badge className="bg-rose-100 text-rose-700 border-rose-200 dark:bg-white/20 dark:text-white dark:border-white/30 px-2 md:px-3 py-0.5 text-xs font-semibold">
                    Student
                  </Badge>
                  <Badge className="bg-rose-100 text-rose-700 border-rose-200 dark:bg-white/20 dark:text-white dark:border-white/30 px-2 md:px-3 py-0.5 text-xs font-mono font-semibold">
                    {studentData.enrollmentId || "No ID"}
                  </Badge>
                </div>
                <p className="text-slate-600 dark:text-blue-100 text-xs md:text-base font-medium">
                  {studentData.email || studentData.emailAddress}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Compact Session Status Banner */}
        <div className="mb-3 md:mb-4">
          <SessionStatusBanner
            validUntil={studentData.validUntil}
            onRenewClick={() => {
              alert("Please contact the administration to renew your bus service.");
            }}
          />
        </div>

        {/* Compact Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 md:gap-4">
          {/* Left Column */}
          <div className="lg:col-span-2 space-y-3 md:space-y-4">
            {/* Compact Personal Information */}
            <Card className="shadow-md hover:shadow-lg transition-shadow pt-0 bg-gradient-to-br from-orange-50/80 via-red-50/60 to-pink-50/80 dark:from-gray-900/90 dark:via-gray-800/90 dark:to-gray-900/90">
              <CardHeader className="bg-gradient-to-r from-orange-500 via-red-500 to-pink-500 py-4 md:py-5 px-4 md:px-6 rounded-t-lg border-0">
                <CardTitle className="flex items-center gap-2 text-sm md:text-base text-white">
                  <User className="h-4 w-4 text-white" />
                  Personal Information
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3 md:p-4 !mt-0 !pt-0">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                  <div className="space-y-2 md:space-y-3">
                    <div className="flex items-start gap-2">
                      <Mail className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0 " />
                      <div className="min-w-0 ">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Email
                        </p>
                        <p className="font-medium text-xs md:text-sm truncate">
                          {studentData.email ||
                            studentData.emailAddress ||
                            "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Phone className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Phone
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {studentData.phoneNumber ||
                            studentData.phone ||
                            "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Calendar className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Date of Birth
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {formatDate(studentData.dob || studentData.dateOfBirth)}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2 md:space-y-3">
                    <div className="flex items-start gap-2">
                      <User className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Gender
                        </p>
                        <p className="font-medium text-xs md:text-sm capitalize">
                          {studentData.gender
                            ? studentData.gender.charAt(0).toUpperCase() +
                              studentData.gender.slice(1).toLowerCase()
                            : "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Heart className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Blood Group
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {studentData.bloodGroup || "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Home className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Address
                        </p>
                        <p className="font-medium text-xs md:text-sm line-clamp-2">
                          {studentData.address ||
                            studentData.location ||
                            "Not provided"}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Compact Academic Information */}
            <Card className="shadow-md hover:shadow-lg transition-shadow p-0 bg-gradient-to-br from-purple-50/80 via-pink-50/60 to-purple-50/80 dark:from-gray-900/90 dark:via-gray-800/90 dark:to-gray-900/90">
              <CardHeader className="bg-gradient-to-r from-purple-600 via-pink-500 to-purple-600 py-4 md:py-5 px-4 md:px-6 m-0 rounded-t-lg border-0">
                <CardTitle className="flex items-center gap-2 text-sm md:text-base text-white">
                  <GraduationCap className="h-4 w-4 text-white" />
                  Academic Information
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3 md:p-4 !mt-0 !pt-0">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
                  <div className="space-y-2 md:space-y-3">
                    <div className="flex items-start gap-2">
                      <Hash className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Enrollment ID
                        </p>
                        <p className="font-mono font-bold text-sm md:text-base">
                          {studentData.enrollmentId || "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <GraduationCap className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Semester
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {studentData.semester || "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Clock className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Shift
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {studentData.shift || "Not set"}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2 md:space-y-3">
                    <div className="flex items-start gap-2">
                      <Building className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Faculty
                        </p>
                        <p className="font-medium text-xs md:text-sm break-words">
                          {studentData.faculty || "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <BookOpen className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Department
                        </p>
                        <p className="font-medium text-xs md:text-sm break-words leading-snug">
                          {studentData.department || "Not provided"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Calendar className="h-3.5 w-3.5 md:h-4 md:w-4 text-gray-400 mt-0.5 flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400">
                          Session
                        </p>
                        <p className="font-medium text-xs md:text-sm">
                          {studentData.sessionStartYear && studentData.sessionEndYear
                            ? `${studentData.sessionStartYear}-${studentData.sessionEndYear}`
                            : "Not set"}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Column */}
          <div className="space-y-3 md:space-y-4">
            {/* Compact Payment Summary */}
            <Card className="shadow-md hover:shadow-lg transition-shadow p-0 bg-gradient-to-br from-green-50/80 via-emerald-50/60 to-teal-50/80 dark:from-gray-900/90 dark:via-gray-800/90 dark:to-gray-900/90">
              <CardHeader className="bg-gradient-to-r from-green-600 via-emerald-500 to-teal-600 py-4 md:py-5 px-4 md:px-6 m-0 rounded-t-lg border-0">
                <CardTitle className="flex items-center gap-2 text-sm md:text-base text-white">
                  <IndianRupee className="h-4 w-4 text-white" />
                  Payment Summary
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3 md:p-4 space-y-2.5 md:space-y-3 !mt-0 !pt-0">
                <div className="text-center p-3 md:p-4 bg-green-50/70 dark:bg-green-950/20 rounded-xl border border-green-200/40 dark:border-green-900/30">
                  <p className="text-[10px] md:text-xs text-gray-600 dark:text-gray-400 mb-1 font-medium">
                    Amount Paid
                  </p>
                  <p className="text-2xl md:text-3xl font-black text-green-600 dark:text-green-400 tracking-tight">
                    {formatCurrency(
                      studentData.paymentAmount ||
                        studentData.paymentInfo?.amountPaid ||
                        0
                    )}
                  </p>
                </div>
                <div className="flex items-center justify-between py-1 border-b border-gray-100 dark:border-white/5">
                  <span className="text-[11px] md:text-xs text-gray-600 dark:text-gray-400 font-medium">
                    Status
                  </span>
                  <span className="text-xs md:text-sm font-semibold text-emerald-600 dark:text-emerald-400 capitalize">
                    {studentData.paymentStatus || "Approved"}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1">
                  <span className="text-[11px] md:text-xs text-gray-600 dark:text-gray-400 font-medium">
                    Last paid on
                  </span>
                  <span className="font-medium text-xs md:text-sm text-gray-900 dark:text-white">
                    {formatDate(studentData.paid_on) || "Not Assigned"}
                  </span>
                </div>
              </CardContent>
            </Card>

            {/* Compact Account Information */}
            <Card className="shadow-md hover:shadow-lg transition-shadow p-0 bg-gradient-to-br from-indigo-50/80 via-blue-50/60 to-cyan-50/80 dark:from-gray-900/90 dark:via-gray-800/90 dark:to-gray-900/90">
              <CardHeader className="bg-gradient-to-r from-indigo-600 via-blue-500 to-cyan-600 py-4 md:py-5 px-4 md:px-6 m-0 rounded-t-lg border-0">
                <CardTitle className="flex items-center gap-2 text-sm md:text-base text-white">
                  <Shield className="h-4 w-4 text-white" />
                  Account Information
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 md:p-6 !mt-0 !pt-0">
                <div className="grid grid-cols-2 gap-4 md:gap-6">
                  <div>
                    <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Status
                    </p>
                    <p className="font-semibold text-xs md:text-sm text-emerald-600 dark:text-emerald-400 capitalize">
                      {studentData.status || "Active"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] md:text-xs text-gray-500 dark:text-gray-400 mb-1">
                      Valid Until
                    </p>
                    <p className="font-medium text-xs md:text-sm text-gray-900 dark:text-white">
                      {formatDate(studentData.validUntil)}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* Bus Pass QR Modal */}
      {showQRModal && (
        <StudentQRDisplay
          isOpen={showQRModal}
          onClose={() => setShowQRModal(false)}
          studentUid={studentData.uid || currentUser?.uid || ""}
          studentName={studentData.fullName || studentData.name || "Student"}
          enrollmentId={studentData.enrollmentId}
          busNumber={studentData.busId || studentData.busId}
          routeName={studentData.routeId || studentData.routeId}
          validUntil={studentData.validUntil}
          isActive={hasTransportEntitlement(studentData)}
        />
      )}

      {/* Profile Image Update Modal — lazily mounted only when opened */}
      {showProfileUpdateModal && (
        <ProfileImageUpdateModal
          isOpen={showProfileUpdateModal}
          onClose={() => setShowProfileUpdateModal(false)}
          currentImageUrl={studentData.profilePhotoUrl}
          onConfirm={handleProfileImageUpdate}
          requiresApproval={true}
        />
      )}
    </div>
  );
}
