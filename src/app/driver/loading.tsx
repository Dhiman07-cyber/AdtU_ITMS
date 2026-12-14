export default function DriverLoading() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-6 pb-12 space-y-5">
      <div className="h-36 rounded-3xl border border-white/10 bg-white/80 dark:bg-[#0c101d]/90" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-32 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-gray-900/80"
          />
        ))}
      </div>
      <div className="h-64 rounded-2xl border border-white/10 bg-white/80 dark:bg-[#0c101d]/90" />
    </div>
  );
}
