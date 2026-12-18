"use client";

import { useAuth } from "@/contexts/auth-context";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function ProfileRedirect() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;

    if (!currentUser) {
      router.replace('/login');
      return;
    }

    if (userData?.role) {
      router.replace(`/${userData.role}/profile`);
    }
  }, [currentUser, userData, loading, router]);

  return (
    <div className="flex-1 bg-gray-50 dark:bg-gray-950 py-4 sm:py-8 px-2 sm:px-4 pb-24 animate-pulse">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="h-56 sm:h-64 rounded-3xl bg-white/60 dark:bg-gray-900/60 border border-gray-200/50 dark:border-gray-800/50" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-72 rounded-2xl bg-white/60 dark:bg-gray-900/60 border border-gray-200/50 dark:border-gray-800/50" />
          <div className="h-72 rounded-2xl bg-white/60 dark:bg-gray-900/60 border border-gray-200/50 dark:border-gray-800/50" />
        </div>
      </div>
    </div>
  );
}
