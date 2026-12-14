"use client";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  ArrowLeftRight,
  Bell,
  Bus,
  ChevronsLeft,
  ChevronsRight,
  ClipboardList,
  Command,
  GraduationCap,
  IdCard,
  LayoutDashboard,
  LogOut,
  Map,
  MessageSquareQuote,
  QrCode,
  RotateCcw,
  Route as RouteIcon,
  ScrollText,
  Settings,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useSidebar } from "./AppShell";

import { useTheme } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useAuth } from "@/contexts/auth-context";

interface SidebarItem {
  href: string;
  label: string;
  icon: typeof GraduationCap;
  color?: string;
}

interface NavGroup {
  name: string;
  items: SidebarItem[];
}

const adminNavGroups: NavGroup[] = [
  {
    name: "MANAGEMENT",
    items: [
      {
        href: "/admin",
        label: "Dashboard",
        icon: LayoutDashboard,
        color: "text-sky-400",
      },
      {
        href: "/admin/students",
        label: "Students",
        icon: GraduationCap,
        color: "text-blue-400",
      },
      {
        href: "/admin/drivers",
        label: "Drivers",
        icon: IdCard,
        color: "text-indigo-400",
      },
      {
        href: "/admin/moderators",
        label: "Moderators",
        icon: ShieldCheck,
        color: "text-pink-400",
      },
    ],
  },
  {
    name: "FLEET & OPS",
    items: [
      { href: "/admin/buses", label: "Buses", icon: Bus, color: "text-amber-400" },
      { href: "/admin/routes", label: "Routes", icon: RouteIcon, color: "text-emerald-400" },
      { href: "/admin/fleet-map", label: "Fleet Management", icon: Map, color: "text-sky-400" },
    ],
  },
  {
    name: "SYSTEM",
    items: [
      { href: "/admin/notifications", label: "Notifications", icon: Bell, color: "text-rose-400" },
      { href: "/admin/feedback", label: "Feedbacks", icon: MessageSquareQuote, color: "text-cyan-400" },
    ],
  },
];

// Precompute once at module scope — avoids rebuilding this array for every nav item on render
const adminAllHrefs = adminNavGroups.flatMap((group) => group.items.map((i) => i.href));

