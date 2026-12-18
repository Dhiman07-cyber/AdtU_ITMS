"use client";

import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function StudentApplyPage() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !currentUser) {
      router.push('/login');
      return;
    }

    // Redirect to main apply page
    if (!loading && currentUser) {
      router.push('/apply');
    }
  }, [currentUser, userData, loading, router]);

  return (
    <div className="w-full max-w-4xl mx-auto px-4 pt-20 pb-12 space-y-6 animate-pulse">
      <div className="h-24 rounded-2xl bg-slate-200/60 dark:bg-zinc-800/60" />
      <div className="h-80 rounded-2xl bg-slate-200/40 dark:bg-zinc-900/50 border border-slate-200/60 dark:border-zinc-800/60" />
    </div>
  );
}
