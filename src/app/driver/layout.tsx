"use client";

import DriverLayout from "@/components/DriverLayout";
import { PermissionDeniedCard } from '@/components/PermissionDeniedCard';
import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function Layout({ children }: { children: React.ReactNode }) {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;

    const timeout = setTimeout(() => {
      if (!currentUser) {
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('returnUrl', window.location.pathname);
        }
        router.push('/login');
        return;
      }

      if (userData && userData.role !== 'driver') {
        router.push(`/${userData.role}`);
      }
    }, 200);

    return () => clearTimeout(timeout);
  }, [currentUser, userData, loading, router]);

  if (loading || (currentUser && !userData)) {
    return (
      <div className="flex-1 w-full bg-[#F8FAFC] dark:bg-[#0A0D16] pt-16 pb-20 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6 animate-pulse">
          <div className="h-36 sm:h-40 rounded-3xl bg-white/80 dark:bg-gray-900/90 border border-slate-200/80 dark:border-white/10" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
            <div className="h-32 rounded-2xl bg-white/80 dark:bg-gray-900/80 border border-slate-200/80 dark:border-white/10" />
            <div className="h-32 rounded-2xl bg-white/80 dark:bg-gray-900/80 border border-slate-200/80 dark:border-white/10" />
            <div className="h-32 rounded-2xl bg-white/80 dark:bg-gray-900/80 border border-slate-200/80 dark:border-white/10" />
            <div className="h-32 rounded-2xl bg-white/80 dark:bg-gray-900/80 border border-slate-200/80 dark:border-white/10" />
          </div>
        </div>
      </div>
    );
  }

  if (!currentUser || userData?.role !== 'driver') {
    return null;
  }

  if (userData.status && userData.status !== 'active') {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <PermissionDeniedCard
          title="Driver Access Suspended"
          description="Your driver account access has been temporarily deactivated or suspended by an administrator. Please contact the transport office."
          actionName="Driver Portal Access"
          showGoBack={false}
        />
      </div>
    );
  }

  return <DriverLayout>{children}</DriverLayout>;
}
