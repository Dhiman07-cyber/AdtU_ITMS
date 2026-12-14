"use client";

import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { Moon, Sun } from "lucide-react";

interface ThemeToggleProps {
  className?: string;
  variant?: "icon" | "pill" | "row";
}

export function ThemeToggle({ className, variant = "icon" }: ThemeToggleProps) {
  const { theme, toggleTheme, isMounted } = useTheme();

  // If not mounted yet, render placeholder with same dimensions to avoid layout shift
  if (!isMounted) {
    return (
      <div
        className={cn(
          "w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-white/5 border border-white/10 shrink-0",
          className
        )}
        aria-hidden="true"
      />
    );
  }

  const isDark = theme === "dark";

  if (variant === "row") {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        className={cn(
          "w-full flex items-center justify-between py-3 px-4 rounded-xl transition-all duration-200 select-none cursor-pointer",
          "bg-white hover:bg-slate-100 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-slate-200/80 dark:border-white/10 shadow-sm dark:shadow-none",
          className
        )}
        aria-label={`Switch to ${isDark ? "light" : "dark"} theme`}
      >
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-rose-500/10 dark:bg-amber-400/10 text-rose-600 dark:text-amber-400">
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </div>
          <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            Appearance
          </span>
        </div>
        <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-rose-100 dark:bg-white/10 text-rose-700 dark:text-white">
          {isDark ? "Dark Theme" : "Light Theme"}
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={cn(
        "relative rounded-full h-10 w-10 sm:h-9 sm:w-9 flex items-center justify-center transition-colors duration-200 shrink-0 cursor-pointer",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2",
        isDark
          ? "bg-white/5 hover:bg-white/10 text-amber-400 border border-white/10 hover:border-amber-400/30 shadow-sm"
          : "bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200/60 shadow-sm",
        className
      )}
      title={`Switch to ${isDark ? "light" : "dark"} mode`}
      aria-label={`Switch to ${isDark ? "light" : "dark"} mode`}
    >
      <span className="sr-only">Toggle theme</span>
      <div className="relative w-4 h-4 flex items-center justify-center">
        <Sun
          className={cn(
            "h-4 w-4 transition-all duration-300 absolute",
            isDark
              ? "rotate-0 scale-100 opacity-100"
              : "rotate-90 scale-0 opacity-0"
          )}
        />
        <Moon
          className={cn(
            "h-4 w-4 transition-all duration-300 absolute",
            isDark
              ? "-rotate-90 scale-0 opacity-0"
              : "rotate-0 scale-100 opacity-100"
          )}
        />
      </div>
    </button>
  );
}

export default ThemeToggle;
