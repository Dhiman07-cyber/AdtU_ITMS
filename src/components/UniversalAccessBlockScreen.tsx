"use client";

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertTriangle, Mail, Phone, XCircle, LogOut } from 'lucide-react';

interface UniversalAccessBlockScreenProps {
  userData: any;
  onLogout?: () => void;
  reason?: string;
}

/**
 * Universal Access Block Screen
 * Rendered natively in normal page flow when access is revoked/suspended.
 * - Zero backdrop-blur filters (100% lag-free)
 * - Standard native theme background (bg-background)
 * - Clean, professional layout with exact typography and styling
 */
export default function UniversalAccessBlockScreen({
  userData,
  onLogout,
  reason,
}: UniversalAccessBlockScreenProps) {
  const userName = userData?.fullName || userData?.name || 'User';
  const roleName = (userData?.role || 'user').toUpperCase();
  const statusName = (userData?.status || 'suspended').toUpperCase();

  return (
    <div className="min-h-dvh w-full bg-slate-100 dark:bg-zinc-950 flex items-center justify-center p-4 sm:p-6">
      <div className="max-w-md w-full bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-xl overflow-hidden">
        {/* Top Accent Strip */}
        <div className="h-1.5 w-full bg-red-600" />

        <div className="p-6 sm:p-8 space-y-6">
          {/* Centered Icon + Title */}
          <div className="flex flex-col items-center text-center space-y-2.5">
            <div className="h-12 w-12 rounded-2xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900/60 flex items-center justify-center text-red-600 dark:text-red-400">
              <XCircle className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                Access Revoked
              </h1>
              <span className="inline-flex items-center mt-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/50">
                Status: {statusName}
              </span>
            </div>
          </div>

          {/* Unified Notice & Contact Box */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-zinc-800/40 border border-slate-200/80 dark:border-zinc-800 text-xs sm:text-sm text-slate-700 dark:text-zinc-300 leading-relaxed space-y-3">
            <p className="font-semibold text-slate-900 dark:text-white">
              Dear {userName},
            </p>
            <p className="text-left">
              {reason ||
                `Your ${userData?.role || 'user'} access to the AdtU Transit Management System has been temporarily revoked or suspended by the administrator. You are not authorized to view or access application features. If you believe this revocation is an error or requires reinstatement, kindly contact the ITMS administration office:`}
            </p>
            <div className="pt-1 space-y-1.5 text-xs text-slate-700 dark:text-zinc-300">
              <div className="flex items-center gap-2">
                <Phone className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />
                <span>Transport Cell: +91 361 289 5030</span>
              </div>
              <div className="flex items-center gap-2">
                <Mail className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />
                <span>Email: transport@adtu.in</span>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-3 w-full">
            {onLogout && (
              <Button
                onClick={onLogout}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-semibold h-10 rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer text-xs sm:text-sm"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out of Account</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                window.close();
                if (!window.closed) {
                  window.history.back();
                }
              }}
              className="flex-1 h-10 rounded-xl border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 font-semibold text-xs sm:text-sm cursor-pointer"
            >
              Back
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
