"use client";

import { cn } from "@/lib/utils";
import { Home,Navigation,QrCode,User,Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode } from "react";

interface DriverLayoutProps {
  children: ReactNode;
}

export default function DriverLayout({ children }: DriverLayoutProps) {
  const pathname = usePathname();
  const router = useRouter();

  const navItems = [
    { href: "/driver", icon: Home, label: "Dashboard" },
    { href: "/driver/live-tracking", icon: Navigation, label: "Start Trip" },
    { href: "/driver/scan-pass", icon: QrCode, label: "Scan Pass" },
    { href: "/driver/students", icon: Users, label: "Students" },
    { href: "/driver/profile", icon: User, label: "Profile" },
  ];

  const isDashboard = pathname === '/driver';
  const isUnscrollableDriverPage = pathname === '/driver/live-tracking' || pathname === '/driver/scan-pass';

  return (
    <>
      <div className={cn(
        "flex-1 flex flex-col w-full max-w-full min-w-0 bg-[#F8FAFC] dark:bg-[#0A0D16] text-slate-900 dark:text-slate-100",
        isDashboard ? "pt-12 pb-0" : isUnscrollableDriverPage ? "pt-12 h-[calc(100dvh-48px)] max-h-[calc(100dvh-48px)] overflow-hidden pb-14 md:pb-0" : "pt-12 pb-16 md:pb-0"
      )}>
        {children}
      </div>

      {/* Premium Bottom Navigation - Mobile Only - Sleek 120Hz Fluid Design */}
      <nav 
        className="fixed bottom-0 left-0 right-0 md:hidden z-40 transition-transform duration-300 data-[hidden=true]:translate-y-full touch-manipulation"
        id="driver-bottom-nav"
        data-bottom-nav="true"
        style={{ bottom: 0, touchAction: 'manipulation' }}
      >
        {/* Glassmorphism Container & Safe Area Inset Support */}
        <div className="bg-white/95 dark:bg-[#0E0F12]/98 backdrop-blur-md border-t border-gray-200/60 dark:border-white/10 shadow-lg transform-gpu pb-[env(safe-area-inset-bottom,0px)]">
          <div className="flex justify-around items-center px-1.5 py-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const allNavHrefs = navItems.map(i => i.href);
              const isActive = pathname === item.href || (
                item.href !== "/driver" &&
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
                  className="relative flex flex-col items-center justify-center gap-0.5 flex-1 min-h-[48px] py-1 group active:scale-95 transition-transform touch-manipulation select-none cursor-pointer"
                  style={{ touchAction: 'manipulation' }}
                >
                  {/* Icon Container with Crisp Active State */}
                  <div className={cn(
                    "relative flex items-center justify-center w-8.5 h-8.5 rounded-xl transition-all duration-200",
                    isActive
                      ? "bg-blue-600 text-white shadow-md shadow-blue-600/25"
                      : "bg-transparent text-gray-600 dark:text-gray-400 group-hover:text-blue-600 dark:group-hover:text-blue-400"
                  )}>
                    <Icon className="h-4.5 w-4.5 transition-transform duration-200" />
                  </div>

                  {/* Label with Enhanced Typography */}
                  <span className={cn(
                    "text-[10px] tracking-tight transition-colors duration-200",
                    isActive
                      ? "text-blue-600 dark:text-blue-400 font-semibold"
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
    </>
  );
}


