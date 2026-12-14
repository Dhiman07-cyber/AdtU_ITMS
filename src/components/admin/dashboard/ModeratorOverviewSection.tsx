"use client";

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import {
  ArrowUpRight,
  Bus,
  ClipboardList,
  CreditCard,
  GraduationCap,
  IdCard,
  MapPin,
  MessageSquare,
  Radio,
  ShieldCheck,
  Users,
  Zap,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { DashboardStats } from './types';

export default function ModeratorOverviewSection({ stats }: { stats: DashboardStats }) {
  const router = useRouter();

  const activeTrips = stats.enrouteBuses || stats.activeBuses || 0;
  const totalBuses = stats.totalBuses || 0;
  const operationalBuses = stats.operationalBuses || totalBuses;
  const idleBuses = Math.max(0, operationalBuses - activeTrips);
  const fleetActivePct = totalBuses > 0 ? Math.min(100, Math.round((activeTrips / totalBuses) * 100)) : 0;

  const activeStudents = stats.activeStudents || 0;
  const totalStudents = stats.totalStudents || 0;
  const studentActivePct = totalStudents > 0 ? Math.min(100, Math.round((activeStudents / totalStudents) * 100)) : 0;

  const onlinePayments = stats.onlinePayments || 0;
  const offlinePayments = stats.offlinePayments || 0;
  const totalPayments = onlinePayments + offlinePayments;
  const onlinePct = totalPayments > 0 ? Math.round((onlinePayments / totalPayments) * 100) : 0;

  return (
    <div className="space-y-4 mb-6">
      {/* Top 4 Operational Action KPI Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          {
            label: 'Active Students',
            value: activeStudents,
            sub: `${totalStudents} total enrolled`,
            icon: GraduationCap,
            href: '/moderator/students',
            accent: 'text-blue-600 dark:text-blue-400 bg-blue-500/10 border-blue-500/20',
          },
          {
            label: 'Active Buses',
            value: stats.activeBuses,
            sub: `${totalBuses} in fleet`,
            icon: Bus,
            href: '/moderator/buses',
            accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/20',
          },
          {
            label: 'Pending Applications',
            value: stats.pendingApplications,
            sub: 'Pending',
            icon: ClipboardList,
            href: '/moderator/applications',
            accent: 'text-orange-600 dark:text-orange-400 bg-orange-500/10 border-orange-500/20',
          },
          {
            label: 'Routes Covered',
            value: stats.totalRoutes,
            sub: 'Total routes',
            icon: MapPin,
            href: '/moderator/routes',
            accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.label}
              type="button"
              onClick={() => router.push(item.href)}
              className="group text-center p-4 rounded-2xl bg-[#F7F9FB] hover:bg-[#F2F5F8] dark:bg-[#11192C] dark:hover:bg-[#162038] border border-[#CFD6DF] dark:border-slate-700/60 shadow-sm transition-all duration-200 cursor-pointer flex flex-col items-center justify-center gap-2"
            >
              <div className={cn('w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform', item.accent)}>
                <Icon className="w-5 h-5" />
              </div>
              <div className="min-w-0 w-full">
                <p className="text-[11px] font-semibold text-[#475569] dark:text-slate-400 truncate">
                  {item.label}
                </p>
                <p className="text-2xl font-bold text-[#1E293B] dark:text-white mt-0.5 leading-tight">
                  {item.value}
                </p>
                <p className="text-[10px] text-[#64748B] dark:text-slate-500 mt-0.5 truncate">
                  {item.sub}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Bottom 2 Flipped Bento Command Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Pass Pulse (5 cols) */}
        <Card className="lg:col-span-5 py-0 relative overflow-hidden bg-[#F7F9FB] dark:bg-[#11192C] border-[#CFD6DF] dark:border-slate-700/60 shadow-lg shadow-slate-900/5 dark:shadow-2xl transition-colors duration-300 dark:hover:bg-[#162038]">
          <CardContent className="p-5 flex flex-col justify-between h-full gap-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-[#1E293B] dark:text-[#E4E6EB]">
                    Students &amp; Payments
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#B0B3B8]">
                    Student passes &amp; payment split
                  </p>
                </div>
              </div>

              <Button
                size="sm"
                variant="ghost"
                onClick={() => router.push('/moderator/renewal-service')}
                className="h-8 px-2.5 text-xs font-semibold text-[#475569] hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400 cursor-pointer shrink-0"
              >
                <span>Renewals</span>
                <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
              </Button>
            </div>

            {/* Active Student Ratio */}
            <div className="p-3.5 rounded-xl bg-[#EEF2F6] dark:bg-[#172136] border border-[#D5DCE4] dark:border-slate-700/60 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#475569] dark:text-slate-400">Active Students</span>
                <span className="font-bold text-[#1E293B] dark:text-white">
                  {activeStudents} / {totalStudents} ({studentActivePct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#DCE3EC] dark:bg-white/5 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all duration-700"
                  style={{ width: `${studentActivePct}%` }}
                />
              </div>
            </div>

            {/* Payment Channels & Fee */}
            <div className="grid grid-cols-3 gap-2.5 pt-1">
              <div className="p-3 rounded-xl bg-[#EEF2F6] dark:bg-[#172136] border border-[#D5DCE4] dark:border-slate-700/60 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] font-bold text-[#64748B] dark:text-slate-400 block">Online</span>
                <span className="text-lg font-bold text-indigo-600 dark:text-indigo-400">{onlinePayments}</span>
                <span className="text-[10px] text-[#64748B] dark:text-slate-500 block">{onlinePct}% share</span>
              </div>
              <div className="p-3 rounded-xl bg-[#EEF2F6] dark:bg-[#172136] border border-[#D5DCE4] dark:border-slate-700/60 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] font-bold text-[#64748B] dark:text-slate-400 block">Offline</span>
                <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{offlinePayments}</span>
                <span className="text-[10px] text-[#64748B] dark:text-slate-500 block">{totalPayments > 0 ? 100 - onlinePct : 0}% share</span>
              </div>
              <div className="p-3 rounded-xl bg-[#EEF2F6] dark:bg-[#172136] border border-[#D5DCE4] dark:border-slate-700/60 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] font-bold text-[#64748B] dark:text-slate-400 block">Bus Fee</span>
                <span className="text-lg font-bold text-[#1E293B] dark:text-white truncate block">
                  ₹{typeof stats.systemBusFee === 'number' ? stats.systemBusFee.toLocaleString('en-IN') : '...'}
                </span>
                <span className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold flex items-center justify-center gap-1">
                  <CreditCard className="w-2.5 h-2.5" /> Razorpay
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Right: Fleet Dispatch (7 cols) */}
        <Card className="lg:col-span-7 py-0 relative overflow-hidden bg-[#F7F9FB] dark:bg-[#11192C] border-[#CFD6DF] dark:border-slate-700/60 shadow-lg shadow-slate-900/5 dark:shadow-2xl transition-colors duration-300 dark:hover:bg-[#162038]">
          <CardContent className="p-5 flex flex-col justify-between h-full gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400">
                  <Radio className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-[#1E293B] dark:text-[#E4E6EB]">
                    Fleet Status
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#B0B3B8]">
                    Live buses, standby buses &amp; drivers
                  </p>
                </div>
              </div>

              <Button
                size="sm"
                variant="ghost"
                onClick={() => router.push('/moderator/fleet-map')}
                className="h-8 px-2.5 text-xs font-semibold text-[#475569] hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 cursor-pointer shrink-0"
              >
                <span>Fleet Map</span>
                <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
              </Button>
            </div>

            {/* Progress Bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#475569] dark:text-slate-400">
                  Buses on Road
                </span>
                <span className="font-bold text-[#1E293B] dark:text-white">
                  {activeTrips} / {totalBuses} buses ({fleetActivePct}%)
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[#E2E8F0] dark:bg-white/5 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-700"
                  style={{ width: `${fleetActivePct}%` }}
                />
              </div>
            </div>

            {/* 4 Sub-metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => router.push('/moderator/fleet-map')}
                className="flex flex-col items-center justify-center text-center p-3 rounded-xl bg-[#EEF2F6] hover:bg-[#E5EBF1] dark:bg-[#172136] dark:hover:bg-[#1D2A44] border border-[#D5DCE4] dark:border-slate-700/60 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 mb-1">
                  <Zap className="w-3 h-3" />
                  <span>On Road</span>
                </div>
                <div className="text-xl font-bold text-[#1E293B] dark:text-white">{activeTrips}</div>
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Buses running</div>
              </button>

              <button
                type="button"
                onClick={() => router.push('/moderator/buses')}
                className="flex flex-col items-center justify-center text-center p-3 rounded-xl bg-[#EEF2F6] hover:bg-[#E5EBF1] dark:bg-[#172136] dark:hover:bg-[#1D2A44] border border-[#D5DCE4] dark:border-slate-700/60 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-1">
                  <Bus className="w-3 h-3" />
                  <span>Idle</span>
                </div>
                <div className="text-xl font-bold text-[#1E293B] dark:text-white">{idleBuses}</div>
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">At stand</div>
              </button>

              <button
                type="button"
                onClick={() => router.push('/moderator/drivers')}
                className="flex flex-col items-center justify-center text-center p-3 rounded-xl bg-[#EEF2F6] hover:bg-[#E5EBF1] dark:bg-[#172136] dark:hover:bg-[#1D2A44] border border-[#D5DCE4] dark:border-slate-700/60 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
                  <IdCard className="w-3 h-3" />
                  <span>Drivers</span>
                </div>
                <div className="text-xl font-bold text-[#1E293B] dark:text-white">{stats.totalDrivers}</div>
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Drivers ready</div>
              </button>

              <button
                type="button"
                onClick={() => router.push('/moderator/feedback')}
                className="flex flex-col items-center justify-center text-center p-3 rounded-xl bg-[#EEF2F6] hover:bg-[#E5EBF1] dark:bg-[#172136] dark:hover:bg-[#1D2A44] border border-[#D5DCE4] dark:border-slate-700/60 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-cyan-600 dark:text-cyan-400 mb-1">
                  <MessageSquare className="w-3 h-3" />
                  <span>Feedback</span>
                </div>
                <div className="text-xl font-bold text-[#1E293B] dark:text-white">{stats.feedbacksCount}</div>
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Last 7 days</div>
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
