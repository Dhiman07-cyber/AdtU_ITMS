"use client";

import { cn } from "@/lib/utils";
import { Home,MapPin,QrCode,RefreshCcw,User } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode } from "react";
import StudentAuthWrapper from "./StudentAuthWrapper";

interface StudentLayoutProps {
  children: ReactNode;
}

export default function StudentLayout({ children }: StudentLayoutProps) {
  const pathname = usePathname();
  const router = useRouter();

  // Stable 5-item navigation destinations to eliminate Cumulative Layout Shift (CLS).
  // Dynamically adding/removing items on async entitlement caused tabs to jump from 3 to 5 on load.
  // Access control is enforced canonically at route-level via TransportEntitlementGuard.
  const navItems = [
    { href: "/student", icon: Home, label: "Dashboard" },
    { href: "/student/track-bus", icon: MapPin, label: "Track Bus" },
    { href: "/student/bus-pass", icon: QrCode, label: "Bus Pass" },
    { href: "/student/renew", icon: RefreshCcw, label: "Renewal" },
    { href: "/student/profile", icon: User, label: "Profile" },
  ];

  const isDashboard = pathname === '/student';
  const isBusPass = pathname === '/student/bus-pass';

  return (
    <StudentAuthWrapper>
      <div className={cn(
        "flex-1 flex flex-col w-full max-w-full min-w-0 bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-slate-100 transition-colors duration-200",
        isDashboard ? "pb-0" : isBusPass ? "h-[calc(100dvh-48px)] max-h-[calc(100dvh-48px)] pb-14 md:pb-0 overflow-hidden" : "pb-16 md:pb-0"
      )}>
        {children}
      </div>

      {/* Premium Bottom Navigation - Mobile Only - Sleek 120Hz Fluid Design */}
      <nav 
        className="fixed bottom-0 left-0 right-0 md:hidden z-40 transition-transform duration-300 data-[hidden=true]:translate-y-full touch-manipulation" 
        id="student-bottom-nav"
        data-bottom-nav="true"
        style={{ bottom: 0, touchAction: 'manipulation' }}
      >
        {/* Glassmorphism Container with Hardware Acceleration & Safe Area Inset Support */}
        <div className="bg-white/95 dark:bg-[#0E0F12]/98 backdrop-blur-2xl border-t border-rose-200/80 dark:border-white/10 shadow-[0_-4px_20px_rgba(244,63,94,0.08)] dark:shadow-lg transform-gpu pb-[env(safe-area-inset-bottom,0px)]">
          <div className="flex justify-around items-center px-1.5 py-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const allNavHrefs = navItems.map(i => i.href);
              const isActive = pathname === item.href || (
                item.href !== "/student" &&
                pathname?.startsWith(item.href) &&
                !allNavHrefs.some(h => h !== item.href && h.startsWith(item.href) && pathname?.startsWith(h))
              );

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={true}
                  onPointerDown={() => router.prefetch(item.href)}
                  onTouchStart={() => router.prefetch(item.href)}
                  className="relative flex flex-col items-center justify-center gap-0.5 flex-1 py-0.5 group active:scale-95 transition-transform touch-manipulation select-none cursor-pointer"
                  style={{ touchAction: 'manipulation' }}
                >
                  {/* Icon Container with Crisp Active State */}
                  <div className={cn(
                    "relative flex items-center justify-center w-8.5 h-8.5 rounded-xl transition-all duration-200",
                    isActive
                      ? "bg-rose-50 text-rose-600 shadow-sm border border-rose-200/50 dark:bg-blue-600 dark:text-white dark:border-transparent dark:shadow-md dark:shadow-blue-600/25"
                      : "bg-transparent text-gray-500 dark:text-gray-400 group-hover:text-rose-600 dark:group-hover:text-blue-400"
                  )}>
                    <Icon className="h-4.5 w-4.5 transition-transform duration-200" />
                  </div>

                  {/* Label with Enhanced Typography */}
                  <span className={cn(
                    "text-[10px] tracking-tight transition-colors duration-200",
                    isActive
                      ? "text-rose-600 dark:text-blue-400 font-bold"
                      : "text-gray-500 dark:text-gray-400 font-medium"
                  )}>
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </nav>
    </StudentAuthWrapper>
  );
}







