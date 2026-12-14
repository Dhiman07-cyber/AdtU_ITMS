"use client";

import { Button } from '@/components/ui/button';
import { Card,CardContent } from '@/components/ui/card';
import { Tooltip,TooltipContent,TooltipProvider,TooltipTrigger } from '@/components/ui/tooltip';
import { deriveAcademicLifecycle } from '@/lib/utils/deadline-computation';
import { motion } from "motion/react";
import {
	Calendar,
	Clock,
	ExternalLink,
	Hourglass,
	Mail,
	ShieldAlert,
	UserPlus
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect,useState } from 'react';
import { DashboardStats } from './types';

interface SystemLifecycleIntelligenceProps {
   stats: DashboardStats;
}

function formatUTCDate(date: Date): string {
    const monthNames = [
        'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ];
    const day = date.getUTCDate();
    const month = monthNames[date.getUTCMonth()];
    
    let suffix = 'th';
    if (day > 3 && day < 21) {
        suffix = 'th';
    } else {
        switch (day % 10) {
            case 1: suffix = 'st'; break;
            case 2: suffix = 'nd'; break;
            case 3: suffix = 'rd'; break;
            default: suffix = 'th';
        }
    }
    
    return `${month} ${day}${suffix}`;
}

export default function SystemLifecycleIntelligence({ stats }: SystemLifecycleIntelligenceProps) {
   const router = useRouter();
   const [deadlineConfig, setDeadlineConfig] = useState<any>(null);

   useEffect(() => {
      let isMounted = true;
      fetch('/api/settings/deadline-config')
         .then(res => res.json())
         .then(data => {
            if (isMounted && data.config) {
               setDeadlineConfig(data.config);
            }
         })
         .catch(err => console.error('Error fetching deadline config:', err));
      return () => { isMounted = false; };
   }, []);

   const lifecycleDates = (() => {
      const startMonth = deadlineConfig?.academicSessionStart?.month ?? 6; // default July (0-indexed 6)
      const startDay = deadlineConfig?.academicSessionStart?.day ?? 1;
      const currentYear = new Date().getFullYear();
      const lifecycle = deriveAcademicLifecycle(startMonth, startDay, currentYear);

      return [
         {
            label: 'Reminder 1',
            date: formatUTCDate(lifecycle.reminder1),
            icon: Mail,
            color: 'text-blue-600 dark:text-blue-400',
            bg: 'bg-blue-50 dark:bg-blue-400/10',
            description: 'We begin reminding students to renew their transport service before it expires.'
         },
         {
            label: 'Reminder 2',
            date: formatUTCDate(lifecycle.reminder2),
            icon: Mail,
            color: 'text-sky-600 dark:text-sky-400',
            bg: 'bg-sky-50 dark:bg-sky-400/10',
            description: 'A second reminder is sent to students who have not renewed yet.'
         },
         {
            label: 'Final Reminder',
            date: formatUTCDate(lifecycle.finalReminder),
            icon: Mail,
            color: 'text-cyan-600 dark:text-cyan-400',
            bg: 'bg-cyan-50 dark:bg-cyan-400/10',
            description: 'This is the final reminder before transport service expires.'
         },
         {
            label: 'Academic Year End',
            date: formatUTCDate(lifecycle.expiry),
            icon: Calendar,
            color: 'text-indigo-600 dark:text-indigo-400',
            bg: 'bg-indigo-50 dark:bg-indigo-400/10',
            description: 'The current transport service officially ends on this day.'
         },
         {
            label: 'Renewal Deadline',
            date: formatUTCDate(lifecycle.deadline),
            icon: Clock,
            color: 'text-amber-600 dark:text-amber-400',
            bg: 'bg-amber-50 dark:bg-amber-400/10',
            description: 'This is the last day students can renew before the new academic session begins.'
         },
         {
            label: 'Soft Block',
            date: formatUTCDate(lifecycle.softBlock),
            icon: ShieldAlert,
            color: 'text-orange-600 dark:text-orange-400',
            bg: 'bg-orange-50 dark:bg-orange-400/10',
            description: 'Students who have not renewed lose access to transport services. Their reserved bus seat becomes available for new students.'
         },
         {
            label: 'Future Session Activation',
            date: formatUTCDate(lifecycle.activation),
            icon: UserPlus,
            color: 'text-emerald-600 dark:text-emerald-400',
            bg: 'bg-emerald-50 dark:bg-emerald-400/10',
            description: 'Verified students for the upcoming academic session are automatically assigned seats if available. If no suitable seat is available, their application is moved for manual review.'
         }
      ];
   })();

   // Derived Analytics
   const reservedCount = stats.activeStudents;
   const expiredCount = stats.expiredStudents;

   return (
      <Card className="relative overflow-hidden bg-[#F7F9FB] dark:bg-[#11192C] border-[#CFD6DF] dark:border-slate-700/60 shadow-lg shadow-slate-900/5 dark:shadow-2xl h-full transition-colors duration-300 dark:hover:bg-[#162038]">
         <CardContent className="p-4 pt-2 md:p-6 md:pt-2 h-full flex flex-col">
            {/* Header Row */}
            <div className="flex items-center justify-between mb-5">
               <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                     <Hourglass className="w-5 h-5 animate-pulse" />
                  </div>
                  <div className="flex flex-col">
                     <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">System Lifecycle Intelligence</h3>
                     <p className="text-[10px] text-slate-500 font-bold leading-none mt-1">Academic Compliance Matrix</p>
                  </div>
               </div>
               <Button
                  variant="ghost"
                  size="sm"
                  className="text-[10px] font-bold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-white px-0 h-auto"
                  onClick={() => router.push('/admin/setup-admin')}
               >
                  Edit Config <ExternalLink className="w-3 h-3 ml-1.5" />
               </Button>
            </div>

            {/* Main Intelligence Grid */}
            <div className="flex-1 space-y-8">
               {/* Section 1: Lifecycle Timeline */}
               <div className="space-y-4">
                  <div className="flex justify-between items-center mb-2">
                     <span className="text-[11px] font-bold text-slate-500">Active Cycle Milestones</span>
                  </div>

                  {/* Desktop Horizontal Timeline */}
                  <TooltipProvider>
                     <div className="relative hidden md:grid grid-cols-7 gap-x-2 items-start pt-2">
                        {/* Connecting Line */}
                        <div className="absolute top-6 left-[7.14%] right-[7.14%] h-[2px] bg-slate-200 dark:bg-slate-800/50 z-0" />

                        {lifecycleDates.map((milestone, idx) => (
                           <Tooltip key={milestone.label}>
                              <TooltipTrigger asChild>
                                 <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: idx * 0.05 }}
                                    className="relative z-10 flex flex-col items-center gap-2 group hover:cursor-pointer w-full"
                                 >
                                    <div className={`w-8 h-8 rounded-full ${milestone.bg} border-2 border-white dark:border-slate-900 shadow-sm group-hover:border-indigo-500/40 flex items-center justify-center transition-all`}>
                                       <milestone.icon className={`w-3.5 h-3.5 ${milestone.color}`} />
                                    </div>
                                    <div className="flex flex-col items-center text-center w-full mt-1">
                                       <div className="h-8 flex items-center justify-center px-1 w-full">
                                          <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 leading-tight text-center max-w-[85px] group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                                             {milestone.label}
                                          </span>
                                       </div>
                                       <span className="text-[10px] font-bold text-slate-900 dark:text-white whitespace-nowrap mt-1">
                                          {milestone.date}
                                       </span>
                                    </div>
                                 </motion.div>
                              </TooltipTrigger>
                              <TooltipContent className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-slate-800 dark:text-white max-w-[240px] p-2.5 rounded-lg shadow-xl text-[11px] leading-relaxed">
                                 <p>{milestone.description}</p>
                              </TooltipContent>
                           </Tooltip>
                        ))}
                     </div>
                  </TooltipProvider>

                  {/* Mobile Vertical Timeline with proper horizontal spacing between icons and text */}
                  <div className="relative flex md:hidden flex-col gap-5 pt-2">
                     {/* Connecting Vertical Line passing cleanly through center of 36px icons */}
                     <div className="absolute left-[17px] top-4 bottom-6 w-[2px] bg-slate-200 dark:bg-slate-800/50 z-0" />

                     {lifecycleDates.map((milestone, idx) => (
                        <motion.div
                           key={milestone.label}
                           initial={{ opacity: 0, x: -10 }}
                           animate={{ opacity: 1, x: 0 }}
                           transition={{ delay: idx * 0.05 }}
                           className="relative flex items-start gap-3.5 z-10"
                        >
                           {/* Icon Node */}
                           <div className={`w-9 h-9 rounded-full ${milestone.bg} border-2 border-white dark:border-slate-950 flex-shrink-0 flex items-center justify-center shadow-md`}>
                              <milestone.icon className={`w-4 h-4 ${milestone.color}`} />
                           </div>
                           {/* Text Content with dedicated horizontal spacing */}
                           <div className="flex flex-col min-w-0 pt-0.5">
                              <span className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{milestone.label}</span>
                              <span className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">{milestone.date}</span>
                              <p className="text-[10px] text-slate-600 dark:text-slate-400 mt-1 leading-normal">{milestone.description}</p>
                           </div>
                        </motion.div>
                     ))}
                  </div>
               </div>

               {/* Section 2: Reservation Analytics */}
               <div className="grid grid-cols-2 gap-4">
                  <div className="p-5 rounded-3xl bg-emerald-50/80 dark:bg-emerald-500/[0.03] border border-emerald-200/80 dark:border-emerald-500/10 flex flex-col gap-3 group hover:border-emerald-400/60 dark:hover:border-emerald-500/30 transition-all hover:cursor-pointer">
                     <div className="flex items-center justify-between">
                        <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-500/10 flex items-center justify-center">
                           <UserPlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <div className="px-2 py-0.5 bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-full text-[8px] font-bold">Reserved</div>
                     </div>
                     <div className="flex flex-col">
                        <span className="text-3xl font-bold text-slate-900 dark:text-white">{reservedCount}</span>
                        <span className="text-[9px] font-bold text-slate-500 mt-1">Confirmed Seats</span>
                     </div>
                  </div>

                  <div className="p-5 rounded-3xl bg-red-50/80 dark:bg-red-500/[0.03] border border-red-200/80 dark:border-red-500/10 flex flex-col gap-3 group hover:border-red-400/60 dark:hover:border-red-500/30 transition-all hover:cursor-pointer">
                     <div className="flex items-center justify-between">
                        <div className="w-8 h-8 rounded-xl bg-red-100 dark:bg-red-500/10 flex items-center justify-center">
                           <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-500" />
                        </div>
                        <div className="px-2 py-0.5 bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-500 rounded-full text-[8px] font-bold">Renewal Risk</div>
                     </div>
                     <div className="flex flex-col">
                        <span className="text-3xl font-bold text-slate-900 dark:text-white">{expiredCount}</span>
                        <span className="text-[9px] font-bold text-slate-500 mt-1">Status: Expired</span>
                     </div>
                  </div>
               </div>
            </div>
         </CardContent>
      </Card>
   );
}
