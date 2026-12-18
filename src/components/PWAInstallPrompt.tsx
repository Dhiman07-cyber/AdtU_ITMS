"use client";

import { Button } from "@/components/ui/button";
import { APP_NAME } from "@/lib/app-config";
import { Download,Smartphone,Sparkles,X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect,useState } from "react";

export default function PWAInstallPrompt() {
  const pathname = usePathname();
  const [showPrompt, setShowPrompt] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isDevelopment, setIsDevelopment] = useState(false);

  useEffect(() => {
    // Check if we're in development mode
    setIsDevelopment(process.env.NODE_ENV === 'development' || window.location.hostname === 'localhost');

    // Only show on landing page ("/")
    if (pathname !== "/") {
      setShowPrompt(false);
      return;
    }

    // PWA Install Prompt Setup

    // Auto-show prompt on landing page load
    const timer = setTimeout(() => {
      const dismissed = sessionStorage.getItem("pwa-install-dismissed");
      if (!dismissed) {
        setShowPrompt(true);
      } else {
        console.log('📱 PWA Install Prompt: Already dismissed');
      }
    }, 1000); // Show after 1 second

    // Auto-hide after 10 seconds
    const hideTimer = setTimeout(() => {
      setShowPrompt(false);
    }, 11000); // Hide after 11 seconds total

    const handler = (e: Event) => {
      // In development / localhost, do not call preventDefault to avoid Chrome warning:
      // "Banner not shown: beforeinstallpromptevent.preventDefault() called."
      if (process.env.NODE_ENV === 'development' || window.location.hostname === 'localhost') {
        setDeferredPrompt(e);
        return;
      }

      // Prevent the mini-infobar from appearing on mobile in production
      e.preventDefault();
      // Save the event so it can be triggered later
      setDeferredPrompt(e);
    };

    window.addEventListener("beforeinstallprompt", handler);

    // Check if already installed (but don't prevent showing in development)
    if (window.matchMedia("(display-mode: standalone)").matches && !isDevelopment) {
      // Already installed
      setShowPrompt(false);
    }

    return () => {
      clearTimeout(timer);
      clearTimeout(hideTimer);
      window.removeEventListener("beforeinstallprompt", handler);
    };
  }, [pathname, isDevelopment]);

  const handleInstall = async () => {
    // Install button clicked

    if (deferredPrompt) {
      // Show the install prompt (production mode)
      try {
        deferredPrompt.prompt();

        // Wait for the user to respond to the prompt
        const { outcome } = await deferredPrompt.userChoice;

        if (outcome === "accepted") {
          console.log("PWA Install Prompt: User accepted the install");
        } else {
          console.log("PWA Install Prompt: User dismissed the install");
        }

        // Clear the deferredPrompt
        setDeferredPrompt(null);
        setShowPrompt(false);
      } catch (error) {
        console.error('Error showing install prompt:', error);
      }
      // Development fallback handled silently
      setShowPrompt(false);
    } else {
      console.log('📱 PWA Install Prompt: No install prompt available');
      setShowPrompt(false);
    }
  };

  const handleDismiss = () => {
    sessionStorage.setItem("pwa-install-dismissed", "true");
    setShowPrompt(false);
  };

  if (!showPrompt) return null;

  return (
    <div className="fixed bottom-4 left-4 right-4 md:left-auto md:right-6 md:bottom-6 z-[9999] md:max-w-sm animate-in slide-in-from-bottom-10 duration-500 fade-in-0">
      <div className="relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl overflow-hidden">
        <div className="flex items-start gap-4">
          <div className="relative shrink-0">
            <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center border border-slate-200 dark:border-slate-700 overflow-hidden">
              <img src="/adtu-itms-logo.png" alt={APP_NAME} className="w-9 h-9 object-contain" />
            </div>
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex justify-between items-start gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                  Install {APP_NAME}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  Faster access &amp; real-time tracking
                </p>
              </div>
              <button
                onClick={handleDismiss}
                className="text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-white transition-colors p-1 -mr-1 -mt-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2.5 mt-3.5">
              <Button
                size="sm"
                onClick={handleInstall}
                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white shadow-sm border-0 rounded-lg h-9 font-semibold text-xs transition-colors"
              >
                <Download className="h-3.5 w-3.5 mr-1.5" />
                Install Now
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={handleDismiss}
                className="px-3 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 h-9 rounded-lg transition-colors"
              >
                Later
              </Button>
            </div>
          </div>
        </div>

        <div className="absolute bottom-0 left-0 w-full h-[3px] bg-slate-100 dark:bg-slate-800">
          <div className="h-full bg-blue-600 animate-[progress_10s_linear_forwards] origin-left"></div>
        </div>
      </div>
    </div>
  );
}