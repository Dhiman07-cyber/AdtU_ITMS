'use client';

import React, { useEffect, useState } from 'react';

/**
 * Lightweight AdtU Logo Loader
 * Core session / initial boot loading UI for ADTU ITMS
 */
export function AdtuLogoLoader({
  size = "md",
}: {
  size?: "sm" | "md" | "lg";
}) {
  const sizeClass =
    size === "sm"
      ? "h-10 w-10"
      : size === "lg"
        ? "h-20 w-20 sm:h-24 sm:w-24"
        : "h-14 w-14 sm:h-16 sm:w-16";

  return (
    <div className="relative flex items-center justify-center select-none" aria-label="Loading ADTU ITMS" role="status">
      <img
        src="/adtu-new-logo.svg"
        alt="AdtU Logo"
        width={64}
        height={64}
        decoding="async"
        className={`${sizeClass} object-contain animate-pulse`}
      />
    </div>
  );
}

/**
 * Premium Page Content Loader (AdtU Logo Only)
 * Core loading UI for ADTU Bus Services
 */
export function PremiumPageLoader({
  noWrapper = false,
  fullScreen = false,
  className = "",
  maxDurationMs = 4500,
  onTimeout,
  fallback,
}: {
  message?: string;
  subMessage?: string;
  noWrapper?: boolean;
  fullScreen?: boolean;
  className?: string;
  maxDurationMs?: number;
  onTimeout?: () => void;
  fallback?: React.ReactNode;
}) {
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (!maxDurationMs) return;
    const timer = setTimeout(() => {
      setTimedOut(true);
      onTimeout?.();
    }, maxDurationMs);
    return () => clearTimeout(timer);
  }, [maxDurationMs, onTimeout]);

  if (timedOut && fallback) return <>{fallback}</>;

  const content = <AdtuLogoLoader size="lg" />;

  if (noWrapper) return content;

  return (
    <div
      className={`flex flex-col items-center justify-center w-full p-6 text-center relative overflow-hidden ${
        fullScreen
          ? 'fixed inset-0 min-h-dvh bg-[#FFF6F3] dark:bg-slate-950 z-50'
          : 'min-h-[calc(100dvh-48px)] flex-grow bg-[#FFF6F3] dark:bg-transparent'
      } ${className}`}
    >
      <div className="w-full flex flex-col items-center justify-center relative z-10">
        {content}
      </div>
    </div>
  );
}

/**
 * Mobile Typewriter Loader
 */
export function MobileTypewriterLoader({
  className = "",
  fullScreen = true,
}: {
  className?: string;
  fullScreen?: boolean;
}) {
  const [displayText, setDisplayText] = useState('');
  const [phraseIndex, setPhraseIndex] = useState(0);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    const phrases = ["Salvaging Details...", "Striving Information..."];
    const currentPhrase = phrases[phraseIndex];
    let timer: NodeJS.Timeout;

    if (!isDeleting) {
      if (displayText.length < currentPhrase.length) {
        timer = setTimeout(() => {
          setDisplayText(currentPhrase.slice(0, displayText.length + 1));
        }, 90);
      } else {
        timer = setTimeout(() => {
          setIsDeleting(true);
        }, 1800);
      }
    } else {
      if (displayText.length > 0) {
        timer = setTimeout(() => {
          setDisplayText(currentPhrase.slice(0, displayText.length - 1));
        }, 60);
      } else {
        setIsDeleting(false);
        setPhraseIndex((prev) => (prev + 1) % phrases.length);
      }
    }

    return () => clearTimeout(timer);
  }, [displayText, isDeleting, phraseIndex]);

  return (
    <div
      className={`flex flex-col items-center justify-center w-full p-6 relative z-50 ${
        fullScreen ? 'fixed inset-0 bg-[#05060e] min-h-dvh' : 'min-h-[250px]'
      } ${className}`}
    >
      <div className="flex flex-col items-center gap-6 max-w-[280px] w-full text-center">
        <div>
          <img
            src="/adtu-new-logo.svg"
            alt="AdtU Logo"
            className="w-36 h-auto object-contain"
            loading="eager"
            fetchPriority="high"
          />
        </div>
        <div className="relative">
          <div className="w-10 h-10 sm:w-12 sm:h-12 border-3 sm:border-4 border-gray-200 dark:border-gray-700 rounded-full animate-spin border-t-blue-600"></div>
        </div>
        <div className="h-5 flex items-center justify-center">
          <span className="text-sm font-semibold text-slate-300 tracking-wide font-mono flex items-center">
            {displayText}
            <span className="inline-block w-[1.5px] h-3 ml-1 bg-blue-500 animate-pulse" />
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Full Screen Loading Overlay
 */
export function FullScreenLoader({ message: _message }: { message?: string }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs"
      data-nextjs-scroll-focus-boundary
    >
      <AdtuLogoLoader size="lg" />
    </div>
  );
}

