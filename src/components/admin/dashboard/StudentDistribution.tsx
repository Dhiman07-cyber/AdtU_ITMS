"use client";

import { Badge } from '@/components/ui/badge';
import { Card,CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { motion } from "motion/react";
import {
	Moon,
	Sun,
	Users
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { ShiftDistributionData } from './types';

interface StudentDistributionProps {
  distribution: ShiftDistributionData[];
  totalStudents: number;
}

export default function StudentDistribution({ distribution, totalStudents }: StudentDistributionProps) {
  const morningData = distribution.find(d => d.name === 'Morning') || { name: 'Morning', value: 0 };
  const eveningData = distribution.find(d => d.name === 'Evening') || { name: 'Evening', value: 0 };

  const morningPercent = totalStudents > 0 ? Math.round((morningData.value / totalStudents) * 100) : 0;
  const eveningPercent = totalStudents > 0 ? Math.round((eveningData.value / totalStudents) * 100) : 0;

  const [hoveredShift, setHoveredShift] = useState<'Morning' | 'Evening' | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  const activeData = hoveredShift === 'Morning' ? morningData : hoveredShift === 'Evening' ? eveningData : null;

  return (
    <Card className="relative overflow-hidden bg-[#F7F9FB] dark:bg-[#11192C] border-[#CFD6DF] dark:border-slate-700/60 shadow-lg shadow-slate-900/5 dark:shadow-2xl h-full transition-colors duration-300 dark:hover:bg-[#162038] flex flex-col">
      <CardContent className="p-4 md:p-6 pt-2 md:pt-2 flex-1 flex flex-col">
        {/* Compact Header */}
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Users className="w-5 h-5" />
            </div>
            <div className="flex flex-col">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Student Shift Matrix</h3>
              <p className="text-[10px] text-slate-500 font-bold leading-none mt-1">Campus Enrollment</p>
            </div>
          </div>
          <Badge className="bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/20 text-[10px] font-bold px-2.5 py-0.5">
            {totalStudents} Total
          </Badge>
        </div>

        {/* Content Section: Horizontal Layout */}
        <div className="flex-1 flex flex-col md:flex-row items-center justify-center gap-10 py-2">
          {/* Pure SVG Donut Chart Container */}
          <div className="relative w-48 h-48 flex-shrink-0 flex items-center justify-center group">
            {/* Elegant Inner Decorative Center Disc */}
            <div className="absolute w-[108px] h-[108px] rounded-full border border-slate-200 dark:border-slate-700/60 bg-white dark:bg-[#11192C] shadow-inner flex flex-col items-center justify-center z-20 transition-all duration-700 pointer-events-none">
              <span className={cn(
                "text-3xl font-bold drop-shadow-xs transition-all duration-500",
                hoveredShift === 'Morning' ? "text-amber-600 dark:text-amber-400" : hoveredShift === 'Evening' ? "text-indigo-600 dark:text-indigo-400" : "text-slate-900 dark:text-white"
              )}>
                {activeData ? activeData.value : totalStudents}
              </span>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                {activeData ? activeData.name : "Students"}
              </span>
            </div>
            
            {/* Outer Subtle Accent Ring */}
            <div className="absolute w-[164px] h-[164px] rounded-full border border-indigo-500/10 pointer-events-none group-hover:scale-105 transition-transform duration-700 z-10" />

            {/* Precision Pure SVG Circular Arcs */}
            {(() => {
              const radius = 68;
              const circumference = 2 * Math.PI * radius;
              const total = totalStudents || 1;
              
              const morningRatio = totalStudents > 0 ? morningData.value / total : 0;
              const eveningRatio = totalStudents > 0 ? eveningData.value / total : 0;

              const morningLength = circumference * morningRatio;
              const eveningLength = circumference * eveningRatio;

              return (
                <svg className="w-full h-full overflow-visible" viewBox="0 0 200 200">
                  <defs>
                    {/* Soft ambient orange & indigo glows */}
                    <filter id="glow-orange" x="-20%" y="-20%" width="140%" height="140%">
                      <feGaussianBlur stdDeviation="6" result="blur" />
                      <feComposite in="SourceGraphic" in2="blur" operator="over" />
                    </filter>
                    <filter id="glow-indigo" x="-20%" y="-20%" width="140%" height="140%">
                      <feGaussianBlur stdDeviation="6" result="blur" />
                      <feComposite in="SourceGraphic" in2="blur" operator="over" />
                    </filter>
                  </defs>
                  
                  {/* Outer coordinated SVG rotated container group to prevent clipping */}
                  <g transform="rotate(-90 100 100)">
                    {/* Morning Arc Segment */}
                    {morningLength > 0 && (
                      <motion.circle
                        cx="100"
                        cy="100"
                        r={radius}
                        fill="transparent"
                        stroke="#f59e0b"
                        strokeWidth="16"
                        strokeDasharray={`${morningLength} ${circumference - morningLength}`}
                        strokeDashoffset="0"
                        className="transition-all duration-500 hover:cursor-pointer"
                        style={{
                          filter: hoveredShift === 'Morning' ? "url(#glow-orange)" : "none",
                          opacity: hoveredShift === null ? 0.75 : hoveredShift === 'Morning' ? 1.0 : 0.35
                        }}
                        onMouseEnter={() => setHoveredShift('Morning')}
                        onMouseLeave={() => setHoveredShift(null)}
                      />
                    )}

                    {/* Evening Arc Segment */}
                    {eveningLength > 0 && (
                      <motion.circle
                        cx="100"
                        cy="100"
                        r={radius}
                        fill="transparent"
                        stroke="#6366f1"
                        strokeWidth="16"
                        strokeDasharray={`${eveningLength} ${circumference - eveningLength}`}
                        strokeDashoffset={-morningLength}
                        className="transition-all duration-500 hover:cursor-pointer"
                        style={{
                          filter: hoveredShift === 'Evening' ? "url(#glow-indigo)" : "none",
                          opacity: hoveredShift === null ? 0.75 : hoveredShift === 'Evening' ? 1.0 : 0.35
                        }}
                        onMouseEnter={() => setHoveredShift('Evening')}
                        onMouseLeave={() => setHoveredShift(null)}
                      />
                    )}
                  </g>
                </svg>
              );
            })()}
          </div>

          {/* Structured Details Cards */}
          <div className="flex-1 flex flex-col gap-4 w-full md:max-w-[280px]">
            <motion.div 
               animate={{ 
                 scale: hoveredShift === 'Morning' ? 1.03 : 1,
                 x: hoveredShift === 'Morning' ? 6 : 0,
               }}
               className={cn(
                 "flex items-center p-3.5 rounded-3xl border transition-all group overflow-hidden relative hover:cursor-pointer",
                 hoveredShift === 'Morning'
                   ? "bg-amber-50/90 border-amber-300 dark:bg-amber-500/10 dark:border-amber-500/30"
                   : "bg-[#E8EBED] border-[#CFD6DF] hover:border-amber-300/80 dark:bg-[#172136] dark:border-slate-700/60 dark:hover:border-amber-500/20"
               )}
               onMouseEnter={() => setHoveredShift('Morning')}
               onMouseLeave={() => setHoveredShift(null)}
            >
              <div className="absolute top-0 right-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
                <Sun className="w-12 h-12 text-amber-500" />
              </div>
              <div className={cn(
                "w-11 h-11 rounded-2xl border flex items-center justify-center mr-4 transition-all",
                hoveredShift === 'Morning' ? "bg-amber-500/20 border-amber-500/40" : "bg-amber-500/10 border-amber-500/20"
              )}>
                <Sun className="w-5 h-5 text-amber-600 dark:text-amber-500" />
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] font-bold text-slate-500 mb-0.5">Morning Batch</span>
                <div className="flex items-baseline gap-2">
                   <span className="text-xl font-bold text-slate-900 dark:text-white">{morningData.value}</span>
                   <span className="text-[10px] font-bold text-amber-600 dark:text-amber-500/80">{morningPercent}%</span>
                </div>
              </div>
            </motion.div>

            <motion.div 
               animate={{ 
                 scale: hoveredShift === 'Evening' ? 1.03 : 1,
                 x: hoveredShift === 'Evening' ? 6 : 0,
               }}
               className={cn(
                 "flex items-center p-3.5 rounded-3xl border transition-all group overflow-hidden relative hover:cursor-pointer",
                 hoveredShift === 'Evening'
                   ? "bg-indigo-50/90 border-indigo-300 dark:bg-indigo-500/10 dark:border-indigo-500/30"
                   : "bg-[#E8EBED] border-[#CFD6DF] hover:border-indigo-300/80 dark:bg-[#172136] dark:border-slate-700/60 dark:hover:border-indigo-500/20"
               )}
               onMouseEnter={() => setHoveredShift('Evening')}
               onMouseLeave={() => setHoveredShift(null)}
            >
              <div className="absolute top-0 right-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
                <Moon className="w-12 h-12 text-indigo-500" />
              </div>
              <div className={cn(
                "w-11 h-11 rounded-2xl border flex items-center justify-center mr-4 transition-all",
                hoveredShift === 'Evening' ? "bg-indigo-500/20 border-indigo-500/40" : "bg-indigo-500/10 border-indigo-500/20"
              )}>
                <Moon className="w-5 h-5 text-indigo-600 dark:text-indigo-500" />
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] font-bold text-slate-500 mb-0.5">Evening Batch</span>
                <div className="flex items-baseline gap-2">
                   <span className="text-xl font-bold text-slate-900 dark:text-white">{eveningData.value}</span>
                   <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-500/80">{eveningPercent}%</span>
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