export default function AdminSidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { collapsed, setCollapsed } = useSidebar();
  const { signOut } = useAuth();
  const { theme } = useTheme();

  // Auto-collapse on small screens if resized below desktop breakpoint
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (window.innerWidth < 1024 && !collapsed) {
          setCollapsed(true);
        }
      }, 150);
    };

    window.addEventListener("resize", handleResize, { passive: true });
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("resize", handleResize);
    };
  }, [collapsed, setCollapsed]);

  return (
    <aside
      style={{
        width: collapsed ? 76 : 220,
        willChange: "width",
        contain: "layout style paint",
        transform: "translate3d(0, 0, 0)",
        backfaceVisibility: "hidden",
        overscrollBehavior: "contain",
      }}
      className={cn(
        "fixed top-0 left-0 bottom-0 z-40 pt-2",
        "border-r transition-colors duration-200",
        "border-[#2A2B2E] bg-[#18191A] dark:border-white/5 dark:bg-[#0B1224]",
        "flex flex-col overflow-hidden overscroll-contain",
        "hidden md:flex",
        "transition-[width] duration-100 ease-linear"
      )}
    >
      {/* Header/Toggle Section */}
      <div
        className={cn(
          "flex items-center px-3 py-2 h-13 shrink-0 border-b border-[#2A2B2E] dark:border-white/5",
          collapsed ? "justify-center" : "justify-between"
        )}
      >
        {!collapsed && (
          <Link
            href="/admin"
            className="flex items-center gap-2.5 group cursor-pointer outline-none"
            title="Open Dashboard"
          >
            <div className="relative">
              <div className="absolute inset-0 bg-blue-500/10 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity" />
              <div className="relative p-1.5 rounded-lg bg-gradient-to-br from-blue-500/15 to-indigo-500/15 border-0 transition-colors">
                <Command className="h-3.5 w-3.5 text-blue-300 dark:text-blue-400 group-hover:scale-110 transition-transform" />
              </div>
            </div>
            <div className="flex flex-col">
              <span className="text-[12px] font-bold leading-none tracking-tight text-zinc-100 group-hover:text-blue-300 transition-colors">
                AdtU ITMS
              </span>
              <span className="text-[10px] font-medium text-zinc-400">
                Admin Panel
              </span>
            </div>
          </Link>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setCollapsed(!collapsed)}
          className="h-6 w-6 rounded-md transition-colors hover:bg-white/10 text-zinc-400 hover:text-white"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="h-3.5 w-3.5" /> : <ChevronsLeft className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {/* Navigation Groups - Comfortable Sizing */}
      <nav
        style={{ overscrollBehavior: "contain" }}
        className={cn(
          "flex-1 overflow-y-auto no-scrollbar py-2.5 overscroll-contain",
          collapsed ? "px-1.5 space-y-2.5" : "px-2.5 space-y-3"
        )}
      >
        {adminNavGroups.map((group) => (
          <div key={group.name} className={cn(
            collapsed ? "space-y-2.5" : "space-y-1"
          )}>
            {!collapsed && (
              <h3
                className={cn(
                  "px-2 text-[9px] uppercase tracking-widest font-bold font-mono text-zinc-400 dark:text-zinc-400",
                  "pt-1.5 pb-0.5"
                )}
              >
                {group.name}
              </h3>
            )}
            <div className={cn(collapsed ? "space-y-2.5" : "space-y-1")}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const smartTab = searchParams?.get("tab");
                const isSmartAlloc = pathname?.startsWith("/admin/smart-allocation");
                const isStudentContext =
                  item.href === "/admin/students" &&
                  (pathname?.startsWith("/admin/applications") ||
                    pathname?.startsWith("/admin/renewal-service") ||
                    pathname?.startsWith("/admin/verification") ||
                    (isSmartAlloc && smartTab !== "drivers" && smartTab !== "buses"));
                const isDriverContext =
                  item.href === "/admin/drivers" && isSmartAlloc && smartTab === "drivers";
                const isBusContext =
                  item.href === "/admin/buses" && isSmartAlloc && smartTab === "buses";
                const isActive =
                  isStudentContext ||
                  isDriverContext ||
                  isBusContext ||
                  pathname === item.href ||
                  (item.href !== "/admin" &&
                    pathname?.startsWith(item.href) &&
                    !adminAllHrefs.some(
                      (h) => h !== item.href && h.startsWith(item.href) && pathname?.startsWith(h)
                    ));

                const linkContent = (
                  <Link
                    href={item.href}
                    prefetch={true}
                    onMouseEnter={() => router.prefetch(item.href)}
                    onPointerDown={() => router.prefetch(item.href)}
                    className={cn(
                      "group relative flex items-center w-full select-none transition-colors",
                      collapsed
                        ? "py-2.5 px-1 rounded-xl flex-col justify-center gap-1.5"
                        : "gap-2.5 px-3 py-1.5 rounded-lg",
                      "text-[12.5px] font-medium outline-none cursor-pointer",
                      isActive
                        ? "text-white bg-[#3A3B3C] font-semibold dark:text-blue-400 dark:bg-blue-400/10"
                        : "text-[#B0B3B8] hover:text-[#E4E6EB] hover:bg-[#3A3B3C]/60 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/5"
                    )}
                  >
                    {isActive && !collapsed && (
                      <div className="absolute left-0 top-1 bottom-1 w-[2.5px] bg-blue-400 dark:bg-blue-500 rounded-r-full" />
                    )}

                    <div
                      className={cn(
                        "relative flex items-center justify-center shrink-0",
                        collapsed ? "mx-auto" : ""
                      )}
                    >
                      <Icon className={cn("h-4 w-4", isActive ? "text-blue-300 dark:text-blue-400" : item.color)} />
                      {isActive && <div className="absolute inset-0 bg-blue-400/10 rounded-full" />}
                    </div>

                    {collapsed ? (
                      <span className="text-[9.5px] font-medium text-center leading-tight line-clamp-2">
                        {item.label}
                      </span>
                    ) : (
                      <span className="truncate flex-1">{item.label}</span>
                    )}
                  </Link>
                );

                if (!collapsed) {
                  return <div key={item.href}>{linkContent}</div>;
                }

                return (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
                    <TooltipContent
                      side="right"
                      sideOffset={10}
                      className="border text-xs font-semibold px-2.5 py-1 rounded-lg shadow-xl bg-[#1B2030] border-slate-700 text-zinc-100 dark:bg-[#090a10] dark:border-slate-700/50 dark:text-slate-100"
                    >
                      <span>{item.label}</span>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Controls: System Config, Theme Toggle & Sign Out */}
      <div className="mt-auto px-2 pb-2.5 pt-2 border-t border-[#2A2B2E] dark:border-white/5">
        {collapsed ? (
          <div className="flex flex-col items-center gap-2">
            <ThemeToggle
              variant="icon"
              className="p-2 [&_svg]:!h-[18px] [&_svg]:!w-[18px] bg-transparent hover:bg-white/10 text-zinc-300 border-0 shadow-none dark:bg-transparent dark:hover:bg-white/10 dark:text-amber-400 dark:border-0"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/admin/sys-renewal-config-x9k2p"
                  className={cn(
                    "group p-2 rounded-lg transition-colors cursor-pointer",
                    pathname?.includes("sys-renewal-config")
                      ? "text-white bg-[#3A3B3C] dark:bg-white/10"
                      : "text-zinc-300 hover:text-white hover:bg-[#3A3B3C]/70 dark:hover:bg-white/10"
                  )}
                  aria-label="System Config"
                >
                  <Settings className="h-[18px] w-[18px] text-zinc-300 group-hover:text-white group-hover:rotate-90 transition-all duration-300" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right" className="text-xs font-semibold bg-[#18191A] border-white/10 text-zinc-100">
                System Config
              </TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="flex items-center justify-around">
            <Tooltip>
              <TooltipTrigger asChild>
                <Link
                  href="/admin/sys-renewal-config-x9k2p"
                  className={cn(
                    "group p-2 rounded-lg transition-colors cursor-pointer",
                    pathname?.includes("sys-renewal-config")
                      ? "text-white bg-[#3A3B3C] dark:bg-white/10"
                      : "text-zinc-300 hover:text-white hover:bg-[#3A3B3C]/70 dark:hover:bg-white/10"
                  )}
                  aria-label="System Config"
                >
                  <Settings className="h-[18px] w-[18px] text-zinc-300 group-hover:text-white group-hover:rotate-90 transition-all duration-300" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs font-semibold bg-[#18191A] border-white/10 text-zinc-100">
                System Config
              </TooltipContent>
            </Tooltip>
            <ThemeToggle
              variant="icon"
              className="p-2 [&_svg]:!h-[18px] [&_svg]:!w-[18px] bg-transparent hover:bg-white/10 text-zinc-300 border-0 shadow-none dark:bg-transparent dark:hover:bg-white/10 dark:text-amber-400 dark:border-0"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => signOut()}
                  className="p-2 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/15 transition-colors cursor-pointer shrink-0"
                  aria-label="Sign out"
                >
                  <LogOut className="h-[18px] w-[18px]" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs font-semibold bg-[#18191A] border-white/10 text-zinc-100">
                Sign Out
              </TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
    </aside>
  );
}