/**
 * Inline Button Loading
 */
export function ButtonLoader({ text = "Processing..." }: { text?: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="w-4 h-4 border-2 border-white/30 rounded-full animate-spin border-t-white"></div>
      <span>{text}</span>
    </div>
  );
}

/**
 * Table Loading Skeleton
 */
export function TableLoader({ rows = 5, columns = 6, className = "" }: { rows?: number; columns?: number; className?: string }) {
  return <TableRowLoader rows={rows} className={className} />;
}

/**
 * Unified Table Row Loading Skeleton (Single Animation Per Row)
 * Replaces separate per-column/per-field boxes with a single cohesive row animation.
 */
export function TableRowLoader({ rows = 6, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`space-y-3 w-full ${className}`}>
      {Array.from({ length: rows }).map((_, rowIndex) => (
        <div
          key={rowIndex}
          className="h-12 w-full rounded-xl bg-slate-200/50 dark:bg-slate-900/60 border border-slate-200/60 dark:border-slate-800/60 animate-pulse relative overflow-hidden"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-transparent via-slate-300/30 dark:via-white/[0.04] to-transparent" />
        </div>
      ))}
    </div>
  );
}

/**
 * Card Loading Skeleton
 */
export function CardLoader() {
  return (
    <div className="bg-white dark:bg-gray-900 p-6 rounded-lg shadow animate-pulse">
      <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-1/3 mb-4" />
      <div className="h-8 bg-gray-200 dark:bg-gray-800 rounded w-1/2" />
    </div>
  );
}

/**
 * Minimal Spinner
 */
export function MiniLoader({ className = "" }: { className?: string }) {
  return (
    <div
      className={`w-4 h-4 border-2 border-gray-300 dark:border-gray-600 rounded-full animate-spin border-t-blue-600 ${className}`}
    ></div>
  );
}

/**
 * Page Content Loader
 */
export function PageLoader({ message: _message }: { message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[calc(100dvh-48px)] flex-grow w-full">
      <AdtuLogoLoader size="lg" />
    </div>
  );
}

/**
 * Metric Card Skeleton (KPI Card)
 */
export function MetricCardSkeleton() {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-white/5 bg-slate-900/40 p-5 backdrop-blur-md animate-pulse">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="h-4 w-28 bg-white/10 rounded-md" />
        <div className="h-9 w-9 bg-white/10 rounded-xl" />
      </div>
      <div className="h-7 w-20 bg-white/15 rounded-md mb-2" />
      <div className="h-3 w-32 bg-white/5 rounded-md" />
    </div>
  );
}

/**
 * Chart Skeleton
 */
export function ChartSkeleton({ height = 280 }: { height?: number }) {
  return (
    <div
      style={{ height }}
      className="w-full rounded-2xl border border-white/5 bg-slate-900/40 p-6 backdrop-blur-md animate-pulse flex flex-col justify-between"
    >
      <div className="flex justify-between items-center mb-4">
        <div className="h-5 w-36 bg-white/10 rounded-md" />
        <div className="h-4 w-20 bg-white/5 rounded-md" />
      </div>
      <div className="flex-1 flex items-end gap-3 pt-6 pb-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className="flex-1 bg-white/10 rounded-t-lg transition-all"
            style={{ height: `${20 + ((i * 17) % 70)}%` }}
          />
        ))}
      </div>
      <div className="h-3 w-full bg-white/5 rounded mt-3" />
    </div>
  );
}

/**
 * Map Container Skeleton
 */
export function MapContainerSkeleton({ className = "h-[450px]" }: { className?: string }) {
  return (
    <div className={`w-full rounded-3xl border border-white/10 bg-slate-950/60 backdrop-blur-md flex flex-col items-center justify-center relative overflow-hidden animate-pulse ${className}`}>
      <div className="absolute inset-0 bg-gradient-to-tr from-blue-500/5 via-indigo-500/5 to-purple-500/5" />
      <div className="relative z-10 flex flex-col items-center gap-3 text-center">
        <div className="w-12 h-12 rounded-full border-2 border-blue-400/30 flex items-center justify-center">
          <div className="w-3 h-3 rounded-full bg-blue-500 animate-ping" />
        </div>
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Loading Transit Map...</p>
      </div>
    </div>
  );
}

