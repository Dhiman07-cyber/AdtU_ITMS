"use client";

import { SignOutButton } from "@/components/signout-button";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_NAME } from '@/config/runtime';
import { useAuth } from "@/contexts/auth-context";
import { useNotifications } from '@/contexts/NotificationContext';
import { useTransportEntitlement } from "@/hooks/useTransportEntitlement";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { cn } from "@/lib/utils";
import {
	ArrowLeftRight,
	Bell,
	Bus,
	ChevronRight,
	ClipboardCheck,
	GraduationCap,
	LayoutDashboard,
	LogOut,
	Map,
	MapPin,
	Menu,
	MessageCircle,
	QrCode,RefreshCcw,
	Settings2,
	ShieldCheck,
	User,
	UserCog,
	X
} from "lucide-react";
import Link from "next/link";
import { usePathname,useRouter } from "next/navigation";
import React,{ useEffect,useState } from "react";

interface NavbarProps {
  onMenuToggle?: () => void;
  isSidebarOpen?: boolean;
}

interface MobileRoute {
  label: string;
  href: string;
  icon: any;
  color: string;
}

const Navbar = React.memo(function Navbar({ onMenuToggle, isSidebarOpen = false }: NavbarProps) {
  const { currentUser, userData, needsApplication } = useAuth();
  // Phase 3 — gate transport nav items (Track Bus / My Pass) by canonical entitlement.
  const { entitled: transportEntitled } = useTransportEntitlement();
  const googleProvider = currentUser?.providerData?.find(p => p.providerId === 'google.com');
  const rawGoogleName = googleProvider?.displayName || currentUser?.displayName;
  const googleName = (rawGoogleName && !rawGoogleName.includes('@'))
    ? rawGoogleName
    : (userData?.fullName || userData?.name || "User");
  const router = useRouter();
  const pathname = usePathname();
  const appName = APP_NAME;
  const { unreadCount } = useNotifications();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSignOutDialogOpen, setIsSignOutDialogOpen] = useState(false);

  const isAdminArea = pathname?.startsWith('/admin');
  const isModeratorArea = pathname?.startsWith('/moderator');
  const isMobileCapable = isAdminArea || isModeratorArea;

  // Lock background page scroll when mobile hamburger menu is open
  useEffect(() => {
    if (isMobileMenuOpen) {
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
    } else {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    };
  }, [isMobileMenuOpen]);

  // Sync mobile menu state with the parent sidebar toggle if needed
  // However, the user wants to REPLACE the profile dropdown with this menu
  // so we'll use our own state for the profile-triggered menu.

  const getDashboardPath = () => {
    if (needsApplication) return "/apply/form";
    if (userData?.role === 'admin') return "/admin";
    if (userData?.role === 'moderator') return "/moderator";
    if (userData?.role === 'driver') return "/driver";
    if (userData?.role === 'student') return "/student";
    return "/";
  };

  // Define routes for mobile menu
  const getMobileRoutes = (): MobileRoute[] => {
    if (userData?.role === 'admin') {
      return [
        { label: 'Dashboard', href: '/admin', icon: LayoutDashboard, color: 'text-blue-500' },
        { label: 'Students', href: '/admin/students', icon: GraduationCap, color: 'text-indigo-500' },
        { label: 'Drivers', href: '/admin/drivers', icon: UserCog, color: 'text-purple-500' },
        { label: 'Moderators', href: '/admin/moderators', icon: ShieldCheck, color: 'text-pink-500' },
        { label: 'Reassignment Hub', href: '/admin/smart-allocation', icon: ArrowLeftRight, color: 'text-teal-500' },
        { label: 'Buses', href: '/admin/buses', icon: Bus, color: 'text-amber-500' },
        { label: 'Routes', href: '/admin/routes', icon: MapPin, color: 'text-emerald-500' },
        { label: 'Fleet Map', href: '/admin/fleet-map', icon: Map, color: 'text-sky-500' },
        { label: 'Feedback', href: '/admin/feedback', icon: MessageCircle, color: 'text-cyan-500' },
        { label: 'System Config', href: '/admin/sys-renewal-config-x9k2p', icon: Settings2, color: 'text-slate-400' },
      ];
    }
    if (userData?.role === 'moderator') {
      return [
        { label: 'Dashboard', href: '/moderator', icon: LayoutDashboard, color: 'text-blue-500' },
        { label: 'Students', href: '/moderator/students', icon: GraduationCap, color: 'text-indigo-500' },
        { label: 'Drivers', href: '/moderator/drivers', icon: UserCog, color: 'text-purple-500' },
        { label: 'Reassignment Hub', href: '/moderator/smart-allocation', icon: ArrowLeftRight, color: 'text-teal-500' },
        { label: 'Buses', href: '/moderator/buses', icon: Bus, color: 'text-amber-500' },
        { label: 'Routes', href: '/moderator/routes', icon: MapPin, color: 'text-emerald-500' },
        { label: 'Fleet Map', href: '/moderator/fleet-map', icon: Map, color: 'text-sky-500' },
        { label: 'Feedback', href: '/moderator/feedback', icon: MessageCircle, color: 'text-cyan-500' },
      ];
    }
    if (userData?.role === 'driver') {
      return [
        { label: 'Dashboard', href: '/driver', icon: LayoutDashboard, color: 'text-blue-500' },
        { label: 'Live Tracking', href: '/driver/live-tracking', icon: MapPin, color: 'text-emerald-500' },
        { label: 'Scan Pass', href: '/driver/scan-pass', icon: QrCode, color: 'text-purple-500' },
        { label: 'My Students', href: '/driver/students', icon: GraduationCap, color: 'text-indigo-500' },
        { label: 'Notifications', href: '/driver/notifications', icon: Bell, color: 'text-red-500' },
      ];
    }
    if (userData?.role === 'student') {
      return [
        { label: 'Dashboard', href: '/student', icon: LayoutDashboard, color: 'text-blue-500' },
        ...(transportEntitled
          ? [
              { label: 'Track Bus', href: '/student/track-bus', icon: MapPin, color: 'text-emerald-500' },
              { label: 'My Pass', href: '/student/bus-pass', icon: QrCode, color: 'text-purple-500' },
            ]
          : []),
        { label: 'Renew Service', href: '/student/renew', icon: RefreshCcw, color: 'text-orange-500' },
        { label: 'Notifications', href: '/student/notifications', icon: Bell, color: 'text-red-500' },
      ];
    }
    return [];
  };

  const mobileRoutes = getMobileRoutes();

  // Close mobile menu on route change
  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [pathname]);

  // Hide bottom nav when mobile menu is open (for all roles)
  useEffect(() => {
    const bottomNavs = document.querySelectorAll('#student-bottom-nav, #driver-bottom-nav, [data-bottom-nav]');
    if (isMobileMenuOpen) {
      bottomNavs.forEach(nav => {
        if (nav instanceof HTMLElement) {
          nav.style.display = 'none';
        }
      });
    } else {
      bottomNavs.forEach(nav => {
        if (nav instanceof HTMLElement) {
          nav.style.display = '';
        }
      });
    }
  }, [isMobileMenuOpen]);

  if (!currentUser) return null;

  return (
    <nav
      className="fixed top-0 left-0 right-0 z-[9999] bg-white dark:bg-neutral-900 border-b border-rose-100/70 dark:border-[rgba(255,255,255,0.06)] shadow-sm transition-colors duration-200"
      role="navigation"
      aria-label="Main navigation"
    >
      <div className="max-w-7xl mx-auto px-2 sm:px-3 lg:px-4">
        <div className="flex items-center justify-between h-12" style={{ minHeight: '48px' }}>
          <div className="flex items-center space-x-1.5 sm:space-x-2">
            {/* App Logo + Name */}
            <Link
              href={getDashboardPath()}
              className="flex items-center space-x-1.5 min-h-[44px] hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent focus-visible:ring-offset-2 focus-visible:ring-offset-theme-bg rounded-lg px-1"
              aria-label={`${appName} - Go to Dashboard`}
            >
              <div className="bg-rose-500/10 dark:bg-blue-500/20 p-1.5 rounded-lg transition-colors">
                <Bus className="h-4 w-4 text-rose-600 dark:text-blue-400" />
              </div>
              <span className="text-sm font-bold text-gray-900 dark:text-white transition-colors">
                {appName}
              </span>
            </Link>
          </div>

          <div className="flex items-center space-x-2 sm:space-x-2.5">
            <div className="hidden md:block">
              <ThemeToggle />
            </div>
            <div className="hidden md:flex items-center">
              <div className="hidden md:block">
              <ThemeToggle />
            </div>
            </div>

            {userData?.role && (
              <Link href={`/${userData.role}/notifications`}>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "relative rounded-full hover:bg-slate-100 dark:hover:bg-white/10 h-10 w-10 sm:h-9 sm:w-9 transition-colors focus-visible:ring-2 focus-visible:ring-rose-500 dark:focus-visible:ring-blue-500",
                    pathname === `/${userData.role}/notifications`
                      ? "bg-rose-500 dark:bg-blue-600 text-white"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  )}
                  title={`Your Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
                  aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
                >
                  <Bell className="h-3.5 w-3.5" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center px-1 py-0.5 text-[9px] font-bold leading-none text-white transform bg-rose-500 dark:bg-red-500 rounded-full min-w-[0.875rem] h-3.5">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </Button>
              </Link>
            )}

            {/* Profile Dropdown / Mobile Menu Toggle */}
            <div className="md:hidden">
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "rounded-full hover:bg-slate-100 dark:hover:bg-white/10 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-colors duration-200 h-10 w-10",
                  isMobileMenuOpen && "bg-slate-100 dark:bg-white/10 text-slate-900 dark:text-white"
                )}
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
                aria-label="Toggle navigation menu"
              >
                {isMobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              </Button>
            </div>

            {/* Desktop Profile Dropdown */}
            <div className="hidden md:block">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full hover:bg-slate-100 dark:hover:bg-white/10 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-transform duration-200 hover:scale-105 h-9 w-9 focus-visible:ring-2 focus-visible:ring-rose-500 dark:focus-visible:ring-blue-500"
                    aria-label="User menu"
                  >
                    <User className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-60 z-[10000] bg-white dark:bg-[#0f1219] text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 shadow-2xl rounded-xl p-1 animate-in fade-in-0 zoom-in-95"
                >
                  <DropdownMenuLabel className="font-normal p-2">
                    <div className="flex items-start space-x-3">
                      <div className="w-8 h-8 bg-gradient-to-br from-rose-500 to-red-600 dark:from-blue-500 dark:to-purple-600 rounded-xl shadow-lg ring-1 ring-black/5 dark:ring-white/20 flex items-center justify-center flex-shrink-0 mt-0.5">
                        <User className="h-4 w-4 text-white" />
                      </div>
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white truncate leading-none">
                          {googleName}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate font-medium">
                          {userData?.email || currentUser?.email}
                        </p>
                        <div className="pt-1">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-rose-100 text-rose-700 border border-rose-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/20 capitalize shadow-sm">
                            {needsApplication ? "New User" : (userData?.role || "User")}
                          </span>
                        </div>
                      </div>
                    </div>
                  </DropdownMenuLabel>

                  {userData?.role && userData.role !== 'admin' && (
                    <>
                      <DropdownMenuSeparator className="bg-slate-200 dark:bg-white/10 mx-1 my-1" />
                      <DropdownMenuItem
                        onClick={() => router.push(`/${userData.role}/profile`)}
                        className="flex items-center gap-3 cursor-pointer mx-1 rounded-lg text-sm text-slate-700 dark:text-slate-200 focus:bg-slate-100 dark:focus:bg-white/10 focus:text-slate-900 dark:focus:text-white transition-colors duration-150 px-3 py-2"
                      >
                        <User className="h-4 w-4 opacity-70 text-slate-600 dark:text-white" />
                        <span className="font-medium">Profile</span>
                      </DropdownMenuItem>
                    </>
                  )}

                  <DropdownMenuSeparator className="bg-slate-200 dark:bg-white/10 mx-1 my-1" />
                  <div className="p-1">
                    <SignOutButton variant="ghost" size="sm" showText={true} />
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </div>

      {/* Full Width Mobile Menu Overlay */}
      {isMobileMenuOpen && (
        <div
          className="md:hidden fixed inset-0 w-full h-[100dvh] z-[100000] overflow-hidden overscroll-contain bg-white dark:bg-[#09090b] text-slate-900 dark:text-white flex flex-col shadow-2xl"
        >
            {/* Profile Section - Prominent, larger header for all roles */}
            <div className="px-6 sm:px-7 py-6 sm:py-7 min-h-[135px] sm:min-h-[145px] border-b border-rose-100/80 dark:border-white/10 bg-rose-50/50 dark:bg-white/[0.04] relative shrink-0 flex items-center transition-colors">
              <div className="absolute top-6 right-6 flex items-center gap-3">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 rounded-full bg-slate-200/70 hover:bg-slate-200 text-slate-700 dark:bg-white/10 dark:hover:bg-white/15 dark:text-white transition-all active:scale-95 shadow-sm border border-slate-300/60 dark:border-white/10"
                  onClick={() => setIsMobileMenuOpen(false)}
                >
                  <X className="h-6 w-6" />
                </Button>
              </div>

              <div className="flex items-center gap-4.5 pr-14 w-full">
                <div className="relative flex-shrink-0">
                  <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-br from-rose-500 via-rose-600 to-indigo-700 dark:from-blue-600 dark:via-blue-700 dark:to-indigo-800 p-[2.5px] shadow-xl border border-white/60 dark:border-white/15">
                    <div className="w-full h-full rounded-full bg-rose-50 dark:bg-blue-950 flex items-center justify-center overflow-hidden">
                      {userData?.role !== 'admin' && (userData?.profilePhotoUrl) && safeImageSrc(userData.profilePhotoUrl, '') ? (
                        <img
                          src={safeImageSrc(userData.profilePhotoUrl, '')}
                          alt={userData?.fullName || userData?.name || "Profile"}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-blue-100 select-none">
                          {(userData?.fullName || userData?.name || googleName || 'U').trim().charAt(0).toUpperCase()}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-1">
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight leading-snug truncate">
                    {googleName}
                  </h2>
                  <p className="text-sm sm:text-base text-slate-500 dark:text-gray-400 font-medium truncate">
                    {userData?.email || currentUser?.email}
                  </p>
                  <div className="flex pt-0.5">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-black bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:bg-blue-500/15 dark:border-blue-500/30 dark:text-blue-300 uppercase tracking-widest shadow-sm">
                      {userData?.role || "Member"}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Navigation Grid/List - Generous, comfortable touch targets for all roles */}
            <div className="flex-1 px-0 py-2 overflow-y-auto no-scrollbar space-y-0.5">
              {mobileRoutes.map((route, idx) => {
                const allMobileHrefs = mobileRoutes.map(r => r.href);
                const isActive = pathname === route.href || (
                  route.href !== `/${userData?.role}` &&
                  pathname?.startsWith(route.href) &&
                  !allMobileHrefs.some(h => h !== route.href && h.startsWith(route.href) && pathname?.startsWith(h))
                );
                const isLast = idx === mobileRoutes.length - 1;

                return (
                  <div key={route.href}>
                    <Link
                      href={route.href}
                      prefetch={true}
                      onTouchStart={() => router.prefetch(route.href)}
                      onPointerDown={() => router.prefetch(route.href)}
                      onClick={() => setIsMobileMenuOpen(false)}
                      className={cn(
                        "group flex items-center justify-between py-3.5 sm:py-4.5 px-5 sm:px-6 transition-colors duration-150",
                        isActive
                          ? "bg-rose-500/10 dark:bg-white/5 border-l-2 border-l-rose-500 dark:border-l-blue-500"
                          : cn("hover:bg-slate-100/70 dark:hover:bg-white/[0.02]", !isLast && "border-b border-slate-100 dark:border-white/[0.04]")
                      )}
                    >
                      <div className="flex items-center gap-3.5 sm:gap-4.5">
                        <div className={cn(
                          "w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center transition-colors duration-150",
                          isActive
                            ? "bg-rose-500/15 text-rose-600 dark:bg-blue-600/20 dark:text-blue-400"
                            : "bg-slate-100 text-slate-500 group-hover:text-slate-800 group-hover:bg-slate-200/70 dark:bg-white/[0.03] dark:text-gray-400 dark:group-hover:text-gray-200 dark:group-hover:bg-white/[0.06]"
                        )}>
                          <route.icon className={cn("h-4.5 w-4.5 sm:h-5 sm:w-5", isActive ? "text-rose-600 dark:text-blue-400" : "text-slate-500 dark:text-gray-400")} />
                        </div>
                        <span className={cn(
                          "text-[15px] sm:text-base font-medium tracking-wide transition-colors",
                          isActive
                            ? "text-rose-600 dark:text-blue-400 font-semibold"
                            : "text-slate-700 group-hover:text-slate-900 dark:text-gray-300 dark:group-hover:text-white"
                        )}>
                          {route.label}
                        </span>
                      </div>
                      <ChevronRight className={cn(
                        "h-4.5 w-4.5 transition-transform duration-150",
                        isActive
                          ? "text-rose-600 dark:text-blue-400 opacity-100"
                          : "text-slate-400 opacity-40 group-hover:opacity-80 -translate-x-1 group-hover:translate-x-0 dark:text-gray-600"
                      )} />
                    </Link>
                  </div>
                );
              })}
            </div>

            {/* Appearance & Sign Out Section */}
            <div className="p-5 sm:p-6 pb-[max(2rem,env(safe-area-inset-bottom,0px))] mt-auto bg-slate-50/90 dark:bg-white/[0.02] border-t border-slate-200/70 dark:border-white/5 shrink-0 flex flex-col justify-center gap-3 transition-colors">
              <ThemeToggle variant="row" />
              <Button
                variant="default"
                size="lg"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  setIsSignOutDialogOpen(true);
                }}
                className="w-full justify-center bg-gradient-to-r from-red-600/90 to-rose-700/90 hover:from-red-600 hover:to-rose-700 text-white rounded-xl py-3.5 h-12 text-base font-bold shadow-md shadow-red-900/20 border border-transparent dark:border-white/5 transition-all active:scale-[0.98] flex items-center gap-2.5"
              >
                <LogOut className="h-4.5 w-4.5" />
                <span>Sign Out</span>
              </Button>

              {/* Branding Footer */}
              <div className="mt-1 flex items-center justify-center gap-2 text-slate-500 dark:text-gray-500">
                <Bus className="h-4 w-4 text-rose-500 dark:text-blue-500/80" />
                <span className="text-[11px] font-black uppercase tracking-[0.2em]">{appName}</span>
                <span className="text-slate-400 dark:text-gray-700">•</span>
                <span className="text-[10px] font-bold text-slate-500 dark:text-gray-600 font-mono">v2.4.0</span>
              </div>
            </div>
          </div>
        )}

      {/* Root-level controlled SignOut dialog to survive mobile menu closing */}
      <SignOutButton
        suppressTrigger
        open={isSignOutDialogOpen}
        onOpenChange={setIsSignOutDialogOpen}
      />
    </nav>
  );
});

export default Navbar;


