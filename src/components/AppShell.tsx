"use client";

import AdminSidebar from '@/components/AdminSidebar';
import Footer from '@/components/Footer';
import ModeratorSidebar from '@/components/ModeratorSidebar';
import Navbar from '@/components/Navbar';
import RightActionBar from '@/components/RightActionBar';
import PWAInstallPrompt from '@/components/PWAInstallPrompt';
import { useTheme } from '@/components/theme-provider';
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from '@/contexts/auth-context';
import { cn } from '@/lib/utils';
import { usePathname } from 'next/navigation';
import { createContext,Suspense,useContext,useEffect,useState } from 'react';


import UniversalAccessBlockScreen from '@/components/UniversalAccessBlockScreen';
import { FCMTokenManager } from '@/components/FCMTokenManager';
import FloatingPermissionBanner from '@/components/FloatingPermissionBanner';
import MapRuntimeBootstrap from '@/components/maps/MapRuntimeBootstrap';
import ResponsiveLayoutRoot from '@/components/layout/ResponsiveLayoutRoot';

interface SidebarContextType {
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
}

const SidebarContext = createContext<SidebarContextType>({
  collapsed: false,
  setCollapsed: () => { },
  mobileOpen: false,
  setMobileOpen: () => { },
});

export const useSidebar = () => useContext(SidebarContext);

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { currentUser, userData, loading: authLoading, signOut } = useAuth();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { theme } = useTheme();

  // Check if user access has been revoked or suspended by admin
  const isAccessRevoked =
    !authLoading &&
    currentUser &&
    userData &&
    userData.status &&
    ['suspended', 'inactive', 'revoked', 'soft_blocked'].includes(String(userData.status).toLowerCase());

  // Determine if we're on landing page
  const isLandingPage = pathname === '/';

  // Determine if we're on login page
  const isLoginPage = pathname === '/login';

  // Determine if we're in admin area
  const isAdminArea = pathname?.startsWith('/admin');

  // Determine if we're in moderator area
  const isModeratorArea = pathname?.startsWith('/moderator');

  // Determine if we're on apply pages
  const isApplyPage = pathname?.startsWith('/apply');
  const isApplyFormPage = pathname === '/apply/form';
  const isApplyLandingPage = pathname === '/apply';
  const isContactPage = pathname === '/contact';

  // Determine if we're on terms and conditions page (has custom layout)
  const isTermsPage = pathname === '/terms-and-conditions';

  // Determine if we're on privacy policy page (has custom layout)
  const isPrivacyPage = pathname === '/privacy-policy';

  // Determine if we're on full-height workspace pages (no footer required)
  const isFleetMapPage = pathname === '/admin/fleet-map' || pathname === '/moderator/fleet-map' || pathname?.startsWith('/admin/fleet-map') || pathname?.startsWith('/moderator/fleet-map');
  const isVerificationPage = pathname === '/admin/verification' || pathname === '/moderator/verification' || pathname?.startsWith('/admin/verification') || pathname?.startsWith('/moderator/verification');
  const isWorkspaceHubPage = pathname?.startsWith('/admin/smart-allocation') || pathname?.startsWith('/moderator/smart-allocation') || pathname === '/admin/moderators';

  // User Rule: Footer is ONLY shown on top-level dashboard pages (/student and /driver).
  // All sub-pages (Track Bus, Bus Pass, Renewal, Profile, Notifications, Driver Live Tracking, Scan Pass, Students, etc.) NEVER show the footer.
  const isStudentArea = pathname?.startsWith('/student');
  const isDriverArea = pathname?.startsWith('/driver');
  const isSubPage = (isStudentArea && pathname !== '/student') || (isDriverArea && pathname !== '/driver');

  // Show navbar/footer based on specific page logic
  // Update: Hide footer on /apply/form, terms, privacy, fleet-map, verification, full-height workspace routes, and all student/driver sub-pages
  const showNavAndFooter = !authLoading && !isLandingPage && !isLoginPage && !isApplyPage && !isContactPage && !isTermsPage && !isPrivacyPage && currentUser;
  const showGlobalNavbar = showNavAndFooter && !isAdminArea && !isModeratorArea; // Hide top navbar for Admin and Moderator
  const showRightBar =
    Boolean(pathname) &&
    [
      '/admin/students',
      '/moderator/students',
      '/admin/drivers',
      '/moderator/drivers',
      '/admin/buses',
      '/moderator/buses',
      '/admin/routes',
      '/moderator/routes',
      '/admin/applications',
      '/moderator/applications',
      '/admin/renewal-service',
      '/moderator/renewal-service',
      '/admin/verification',
      '/moderator/verification',
      '/admin/smart-allocation',
      '/moderator/smart-allocation',
    ].some((prefix) => pathname === prefix || pathname?.startsWith(`${prefix}/`));
  const showGlobalFooter = !authLoading && !isLandingPage && !isLoginPage && !isApplyFormPage && !isApplyLandingPage && !isContactPage && !isTermsPage && !isPrivacyPage && !isFleetMapPage && !isVerificationPage && !isWorkspaceHubPage && !isSubPage && currentUser;

  // Show sidebar for admin/moderator only after auth is ready
  const showSidebar = !authLoading && (isAdminArea || isModeratorArea) && currentUser && userData;

  // Handle mobile menu toggle
  const handleMenuToggle = () => {
    setMobileOpen(prev => !prev);
  };

  // Close mobile menu on route change
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  // Close mobile menu on escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && mobileOpen) {
        setMobileOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [mobileOpen]);

  // Prevent body scroll when mobile menu is open
  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileOpen]);

  if (isAccessRevoked) {
    return (
      <TooltipProvider delayDuration={0}>
        <UniversalAccessBlockScreen userData={userData} onLogout={signOut} />
      </TooltipProvider>
    );
  }

  return (
    <>
      {Boolean(currentUser) && <MapRuntimeBootstrap />}
      <TooltipProvider delayDuration={0}>
        <SidebarContext.Provider value={{
          collapsed: sidebarCollapsed,
          setCollapsed: setSidebarCollapsed,
          mobileOpen,
          setMobileOpen
        }}>
          <ResponsiveLayoutRoot>
            <div className="app-shell tabular-nums" suppressHydrationWarning>
            {showGlobalNavbar && (
              <div id="app-navbar" suppressHydrationWarning>
                <Navbar
                  onMenuToggle={handleMenuToggle}
                  isSidebarOpen={mobileOpen}
                />
              </div>
            )}

            {showSidebar ? (
              // Grid layout for admin/moderator with sidebar
              <>
                <div
                  suppressHydrationWarning
                  className={cn("admin-layout bg-[#E8EBED] dark:bg-[#060914] text-[#1C1E21] dark:text-white transition-colors duration-200")}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: sidebarCollapsed
                      ? showRightBar
                        ? 'var(--sidebar-width-collapsed) minmax(0, 1fr) 76px'
                        : 'var(--sidebar-width-collapsed) minmax(0, 1fr)'
                      : showRightBar
                        ? 'var(--sidebar-width-expanded) minmax(0, 1fr) 76px'
                        : 'var(--sidebar-width-expanded) minmax(0, 1fr)',
                    gridTemplateRows: '1fr auto',
                    minHeight: '100dvh',
                  }}
                >
                  {/* Sidebar Column - Hidden on mobile (shown via drawer) */}
                  <div
                    className="hidden md:block"
                    style={{
                      gridColumn: 1,
                      gridRow: '1 / 3',
                      position: 'sticky',
                      top: 0,
                      height: '100dvh',
                      overflow: 'auto',
                      zIndex: 50
                    }}
                  >
                    {isAdminArea ? <AdminSidebar /> : <ModeratorSidebar />}
                  </div>

                  {/* Main Content Column */}
                  <main
                    suppressHydrationWarning
                    className={cn(
                      "main-content",
                      isWorkspaceHubPage && "lg:overflow-hidden lg:h-[100dvh] lg:max-h-[100dvh]"
                    )}
                    style={{
                      gridColumn: 2,
                      gridRow: 1,
                      paddingTop: '0',
                      paddingRight: '0',
                      paddingLeft: '0',
                      paddingBottom: '0',
                      boxSizing: 'border-box',
                      minHeight: '100%',
                    }}
                  >
                    {children}
                  </main>

                  {/* Rightmost Action Bar Column - Only on Students & Drivers Hubs */}
                  {showRightBar && (
                    <div className="hidden md:block fixed right-0 top-0 h-dvh z-50">
                      <Suspense fallback={null}>
                        <RightActionBar />
                      </Suspense>
                    </div>
                  )}

                  {/* Footer in Main Content Column */}
                  {showGlobalFooter && (
                    <div id="app-footer" style={{ gridColumn: 2, gridRow: 2 }}>
                      <Footer />
                    </div>
                  )}
                </div>
              </>
            ) : (
              // Standard layout without sidebar
              <>
                <main suppressHydrationWarning className={`flex-grow flex flex-col w-full max-w-full min-w-0 overflow-x-hidden ${showNavAndFooter ? 'min-h-[calc(100dvh-48px)]' : 'min-h-dvh'}`}>
                  {children}
                </main>
                {showGlobalFooter && (
                  <div id="app-footer" className="pb-16 md:pb-0 bg-[#F5DFD5] dark:bg-[#0E0F12] transition-colors duration-200">
                    <Footer />
                  </div>
                )}
              </>
            )}

            {/* Floating Permission Banner (straddles bottom nav on mobile) - students/drivers only */}
            {!authLoading && Boolean(currentUser) && (userData?.role === 'student' || userData?.role === 'driver') && (
              <FloatingPermissionBanner />
            )}

            {/* PWA Install Prompt - Only shows on landing page */}
            {isLandingPage && <PWAInstallPrompt />}

            {/* FCM Token Manager - Students only */}
            {Boolean(currentUser) && userData?.role === 'student' && <FCMTokenManager />}
          </div>
          </ResponsiveLayoutRoot>
        </SidebarContext.Provider>
      </TooltipProvider>
    </>
  );
}

