"use client";

import StudentAccessBlockScreen from '@/components/StudentAccessBlockScreen';
import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

interface StudentAuthWrapperProps {
  children: React.ReactNode;
}

/**
 * Wrapper component that ensures user is an authenticated student.
 * If admin has revoked or suspended access, all screens (dashboard, pass, profile, etc.) are blocked.
 */
export default function StudentAuthWrapper({ children }: StudentAuthWrapperProps) {
  const { userData, loading, signOut } = useAuth();
  const router = useRouter();

  useEffect(() => {
    // If not a student, redirect to appropriate dashboard
    if (!loading && userData && userData.role !== 'student') {
      router.push(`/${userData.role}`);
    }
  }, [userData, loading, router]);

  // Loading state: render lightweight structural skeleton so FCP/LCP aren't blocked by blank frames
  if (loading) {
    return (
      <div className="flex-1 w-full bg-[#FFF6F3] dark:bg-[#0a0f1f] pt-16 sm:pt-20 pb-20 px-3.5 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6 animate-pulse">
          <div className="h-36 sm:h-40 rounded-2xl md:rounded-3xl bg-white/80 dark:bg-gray-900/90 border border-rose-100/60 dark:border-white/10" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 md:gap-6">
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
          </div>
        </div>
      </div>
    );
  }

  // Not authenticated
  if (!userData) {
    return null; // Auth context will handle redirect
  }

  // Check if admin has revoked/suspended access
  const isRevoked =
    userData.role === 'student' &&
    userData.status &&
    ['suspended', 'inactive', 'revoked'].includes(userData.status);

  if (isRevoked) {
    return (
      <StudentAccessBlockScreen
        validUntil={(userData as any)?.validUntil ?? null}
        studentName={(userData as any)?.fullName || (userData as any)?.name || 'Student'}
        reason="inactive_status"
        onLogout={signOut}
        deadlineConfig={null}
      />
    );
  }

  return <>{children}</>;
}
