export default function AdminLoading() {
  return (
    <div className="itms-admin-container space-y-6 pb-16">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-8 w-56 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
          <div className="h-4 w-80 rounded bg-slate-200/70 dark:bg-zinc-800/50" />
        </div>
        <div className="hidden md:flex gap-2">
          <div className="h-9 w-24 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
          <div className="h-9 w-24 rounded-lg bg-slate-200 dark:bg-zinc-800/80" />
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-20 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/60"
          />
        ))}
      </div>

      <div className="h-72 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/60" />
    </div>
  );
}
