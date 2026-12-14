export default function StudentLoading() {
  return (
    <div className="w-full max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-16 sm:pt-20 pb-12 space-y-5">
      <div className="h-36 rounded-2xl md:rounded-3xl border border-rose-200/60 dark:border-white/10 bg-white/80 dark:bg-gray-900/80" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-32 rounded-2xl border border-rose-200/60 dark:border-white/10 bg-white/80 dark:bg-gray-900/80"
          />
        ))}
      </div>
      <div className="h-64 rounded-2xl md:rounded-3xl border border-rose-200/60 dark:border-white/10 bg-white/80 dark:bg-gray-900/80" />
    </div>
  );
}
