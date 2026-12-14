"use client";

export const PageTransition = ({ children }: { children: React.ReactNode }) => {
    return (
        <div className="w-full h-full flex-1 flex flex-col animate-page-enter">
            {children}
        </div>
    );
};
