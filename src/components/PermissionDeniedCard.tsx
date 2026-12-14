"use client";

import { Button } from "@/components/ui/button";
import { ArrowLeft,ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";

interface PermissionDeniedCardProps {
    title?: string;
    description?: string;
    actionName?: string;
    showGoBack?: boolean;
    onClose?: () => void;
}

export function PermissionDeniedCard({
    title = "Operation Not Allowed",
    description,
    actionName,
    showGoBack = true,
    onClose,
}: PermissionDeniedCardProps) {
    const router = useRouter();

    const formattedDescription =
        description ||
        (actionName
            ? `This moderator is not allowed to perform the operation "${actionName}".`
            : "This moderator is not allowed to perform this operation.");

    return (
        <div className="flex items-center justify-center px-4 py-8 min-h-[65dvh] sm:min-h-[420px] w-full">
            <div className="bg-[#F6F8FA] dark:bg-gray-900 border border-zinc-300/80 dark:border-gray-800 rounded-2xl shadow-lg p-5 sm:p-6 max-w-md w-full text-left space-y-4 sm:space-y-5 transition-all duration-200">
                <div className="flex flex-col sm:flex-row items-center sm:items-start text-center sm:text-left gap-3.5 sm:gap-4">
                    <div className="p-3 bg-rose-100 dark:bg-red-950/50 text-rose-600 dark:text-red-400 border border-rose-200 dark:border-red-900/40 rounded-xl flex-shrink-0">
                        <ShieldAlert className="w-6 h-6" />
                    </div>
                    <div className="space-y-1.5 flex-1 min-w-0">
                        <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-gray-100 leading-snug">
                            {title}
                        </h3>
                        <p className="text-xs sm:text-sm font-normal text-slate-600 dark:text-gray-400 leading-relaxed">
                            {formattedDescription}
                        </p>
                    </div>
                </div>

                {(onClose || showGoBack) && (
                    <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-3 border-t border-zinc-200 dark:border-gray-800">
                        {onClose && (
                            <Button
                                type="button"
                                className="w-full sm:w-auto bg-white hover:bg-zinc-100 text-slate-800 border border-zinc-300 dark:bg-gray-800 dark:hover:bg-gray-700 dark:text-gray-100 dark:border-gray-600 font-medium px-4 py-2 text-xs sm:text-sm rounded-xl"
                                onClick={onClose}
                            >
                                Close
                            </Button>
                        )}
                        {showGoBack && (
                            <Button
                                type="button"
                                className="w-full sm:w-auto bg-white hover:bg-zinc-100 text-slate-800 border border-zinc-300 dark:bg-gray-800 dark:hover:bg-gray-700 dark:text-gray-100 dark:border-gray-600 font-medium px-4 py-2 text-xs sm:text-sm rounded-xl inline-flex items-center justify-center gap-2"
                                onClick={() => router.back()}
                            >
                                <ArrowLeft className="w-4 h-4" />
                                Go Back
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
