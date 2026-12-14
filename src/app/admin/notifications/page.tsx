"use client";

import NotificationCardV2 from "@/components/NotificationCardV2";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card,CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/auth-context";
import { useNotifications } from '@/contexts/NotificationContext';
import { useToast } from "@/contexts/toast-context";
import { cn } from "@/lib/utils";
import {
	Bell,
	Inbox,
	Loader2,
	Plus,
	RefreshCw,
	Search,
	Send,
	Truck,
	User
} from "lucide-react";
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useEffect,useMemo,useRef,useState } from "react";

// Deferred: the create/edit form is a heavy (~700-line) component that's only
// needed when an admin opens it. Loading it lazily keeps the list view's
// initial JS payload small for fast first paint on low-end devices.
const NotificationFormV2 = dynamic(() => import("@/components/NotificationFormV2"), {
  ssr: false,
});

type TabType = 'all' | 'moderator' | 'driver' | 'sent';

export default function AdminNotificationsPage() {
  const router = useRouter();
  const { currentUser, userData } = useAuth();
  const { addToast } = useToast();

  // Use the user-specific notification hook
  const {
    notifications,
    unreadCount,
    loading,
    error,
    markAsRead,
    deleteGlobally,
    editNotification,
    refresh,
    markAllAsRead
  } = useNotifications();


  const markedRef = useRef<string[]>([]);


  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refresh();
      addToast('Notifications refreshed', 'success');
    } catch (e) {
      addToast('Failed to refresh notifications', 'error');
    } finally {
      setIsRefreshing(false);
    }
  };

  // Warm the lazily-loaded create/edit form chunk during idle time so the first
  // "Create Notification" click opens instantly instead of waiting on a download.
  useEffect(() => {
    const preload = () => { import("@/components/NotificationFormV2"); };
    const w = window as any;
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(preload, { timeout: 2500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = setTimeout(preload, 1500);
    return () => clearTimeout(t);
  }, []);

  // Automatically mark all received notifications as read when visiting the page or switching tabs
  useEffect(() => {
    if (loading || !currentUser) return;

    const markAllVisibleAsRead = async () => {
      const unreadIds = notifications
        .filter(n => !n.isRead && !n.isDeletedGlobally && n.sender.userId !== currentUser.uid)
        .map(n => n.id)
        .filter(id => !markedRef.current.includes(id));

      if (unreadIds.length > 0) {
        try {
          markedRef.current = [...markedRef.current, ...unreadIds];
          await markAllAsRead(unreadIds);
        } catch (err) {
          console.error('Error auto-marking notifications as read:', err);
        }
      }
    };

    if (activeTab === 'all' || activeTab === 'moderator' || activeTab === 'driver') {
      markAllVisibleAsRead();
    }
  }, [activeTab, loading, notifications, currentUser, markAllAsRead]);

  // Bucket notifications in a SINGLE pass instead of 5 separate array scans
  // on every render. Recomputes only when notifications or the user change.
  const { receivedNotifications, modNotifications, driverNotificationsCount, sentNotifications } = useMemo(() => {
    const uid = currentUser?.uid;
    const received: typeof notifications = [];
    const mod: typeof notifications = [];
    const driver: typeof notifications = [];
    const sent: typeof notifications = [];

    for (const n of notifications) {
      if (n.sender.userId === uid) {
        sent.push(n);
        continue;
      }
      received.push(n);
      if (n.sender.userRole === 'moderator') mod.push(n);
      else if (n.sender.userRole === 'driver') driver.push(n);
    }

    return {
      receivedNotifications: received,
      modNotifications: mod,
      driverNotificationsCount: driver,
      sentNotifications: sent,
    };
  }, [notifications, currentUser?.uid]);

  // Filtered list for the active tab + search query
  const filteredNotifications = useMemo(() => {
    let baseList = receivedNotifications;
    switch (activeTab) {
      case 'moderator': baseList = modNotifications; break;
      case 'driver': baseList = driverNotificationsCount; break;
      case 'sent': baseList = sentNotifications; break;
      case 'all':
      default: baseList = receivedNotifications; break;
    }
    if (!searchQuery.trim()) return baseList;
    const q = searchQuery.toLowerCase();
    return baseList.filter((n) =>
      (n.title || '').toLowerCase().includes(q) ||
      (n.content || '').toLowerCase().includes(q) ||
      (n.sender?.userName || '').toLowerCase().includes(q)
    );
  }, [activeTab, searchQuery, receivedNotifications, modNotifications, driverNotificationsCount, sentNotifications]);

  // Handlers — stable identities so memoized NotificationCardV2 instances
  // don't re-render on every parent update.
  const handleMarkAsRead = async (notificationId: string) => {
    try {
      await markAsRead(notificationId);
      addToast('Marked as read', 'success');
    } catch (error) {
      addToast('Failed to mark as read', 'error');
    }
  };

  const handleEdit = async (notificationId: string, updates: { content: string }) => {
    try {
      await editNotification(notificationId, updates);
      addToast('Notification updated successfully', 'success');
    } catch (error) {
      addToast('Failed to update notification', 'error');
    }
  };

  const handleDeleteGlobally = async (notificationId: string) => {
    try {
      await deleteGlobally(notificationId);
      addToast('Notification deleted for everyone', 'success');
    } catch (error) {
      addToast('Failed to delete notification', 'error');
    }
  };

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-500">Error loading notifications</p>
          <Button onClick={refresh} className="mt-4">
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="itms-admin-container space-y-6">
      {/* Header */}
      <div className="itms-page-header-container mb-6">
        <div className="flex items-center justify-between w-full gap-2">
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-foreground truncate leading-tight pb-1">
            Notifications
          </h1>

            {/* Desktop action toolbar */}
            <div className="hidden md:flex items-center gap-2 shrink-0">
              <Button
                onClick={() => setCreateDialogOpen(true)}
                onMouseEnter={() => { import("@/components/NotificationFormV2"); }}
                onFocus={() => { import("@/components/NotificationFormV2"); }}
                className="bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1.5 h-8 px-3 text-xs font-semibold rounded-md cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Create Notification
              </Button>
            </div>

            {/* Mobile Actions - Same line as Notifications at rightmost end */}
            <div className="flex md:hidden items-center gap-2 shrink-0">
              <Button
                size="sm"
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="h-8 px-3 bg-white dark:bg-zinc-800 hover:bg-gray-50 dark:hover:bg-zinc-700 text-gray-700 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 border border-gray-200 dark:border-zinc-700 shadow-sm rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all shrink-0"
              >
                <RefreshCw className={cn("h-3.5 w-3.5 transition-transform duration-500", isRefreshing ? "animate-spin text-blue-600" : "group-hover:rotate-180")} />
                <span>Refresh</span>
              </Button>
              <Button
                onClick={() => setCreateDialogOpen(true)}
                onMouseEnter={() => { import("@/components/NotificationFormV2"); }}
                onFocus={() => { import("@/components/NotificationFormV2"); }}
                className="bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-lg shrink-0 cursor-pointer active:scale-95 transition-all"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create</span>
              </Button>
            </div>
          </div>
          <p className="text-muted-foreground mt-1 text-xs sm:text-sm truncate">
            Manage and send notifications to all users
          </p>
        </div>

        {/* Main White Card (Feedback Management Nested Pattern) */}
        <Card className="bg-white dark:bg-[#0d1117] border-[#D0D5DD] dark:border-gray-800 shadow-sm py-0 min-h-[calc(100dvh-130px)] flex flex-col">
          <CardContent className="p-4 sm:p-5 space-y-4 flex-1 flex flex-col">
            {/* Top Controls: Search Left + 4 Filter Tabs Right */}
            <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
              <div className="relative flex-1 w-full">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Search notifications..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 h-9 text-xs sm:text-sm bg-[#EAECEF]/70 dark:bg-[#161b22] border-[#D0D5DD] dark:border-gray-700 text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex w-full md:w-auto gap-1 bg-[#EAECEF] dark:bg-[#161b22] p-1 rounded-xl border border-[#D0D5DD] dark:border-gray-800 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setActiveTab('all')}
                  className={cn(
                    "flex-1 md:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap",
                    activeTab === 'all'
                      ? "bg-blue-600 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/5"
                  )}
                >
                  <Inbox className="h-3.5 w-3.5 shrink-0" />
                  <span>All</span>
                  {receivedNotifications.length > 0 && (
                    <Badge variant="secondary" className="ml-0.5 text-[10px] px-1.5 py-0 h-4 min-w-4 rounded-full font-bold">
                      {receivedNotifications.length}
                    </Badge>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('moderator')}
                  className={cn(
                    "flex-1 md:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap",
                    activeTab === 'moderator'
                      ? "bg-blue-600 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/5"
                  )}
                >
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">Mods</span>
                  <span className="hidden sm:inline">From Moderators</span>
                  {modNotifications.length > 0 && (
                    <Badge variant="secondary" className="ml-0.5 text-[10px] px-1.5 py-0 h-4 min-w-4 rounded-full font-bold">
                      {modNotifications.length}
                    </Badge>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('driver')}
                  className={cn(
                    "flex-1 md:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap",
                    activeTab === 'driver'
                      ? "bg-blue-600 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/5"
                  )}
                >
                  <Truck className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">Drivers</span>
                  <span className="hidden sm:inline">From Drivers</span>
                  {driverNotificationsCount.length > 0 && (
                    <Badge variant="secondary" className="ml-0.5 text-[10px] px-1.5 py-0 h-4 min-w-4 rounded-full font-bold">
                      {driverNotificationsCount.length}
                    </Badge>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('sent')}
                  className={cn(
                    "flex-1 md:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap",
                    activeTab === 'sent'
                      ? "bg-blue-600 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/5"
                  )}
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  <span>Sent</span>
                  {sentNotifications.length > 0 && (
                    <Badge variant="secondary" className="ml-0.5 text-[10px] px-1.5 py-0 h-4 min-w-4 rounded-full font-bold">
                      {sentNotifications.length}
                    </Badge>
                  )}
                </button>
              </div>
            </div>

            {/* Content Area */}
            {loading && notifications.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-16">
                <Loader2 className="h-10 w-10 animate-spin text-blue-600 dark:text-blue-500 mb-4" />
                <p className="text-slate-500 dark:text-gray-400 text-sm">Loading notifications...</p>
              </div>
            ) : filteredNotifications.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-16 rounded-2xl bg-gradient-to-br from-slate-100 to-slate-200/70 dark:from-[#161b22] dark:to-[#1c2128] border border-slate-300/80 dark:border-gray-700/60">
                <div className="h-14 w-14 bg-white/90 dark:bg-gray-800 rounded-full flex items-center justify-center mb-4 border border-slate-200 dark:border-gray-700 shadow-xs">
                  {activeTab === 'moderator' ? (
                    <User className="h-6 w-6 text-slate-500 dark:text-zinc-400" />
                  ) : activeTab === 'driver' ? (
                    <Truck className="h-6 w-6 text-slate-500 dark:text-zinc-400" />
                  ) : activeTab === 'sent' ? (
                    <Send className="h-6 w-6 text-slate-500 dark:text-zinc-400" />
                  ) : (
                    <Inbox className="h-6 w-6 text-slate-500 dark:text-zinc-400" />
                  )}
                </div>
                <h3 className="text-base font-semibold text-slate-800 dark:text-gray-200">
                  {searchQuery.trim()
                    ? 'No matching notifications'
                    : activeTab === 'moderator'
                      ? 'No notifications from moderators'
                      : activeTab === 'driver'
                        ? 'No notifications from drivers'
                        : activeTab === 'sent'
                          ? 'No sent notifications'
                          : 'No notifications yet'}
                </h3>
                <p className="text-slate-600 dark:text-gray-400 mt-1 text-xs sm:text-sm max-w-xs text-center">
                  {searchQuery.trim()
                    ? 'Try adjusting your search keywords.'
                    : 'Notifications will appear here once received or sent.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredNotifications.map((notification) => (
                  <NotificationCardV2
                    key={notification.id}
                    notification={notification}
                    onMarkAsRead={handleMarkAsRead}
                    onEdit={handleEdit}
                    onDeleteGlobally={handleDeleteGlobally}
                    onRefresh={refresh}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Create Notification Dialog — mounted only when opened to defer its chunk */}
        {createDialogOpen && (
          <NotificationFormV2
            open={createDialogOpen}
            onClose={() => setCreateDialogOpen(false)}
            onSuccess={() => {
              refresh();
              setCreateDialogOpen(false);
            }}
          />
        )}
      </div>
  );
}
