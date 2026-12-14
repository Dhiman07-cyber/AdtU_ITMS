"use client";

import { useTheme } from '@/components/theme-provider';
import { cn } from '@/lib/utils';
import { motion } from "motion/react";
import {
	Bus,
	MessageSquare as MessageSquareIcon,
	Users,
	Zap
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { DashboardStats } from './types';

interface HealthMetricProps {
  icon: any;
  label: string;
  value: string | number;
  subValue?: string;
  color: 'blue' | 'emerald' | 'amber' | 'purple' | 'red' | 'indigo' | 'cyan';
  delay: number;
}

const HealthMetric = ({ icon: Icon, label, value, subValue, color, delay }: HealthMetricProps) => {
  const { theme } = useTheme();
  const colorVariants: Record<string, { dark: string; light: string }> = {
    blue: { dark: 'bg-[#11192C] border-slate-700/60 text-blue-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-blue-600' },
    emerald: { dark: 'bg-[#11192C] border-slate-700/60 text-emerald-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-emerald-600' },
    amber: { dark: 'bg-[#11192C] border-slate-700/60 text-amber-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-amber-600' },
    purple: { dark: 'bg-[#11192C] border-slate-700/60 text-purple-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-purple-600' },
    red: { dark: 'bg-[#11192C] border-slate-700/60 text-red-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-red-600' },
    indigo: { dark: 'bg-[#11192C] border-slate-700/60 text-indigo-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-indigo-600' },
    cyan: { dark: 'bg-[#11192C] border-slate-700/60 text-cyan-400', light: 'bg-[#F7F9FB] border-[#CFD6DF] text-cyan-600' },
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: delay * 0.1 }}
      className={cn(
        "flex-1 flex flex-col items-center justify-center text-center gap-1.5 p-2 rounded-xl border transition-all duration-300 hover:scale-[1.02] hover:cursor-pointer shadow-sm",
        theme === 'dark' ? "hover:bg-[#162038]" : "hover:bg-[#F2F5F8]",
        colorVariants[color][theme]
      )}
    >
      <div className={cn(
        "w-9 h-9 rounded-xl flex items-center justify-center shadow-sm transition-transform duration-500",
        theme === 'dark' ? `bg-${color}-500/15` : `bg-${color}-100/80`
      )}>
        <Icon className="w-4 h-4" />
      </div>
      <div className="flex flex-col items-center">
        <span className={cn("text-[9px] font-bold mb-0.5", theme === 'dark' ? "text-[#B0B3B8]" : "text-[#475569]")}>
          {label}
        </span>
        <div className="flex flex-col items-center">
          <span className={cn("text-base font-bold leading-none", theme === 'dark' ? "text-[#E4E6EB]" : "text-[#1E293B]")}>
            {value}
          </span>
          {subValue && (
            <span className={cn("text-[8px] font-bold mt-0.5 opacity-80", theme === 'dark' ? "text-[#B0B3B8]" : "text-[#64748B]")}>
              {subValue}
            </span>
          )}
        </div>
      </div>
    </motion.div>
  );
};

export default function SystemHealthStrip({ stats }: { stats: DashboardStats }) {
  const activeTripsCount = stats.enrouteBuses || stats.activeBuses || 0;
  const idleBusesCount = Math.max(0, (stats.operationalBuses || stats.totalBuses) - activeTripsCount);
  const router = useRouter();

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-0 w-full animate-in fade-in duration-300 mb-5">
      <HealthMetric
        icon={Zap}
        label="Active Trips"
        value={activeTripsCount}
        subValue="In Motion"
        color="blue"
        delay={0}
      />
      <HealthMetric
        icon={Bus}
        label="Idle Buses"
        value={idleBusesCount}
        subValue="At Stand"
        color="indigo"
        delay={1}
      />
      <HealthMetric
        icon={Users}
        label="Drivers Ready"
        value={stats.totalDrivers}
        subValue="Available"
        color="purple"
        delay={2}
      />
      <div onClick={() => router.push('/admin/feedback')} className="cursor-pointer hover:cursor-pointer">
        <HealthMetric
          icon={MessageSquareIcon}
          label="Feedbacks Received"
          value={stats.feedbacksCount}
          subValue="Last 7 Days"
          color="cyan"
          delay={3}
        />
      </div>
    </div>
  );
}
