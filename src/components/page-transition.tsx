"use client";

import { motion } from "motion/react";

export const PageTransition = ({ children }: { children: React.ReactNode }) => {
    return (
        <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.99 }}
            transition={{
                duration: 0.18,
                ease: [0.16, 1, 0.3, 1] // Apple iOS fluid high-responsiveness curve
            }}
            className="w-full h-full flex-1 flex flex-col"
        >
            {children}
        </motion.div>
    );
};