/**
 * Module Error Fallback with Retry (Stage E — Isolated Errors)
 */
export function ModuleErrorFallback({
  title = "Failed to load section",
  error,
  onRetry,
}: {
  title?: string;
  error?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div className="w-full rounded-2xl border border-rose-500/20 bg-rose-950/10 p-5 backdrop-blur-md flex flex-col sm:flex-row items-center justify-between gap-4">
      <div className="space-y-1 text-center sm:text-left">
        <p className="text-sm font-semibold text-rose-300">{title}</p>
        <p className="text-xs text-rose-200/70">{error || "A temporary network error occurred."}</p>
      </div>
      {onRetry && (
        <button
          onClick={onRetry}
          className="px-4 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-xs font-semibold border border-rose-500/30 transition-colors"
        >
          Retry
        </button>
      )}
    </div>
  );
}

/**
 * Unified Form Page Skeleton (Add / Edit / Update pages)
 * Renders the exact form container structure immediately with row-wise field skeletons.
 */
export function FormPageSkeleton({
  title,
  subtitle,
  rows = 5,
}: {
  title?: string;
  subtitle?: string;
  rows?: number;
}) {
  return (
    <div className="itms-admin-form-container space-y-4">
      <div className="itms-page-header-container">
        <div className="flex justify-between items-center mb-4">
          <div className="space-y-1.5">
            {title ? (
              <h1 className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-foreground leading-tight pb-1">
                {title}
              </h1>
            ) : (
              <div className="h-8 w-48 rounded-lg bg-slate-200 dark:bg-zinc-800 animate-pulse" />
            )}
            {subtitle ? (
              <p className="text-muted-foreground text-xs sm:text-sm">{subtitle}</p>
            ) : (
              <div className="h-4 w-64 rounded bg-slate-200/70 dark:bg-zinc-800/60 animate-pulse" />
            )}
          </div>
          <div className="h-8 w-20 rounded-lg bg-slate-200 dark:bg-zinc-800 animate-pulse" />
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#0E0F12]/90 p-5 sm:p-8 space-y-5 shadow-sm">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
          {Array.from({ length: rows * 2 }).map((_, i) => (
            <div key={i} className="space-y-2 animate-pulse">
              <div className="h-3.5 w-24 rounded bg-slate-200/80 dark:bg-zinc-800/80" />
              <div className="h-10 w-full rounded-lg bg-slate-200/50 dark:bg-zinc-900/80 border border-slate-200/60 dark:border-zinc-800/60" />
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-3 pt-4 border-t border-slate-200/60 dark:border-zinc-800/60">
          <div className="h-9 w-24 rounded-lg bg-slate-200 dark:bg-zinc-800 animate-pulse" />
          <div className="h-9 w-32 rounded-lg bg-slate-200 dark:bg-zinc-800 animate-pulse" />
        </div>
      </div>
    </div>
  );
}

/**
 * Unified List Page Skeleton (Feedback, Notifications, Applications, Tables)
 * Renders header + filter bar + row-wise skeletons.
 */
export function ListPageSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="itms-admin-container space-y-5 pb-16">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2 animate-pulse">
          <div className="h-8 w-52 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
          <div className="h-4 w-72 rounded bg-slate-200/70 dark:bg-zinc-800/50" />
        </div>
        <div className="hidden sm:flex gap-2 animate-pulse">
          <div className="h-9 w-24 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
          <div className="h-9 w-28 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
        </div>
      </div>
      <div className="h-12 w-full rounded-xl bg-slate-200/50 dark:bg-zinc-900/60 border border-slate-200/60 dark:border-zinc-800/60 animate-pulse" />
      <TableRowLoader rows={rows} />
    </div>
  );
}

/**
 * Unified Detail / View Page Skeleton
 */
export function DetailPageSkeleton() {
  return (
    <div className="itms-admin-container space-y-6 pb-16">
      <div className="flex items-center justify-between gap-4 animate-pulse">
        <div className="space-y-2">
          <div className="h-8 w-48 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
          <div className="h-4 w-64 rounded bg-slate-200/70 dark:bg-zinc-800/50" />
        </div>
        <div className="h-9 w-24 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="h-64 rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/60 animate-pulse" />
        <div className="h-64 rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/60 animate-pulse" />
      </div>
      <TableRowLoader rows={4} />
    </div>
  );
}

/**
 * Next.js 16 Default Loading Export
 * Automatic Suspense fallback for App Router route navigations.
 * Uses structural row-wise skeleton instead of a blocking spinner.
 */
export default function Loading() {
  return <ListPageSkeleton rows={6} />;
}
