"use client";

import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { motion } from "motion/react";
import {
	Activity,
	ArrowRightLeft,
	Bell,
	FileText,
	Settings,
	UserPlus,
	Users,
	Zap
} from 'lucide-react';
import { useRouter } from 'next/navigation';

interface ActionItem {
  id: string;
  label: string;
  description: string;
  path: string;
  icon: any;
  color: string;
}

export default function QuickActions({ role = 'admin' }: { role?: 'admin' | 'moderator' }) {
  const router = useRouter();

  const actions: ActionItem[] = [
    {
      id: 'add-student',
      label: 'Add Student',
      description: 'Manually register unit passenger',
      path: `/${role}/students`,
      icon: UserPlus,
      color: 'bg-blue-600 shadow-blue-500/20'
    },
    {
      id: 'add-driver',
      label: 'Add Driver',
      description: 'Onboard new fleet personnel',
      path: `/${role}/drivers`,
      icon: Users,
      color: 'bg-indigo-600 shadow-indigo-500/20'
    },
    {
      id: 'reassignment',
      label: 'Reassignment',
      description: 'Optimize unit load distribution',
      path: `/${role}/smart-allocation`,
      icon: ArrowRightLeft,
      color: 'bg-emerald-600 shadow-emerald-500/20'
    },
    {
      id: 'applications',
      label: 'Open Apps',
      description: 'Verify pending enrollment reqs',
      path: `/${role}/applications`,
      icon: FileText,
      color: 'bg-amber-600 shadow-amber-500/20'
    },
    {
      id: 'notifications',
      label: 'Broadcast',
      description: 'Send fleet telemetry alerts',
      path: `/${role}/notifications`,
      icon: Bell,
      color: 'bg-red-600 shadow-red-500/20'
    },
    {
      id: 'bus-health',
      label: 'Fleet Health',
      description: 'Real-time diagnostic overview',
      path: `/${role}/buses`,
      icon: Activity,
      color: 'bg-cyan-600 shadow-cyan-500/20'
    },
    {
      id: 'sys-config',
      label: role === 'admin' ? 'System Config' : 'My Profile',
      description: role === 'admin' ? 'Core engine and rule adjustment' : 'Manage your moderator profile',
      path: role === 'admin' ? '/admin/settings' : '/moderator/profile',
      icon: role === 'admin' ? Settings : Users,
      color: 'bg-purple-600 shadow-purple-500/20'
    }
  ];

  const handleAction = (path: string) => {
    router.push(path);
  };

  return (
    <Card className="relative overflow-hidden bg-[#F7F9FB] dark:bg-[#11192C] border-[#CFD6DF] dark:border-slate-700/60 shadow-lg shadow-slate-900/5 dark:shadow-2xl mb-8 p-6 transition-colors duration-300 dark:hover:bg-[#162038]">

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 relative z-10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shadow-xs">
            <Zap className="w-5 h-5" />
          </div>
          <div className="space-y-0.5">
            <h3 className="text-lg md:text-xl font-bold text-slate-900 dark:text-white leading-tight">Operational Shortcuts</h3>
            <p className="text-slate-500 dark:text-slate-400 text-xs font-medium">Rapid execution matrix for mission-critical tasks</p>
          </div>
        </div>
        <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-white/5 border border-emerald-200/80 dark:border-white/10">
           <Activity className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 animate-pulse" />
           <span className="text-[10px] font-bold text-emerald-700 dark:text-slate-400">System Ready</span>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-5 relative z-10">
        {actions.map((action, idx) => (
          <motion.div
            key={action.id}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: idx * 0.04 }}
            whileHover={{ y: -5 }}
            className="flex"
          >
            <button
              className="group relative flex flex-col items-center justify-center gap-4 w-full aspect-square bg-[#EEF2F6] hover:bg-[#E5EBF1] dark:bg-[#172136] dark:hover:bg-[#1D2A44] border border-[#D5DCE4] hover:border-slate-400 dark:border-slate-700/60 dark:hover:border-white/20 rounded-[32px] shadow-xs hover:shadow-md transition-all duration-300 overflow-hidden hover:cursor-pointer"
              onClick={() => handleAction(action.path)}
            >
              {/* Tile Glow Effect */}
              <div className={cn(
                "absolute inset-0 opacity-0 group-hover:opacity-5 dark:group-hover:opacity-10 transition-opacity duration-500",
                action.color
              )} />

              <div className={cn(
                "w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-lg transition-all duration-500 group-hover:scale-110 group-hover:-translate-y-1 z-10",
                action.color
              )}>
                <action.icon className="w-6 h-6" />
              </div>
              
              <div className="flex flex-col items-center text-center px-3 z-10">
                <span className="text-[11px] font-bold text-slate-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-300 transition-colors">{action.label}</span>
                <p className="sr-only sm:not-sr-only text-[9px] font-medium text-slate-500 mt-1 line-clamp-1 group-hover:text-slate-700 dark:group-hover:text-slate-300 transition-colors px-2">
                  {action.id.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}
                </p>
              </div>


            </button>
          </motion.div>
        ))}
      </div>
    </Card>
  );
}
