"use client";

import FleetMap from "@/components/maps/FleetMap";

export default function ModeratorFleetMapPage() {
  return (
    <div className="fleet-map-page-container w-full min-h-dvh lg:h-dvh lg:max-h-dvh overflow-y-auto lg:overflow-hidden no-scrollbar bg-[#E8EBED] dark:bg-[#18191A] p-3 sm:p-3.5 pb-3.5 sm:pb-4 flex flex-col box-border">
      <FleetMap role="moderator" />
    </div>
  );
}
