"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  UserPlus,
  ClipboardList,
  RotateCcw,
  QrCode,
  ArrowLeftRight,
  Users,
  IdCard,
  Bus,
  Route as RouteIcon,
  PlusCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface ActionItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  href?: string;
  onClick?: () => void;
  colorClass?: string;
}

export default function RightActionBar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isAdmin = pathname?.startsWith("/admin");
  const base = isAdmin ? "/admin" : "/moderator";

  const tabParam = searchParams?.get("tab");

  const isDriversContext =
    pathname?.startsWith(`${base}/drivers`) ||
    (pathname?.startsWith(`${base}/smart-allocation`) && tabParam === "drivers");

  const isBusesContext =
    pathname?.startsWith(`${base}/buses`) ||
    (pathname?.startsWith(`${base}/smart-allocation`) && tabParam === "buses");

  const isRoutesContext = pathname?.startsWith(`${base}/routes`);

  let actions: ActionItem[] = [];

  if (isDriversContext) {
    actions = [
      {
        id: "drivers-hub",
        label: "Drivers",
        icon: IdCard,
        href: `${base}/drivers`,
        colorClass: "text-indigo-400",
      },
      {
        id: "add-driver",
        label: "Add Driver",
        icon: UserPlus,
        href: `${base}/drivers/add`,
        colorClass: "text-blue-400",
      },
      {
        id: "reassignment-hub",
        label: "Reassign Hub",
        icon: ArrowLeftRight,
        href: `${base}/smart-allocation?tab=drivers`,
        colorClass: "text-teal-400",
      },
    ];
  } else if (isBusesContext) {
    actions = [
      {
        id: "buses-hub",
        label: "Buses",
        icon: Bus,
        href: `${base}/buses`,
        colorClass: "text-amber-400",
      },
      {
        id: "add-bus",
        label: "Add Bus",
        icon: PlusCircle,
        href: `${base}/buses/add`,
        colorClass: "text-blue-400",
      },
      {
        id: "reassignment-hub",
        label: "Reassign Hub",
        icon: ArrowLeftRight,
        href: `${base}/smart-allocation?tab=buses`,
        colorClass: "text-teal-400",
      },
      {
        id: "bus-qr-stickers",
        label: "Bus QR",
        icon: QrCode,
        href: `${base}/buses/qr-stickers`,
        colorClass: "text-cyan-400",
      },
    ];
  } else if (isRoutesContext) {
    actions = [
      {
        id: "routes-hub",
        label: "Routes",
        icon: RouteIcon,
        href: `${base}/routes`,
        colorClass: "text-emerald-400",
      },
      {
        id: "add-route",
        label: "Add Route",
        icon: PlusCircle,
        href: `${base}/routes/add`,
        colorClass: "text-blue-400",
      },
      {
        id: "reassignment-hub",
        label: "Reassign Hub",
        icon: ArrowLeftRight,
        href: `${base}/smart-allocation?tab=buses`,
        colorClass: "text-teal-400",
      },
    ];
  } else {
    actions = [
      {
        id: "students-hub",
        label: "Students",
        icon: Users,
        href: `${base}/students`,
        colorClass: "text-blue-400",
      },
      {
        id: "add-student",
        label: "Add Student",
        icon: UserPlus,
        href: `${base}/students/add`,
        colorClass: "text-sky-400",
      },
      {
        id: "applications",
        label: "Applications",
        icon: ClipboardList,
        href: `${base}/applications`,
        colorClass: "text-orange-400",
      },
      {
        id: "pass-renewal",
        label: "Pass Renewal",
        icon: RotateCcw,
        href: `${base}/renewal-service`,
        colorClass: "text-amber-400",
      },
      {
        id: "verification",
        label: "Verification",
        icon: QrCode,
        href: `${base}/verification`,
        colorClass: "text-cyan-400",
      },
      {
        id: "reassignment-hub",
        label: "Reassign Hub",
        icon: ArrowLeftRight,
        href: `${base}/smart-allocation`,
        colorClass: "text-teal-400",
      },
    ];
  }

  const renderAction = (action: ActionItem) => {
    const Icon = action.icon;
    const actionBaseHref = action.href?.split("?")[0];
    const isActive = Boolean(actionBaseHref && pathname === actionBaseHref);

    const buttonClasses = cn(
      "w-full py-2.5 px-1 rounded-xl flex flex-col items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer border-0",
      isActive
        ? "bg-[#3A3B3C] text-white dark:bg-blue-500/15 dark:text-blue-300"
        : "text-zinc-300 hover:bg-[#2A2C30] hover:text-white dark:text-zinc-400 dark:hover:bg-white/[0.07] dark:hover:text-zinc-100"
    );

    const content = (
      <>
        <Icon className={cn("w-4 h-4 shrink-0", action.colorClass)} />
        <span className="text-[9.5px] font-medium text-center leading-tight line-clamp-2">
          {action.label}
        </span>
      </>
    );

    if (action.href) {
      return (
        <Link key={action.id} href={action.href} className={buttonClasses}>
          {content}
        </Link>
      );
    }

    return (
      <button
        key={action.id}
        type="button"
        onClick={action.onClick}
        className={buttonClasses}
      >
        {content}
      </button>
    );
  };

  return (
    <aside
      aria-label="Quick Actions"
      className="h-dvh w-[76px] flex flex-col items-center py-3 px-1.5 bg-[#18191A] dark:bg-[#0B1224] border-l border-[#2A2B2E] dark:border-white/5 select-none"
    >
      <div className="flex-1 flex flex-col items-center gap-2.5 w-full overflow-y-auto no-scrollbar pt-1">
        {actions.map(renderAction)}
      </div>
    </aside>
  );
}
