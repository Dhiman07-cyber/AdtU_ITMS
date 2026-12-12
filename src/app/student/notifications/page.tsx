"use client";

import NotificationCardV2 from "@/components/NotificationCardV2";
import { Button } from "@/components/ui/button";
import { Card,CardContent } from "@/components/ui/card";
import { Tabs,TabsContent,TabsList,TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/contexts/auth-context";
import { useNotifications } from "@/contexts/NotificationContext";
import { useToast } from "@/contexts/toast-context";
import { Bell,Bus,Clock,Info,MapPin,RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect,useState } from "react";

type TabType = 'all' | 'trip' | 'notice' | 'pickup' | 'dropoff' | 'announcement';

export default function StudentNotificationsPage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();

  const [activeTab, setActiveTab] = useState<TabType>('all');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const {
    notifications: allNotifications,
    unreadCount,
    loading,
    markAsRead,
    markAllAsRead,
    refresh
  } = useNotifications();

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await refresh();
    addToast('Notifications refreshed', 'success');
    setIsRefreshing(false);
  };

  // Automatically mark all received notifications as read when visiting the page
  useEffect(() => {
    if (loading || !currentUser) return;

    const markAllVisibleAsRead = async () => {
      const unreadReceived = allNotifications.filter(n =>
        !n.isRead &&
        !n.isDeletedGlobally &&
        n.sender.userId !== currentUser.uid
      );

      if (unreadReceived.length > 0) {
        try {
          await markAllAsRead(unreadReceived.map(n => n.id));
        } catch (err) {
          console.error('Error auto-marking notifications as read:', err);
        }
      }
    };

    markAllVisibleAsRead();
  }, [loading, allNotifications, currentUser, markAllAsRead]);

  // Filter notifications by type
  const filteredNotifications = activeTab === 'all'
    ? allNotifications
    : allNotifications.filter(n => n.type === activeTab);

  // Count notifications by type
  const getCountByType = (type: TabType) => {
    if (type === 'all') return allNotifications.length;
    return allNotifications.filter(n => n.type === type).length;
  };



  const getTabIcon = (type: TabType) => {
    switch (type) {
      case 'all': return <Bell className="h-4 w-4" />;
      case 'trip': return <Bus className="h-4 w-4" />;
      case 'notice': return <Info className="h-4 w-4" />;
      case 'pickup': return <MapPin className="h-4 w-4" />;
      case 'dropoff': return <MapPin className="h-4 w-4" />;
      default: return <Bell className="h-4 w-4" />;
    }
  };


  if (!currentUser) {
    return (
      <div className="min-h-screen p-6 max-w-6xl mx-auto space-y-6 animate-pulse pt-20">
        <div className="h-10 w-48 bg-slate-200 dark:bg-zinc-800 rounded-md" />
        <div className="h-64 bg-slate-100 dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-800" />
      </div>
    );
  }

  return (
    <div className="flex-1 w-full max-w-full min-w-0 min-h-screen flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
      <div className="max-w-6xl mx-auto px-3.5 sm:px-6 pt-16 sm:pt-20 pb-16 sm:pb-24 space-y-4 sm:space-y-6 w-full min-w-0">
        {/* Enhanced Header with Responsive Spacing & WCAG Contrast */}
        <div className="relative overflow-hidden rounded-2xl md:rounded-3xl p-4 sm:p-6 shadow-xl border border-rose-200/80 dark:border-white/10 bg-gradient-to-r from-rose-500 via-purple-600 to-indigo-600 dark:from-blue-600 dark:via-indigo-600 dark:to-purple-700 text-white">
          <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="p-2.5 sm:p-3 rounded-2xl bg-white/20 backdrop-blur-md flex-shrink-0 shadow-inner">
                <Bell className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight leading-tight">
                  Notifications
                </h1>
                <p className="text-xs sm:text-sm text-white/90 mt-0.5 font-medium">
                  Stay updated with announcements, schedule changes and transit alerts
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
              <Button
                size="sm"
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="h-9 px-3.5 bg-white/20 hover:bg-white/30 text-white border border-white/30 backdrop-blur-md font-bold text-xs uppercase tracking-wider rounded-xl transition-all active:scale-95 whitespace-nowrap cursor-pointer shadow-sm"
              >
                <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>
          </div>
        </div>

        <Tabs defaultValue="all" value={activeTab} onValueChange={(value) => setActiveTab(value as TabType)} className="space-y-4">
          {/* Responsive High-Contrast Tab List */}
          <TabsList className="grid w-full grid-cols-5 gap-1 bg-white/95 dark:bg-gray-900/90 backdrop-blur-xl border border-rose-200/70 dark:border-white/10 rounded-2xl p-1.5 shadow-md h-auto">
            <TabsTrigger
              value="all"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-rose-500 data-[state=active]:to-purple-600 dark:data-[state=active]:from-blue-600 dark:data-[state=active]:to-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <Bell className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[11px] sm:text-xs">All</span>
              {getCountByType('all') > 0 && (
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/20 font-bold">
                  {getCountByType('all')}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="trip"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-rose-500 data-[state=active]:to-purple-600 dark:data-[state=active]:from-blue-600 dark:data-[state=active]:to-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <Bus className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[11px] sm:text-xs">Trip</span>
              {getCountByType('trip') > 0 && (
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/20 font-bold">
                  {getCountByType('trip')}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="notice"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-rose-500 data-[state=active]:to-purple-600 dark:data-[state=active]:from-blue-600 dark:data-[state=active]:to-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <Info className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[11px] sm:text-xs">Notice</span>
              {getCountByType('notice') > 0 && (
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/20 font-bold">
                  {getCountByType('notice')}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="pickup"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-rose-500 data-[state=active]:to-purple-600 dark:data-[state=active]:from-blue-600 dark:data-[state=active]:to-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <MapPin className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[11px] sm:text-xs">Pickup</span>
              {getCountByType('pickup') > 0 && (
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/20 font-bold">
                  {getCountByType('pickup')}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="dropoff"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 py-2 px-1 sm:px-3 rounded-xl font-semibold text-xs transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-rose-500 data-[state=active]:to-purple-600 dark:data-[state=active]:from-blue-600 dark:data-[state=active]:to-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span className="text-[11px] sm:text-xs">Drop</span>
              {getCountByType('dropoff') > 0 && (
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/20 font-bold">
                  {getCountByType('dropoff')}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent value={activeTab} className="space-y-3">
            {loading ? (
              <div className="space-y-3 md:space-y-4">
                {[1, 2, 3].map((i) => (
                  <Card key={i} className="animate-pulse border-rose-100 dark:border-white/10 bg-white/80 dark:bg-gray-900/80 p-4 rounded-2xl">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-full bg-rose-100 dark:bg-gray-800 shrink-0" />
                      <div className="space-y-2 flex-1">
                        <div className="h-4 w-48 bg-rose-100 dark:bg-gray-800 rounded" />
                        <div className="h-3 w-full bg-rose-50 dark:bg-gray-900 rounded" />
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            ) : filteredNotifications.length === 0 ? (
              <Card className="border border-rose-200/70 dark:border-white/10 shadow-lg shadow-rose-950/5 dark:shadow-xl bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl rounded-2xl md:rounded-3xl overflow-hidden">
                <CardContent className="py-14 sm:py-20 text-center space-y-4">
                  <div className="inline-flex p-4 sm:p-5 bg-gradient-to-br from-rose-50 to-purple-50 dark:from-white/5 dark:to-white/10 rounded-3xl border border-rose-100 dark:border-white/10 shadow-sm">
                    <div className="text-rose-500 dark:text-blue-400">
                      {getTabIcon(activeTab)}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                      {activeTab === 'all' ? 'No notifications' : `No ${activeTab} notifications`}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                      {activeTab === 'all'
                        ? "You're all caught up! You'll receive real-time alerts about your bus schedule and corridor here."
                        : `You'll see ${activeTab} updates here as soon as they are announced.`}
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4 md:space-y-6">
                {filteredNotifications.map((notification) => (
                  <div key={notification.id} style={{ contentVisibility: 'auto', containIntrinsicSize: '0 80px' }}>
                    <NotificationCardV2
                      notification={notification}
                      onMarkAsRead={markAsRead}
                      onRefresh={refresh}
                    />
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
