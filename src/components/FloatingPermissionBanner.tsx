"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { Bell, MapPin, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

export default function FloatingPermissionBanner() {
  const pathname = usePathname();
  const { userData, currentUser, loading: authLoading } = useAuth();

  const [notificationState, setNotificationState] = useState<NotificationPermission | 'unsupported'>('granted');
  const [geoState, setGeoState] = useState<PermissionState | 'unsupported'>('granted');
  const [dismissed, setDismissed] = useState<boolean>(false);
  const [requesting, setRequesting] = useState(false);
  const [showBlockedGuide, setShowBlockedGuide] = useState(false);

  // Check current permission statuses
  const checkStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;

    // Check Notifications
    if ('Notification' in window) {
      setNotificationState(Notification.permission);
    } else {
      setNotificationState('unsupported');
    }

    // Check Geolocation
    if ('permissions' in navigator && navigator.permissions.query) {
      try {
        const geoPermission = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        setGeoState(geoPermission.state);
        geoPermission.onchange = () => {
          setGeoState(geoPermission.state);
        };
      } catch {
        setGeoState('prompt');
      }
    } else if ('geolocation' in navigator) {
      setGeoState('prompt');
    } else {
      setGeoState('unsupported');
    }
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  // Don't render on public landing / login / legal pages
  const isPublicPage = pathname === '/' || pathname === '/login' || pathname?.startsWith('/(marketing)');
  if (isPublicPage) return null;

  // Strict role check: ONLY show for authenticated students and drivers.
  // Admins, moderators, unauthenticated users, or pending auth loading must NEVER see this banner.
  if (authLoading || !currentUser || !userData) return null;
  if (userData.role !== 'student' && userData.role !== 'driver') return null;

  // Check if both notifications and geolocation are already granted (or unsupported by device)
  const isNotificationSatisfied =
    notificationState === 'granted' || notificationState === 'unsupported';
  const isGeoSatisfied =
    geoState === 'granted' || geoState === 'unsupported';

  // If all permissions are already granted, never show the banner
  if (isGeoSatisfied && (isNotificationSatisfied || notificationState === 'denied')) return null;

  // If user has already dismissed or handled this prompt, never show it again (native mobile app behavior)
  if (dismissed) return null;

  const isBlocked = notificationState === 'denied' || geoState === 'denied';

  const handleDismiss = () => {
    setDismissed(true);
  };

  const handleAllowPermissions = async () => {
    setRequesting(true);
    setShowBlockedGuide(false);

    try {
      // 1. Trigger Native Notification Permission Prompt
      if ('Notification' in window && Notification.permission === 'default') {
        try {
          await Notification.requestPermission();
        } catch (e) {
          console.warn('Native notification request error:', e);
        }
      }

      // 2. Trigger Native Device Geolocation Prompt
      if ('geolocation' in navigator) {
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => resolve(),
            (err) => {
              if (err.code === err.PERMISSION_DENIED) {
                setShowBlockedGuide(true);
              }
              resolve();
            },
            { enableHighAccuracy: true, timeout: 8000 }
          );
        });
      }

      // Re-evaluate permissions after native prompts complete
      await checkStatus();

      // Mark as handled in localStorage like a mobile app (ask once, don't harass)
      try {
        localStorage.setItem('itms_perm_banner_handled', 'true');
        if (currentUser?.uid) {
          localStorage.setItem(`itms_perm_banner_handled_${currentUser.uid}`, 'true');
        }
      } catch {
        /* ignore */
      }
      setDismissed(true);
    } finally {
      setRequesting(false);
    }
  };

  const role = userData.role;

  // Role-specific natural English phrasing
  const roleCopy = {
    driver: {
      title: "Live Trip & Passenger Sync",
      description: "For smooth communication between you and your passengers, please allow location sharing and notifications so your live trip updates stay synchronized.",
    },
    student: {
      title: "Live Pilot & Bus Updates",
      description: "For smooth communication between you and your pilot, it's recommended to allow location and notifications to receive live bus alerts and tracking.",
    },
  };

  const currentCopy = role === 'driver' ? roleCopy.driver : roleCopy.student;

  return (
    <div
      id="floating-permission-banner"
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs pointer-events-auto animate-in fade-in duration-200"
      suppressHydrationWarning
    >
      <div className="relative w-full max-w-sm overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 text-slate-900 dark:text-white">
        <div className="flex flex-col items-center text-center">
          {/* Icon Badge Above */}
          <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-900/50 mb-4">
            {role === 'driver' ? (
              <MapPin className="h-6 w-6" />
            ) : (
              <Bell className="h-6 w-6" />
            )}
          </div>

          {/* Body Content Below */}
          <h3 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
            {currentCopy.title}
          </h3>

          <p className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-xs">
            {currentCopy.description}
          </p>

          {/* Actions */}
          <div className="mt-5 flex flex-col gap-2 w-full">
            <Button
              size="sm"
              onClick={handleAllowPermissions}
              disabled={requesting}
              className="w-full h-9 px-4 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm rounded-xl"
            >
              {requesting ? "Requesting..." : "Allow Permissions"}
            </Button>

            <Button
              size="sm"
              variant="ghost"
              onClick={handleDismiss}
              className="w-full h-9 px-4 text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 dark:bg-rose-950/40 dark:hover:bg-rose-950/60 dark:text-rose-400 dark:border-rose-800/50 rounded-xl"
            >
              Later
            </Button>
          </div>
        </div>

          {/* Close / Dismiss Cross */}
          <button
            onClick={handleDismiss}
            className="absolute top-2.5 right-2.5 p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-zinc-200 dark:hover:bg-zinc-800/80 transition-colors"
            aria-label="Dismiss permission prompt"
          >
            <X className="h-4 w-4" />
          </button>
      </div>
    </div>
  );
}
