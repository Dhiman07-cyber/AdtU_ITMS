"use client";

import { Avatar,AvatarFallback,AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card,CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/auth-context";
import { useRouter } from "next/navigation";
import { useEffect,useMemo,useState } from "react";
// Migrated: Server-side API → PostgreSQL (no Firestore client reads)
import { StatusBadge } from "@/components/application/status-badge";
import { CardLoader } from '@/components/LoadingSpinner';
import type { AlternativeBusData } from '@/components/smart-allocation/AlternativeBusPicker';
import AlternativeBusPicker from '@/components/smart-allocation/AlternativeBusPicker';
import type { BusData as RPBusData,StudentData as RPStudentData } from '@/components/smart-allocation/ReassignmentPanel';
import ReassignmentPanel from '@/components/smart-allocation/ReassignmentPanel';
import { Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { invalidateCollectionCache,useApiCollection } from '@/hooks/useApiCollection';
import { useLocalAndServerSearch } from '@/hooks/useLocalAndServerSearch';
import { useModeratorPermissions } from '@/hooks/useModeratorPermissions';
import { cn } from "@/lib/utils";
import {
	AlertTriangle,ArrowRightLeft,
	Bus as BusIcon,
	Calendar,
	Check,
	ChevronDown,
	Clock,
	Eye,
	FileText,
	Loader2,
	Phone,
	RefreshCw,
	Search,
	Shield,
	SlidersHorizontal,User,
	X
} from "lucide-react";

import { useToast } from '@/contexts/toast-context';
import { getUpcomingStatus,isUpcomingApplication } from '@/lib/utils/application-eligibility';

import { PermissionDeniedCard } from '@/components/PermissionDeniedCard';

export default function ModeratorApplicationsPage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { showToast } = useToast();
  const { canApplicationView, canApplicationApprove, canApplicationReject, loading: permsLoading } = useModeratorPermissions();

  // Server-side API reads from PostgreSQL — no Firestore client reads
  const { data: pendingApplications, loading, refresh: refreshApplications } = useApiCollection('applications', {
    pageSize: 50, orderByField: 'createdAt', orderDirection: 'desc',
    autoRefresh: false, // MANUAL REFRESH ONLY
  });
  const { data: routes, loading: routesLoading, refresh: refreshRoutes } = useApiCollection('routes', {
    pageSize: 50, orderByField: 'routeName', orderDirection: 'asc',
    autoRefresh: false,
  });
  const { data: buses, loading: busesLoading, refresh: refreshBuses } = useApiCollection('buses', {
    pageSize: 50, orderByField: 'busNumber', orderDirection: 'asc',
    autoRefresh: false,
  });

  const isDataLoading = loading || routesLoading || busesLoading;

  const [error, setError] = useState("");
  const [activeSection, setActiveSection] = useState<'applications' | 'upcoming' | 'renewals'>('applications');
  const [approving, setApproving] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [selectedApplication, setSelectedApplication] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [processedIds, setProcessedIds] = useState<Set<string>>(new Set());

  // ── Inline resolution modals ────────────────────────────────────────────────
  const [reassignmentTarget, setReassignmentTarget] = useState<{
    item: any;
    busId: string;
    busData: RPBusData;
    busStudents: RPStudentData[];
  } | null>(null);
  const [alternativePickerTarget, setAlternativePickerTarget] = useState<{
    item: any;
    currentBus: AlternativeBusData;
    alternatives: AlternativeBusData[];
  } | null>(null);
  const [loadingBusStudents, setLoadingBusStudents] = useState(false);
  const [stagedBusesTrigger, setStagedBusesTrigger] = useState(0);

  const stagedBuses = useMemo(() => {
    const map = new Map<string, { busId: string; busNumber: string; routeId: string; routeName: string }>();
    if (typeof window === 'undefined') return map;
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('staged_bus_')) {
        const appId = key.replace('staged_bus_', '');
        try {
          const data = JSON.parse(sessionStorage.getItem(key) || '{}');
          if (data.busId) {
            map.set(appId, data);
          }
        } catch (e) {
          console.error(e);
        }
      }
    }
    return map;
  }, [stagedBusesTrigger, pendingApplications]);

  /** Fetch active students on a given bus and open the ReassignmentPanel. */
  const openReassignmentForBus = async (item: any, capacityStatus: ReturnType<typeof getCapacityStatus>) => {
    const { busNumber: busLabel, shift: capShift } = capacityStatus;
    // Determine the actual bus id from the application data (the same logic
    // getCapacityStatus uses to find the bus).
    const appBusId = item.formData?.busId || item.formData?.routeId?.replace('route_', 'bus_') || '';
    const selectedBus = buses.find((b: any) => b.id === appBusId || b.busId === appBusId);
    if (!selectedBus) {
      showToast('Could not identify the overloaded bus', 'error');
      return;
    }
    setLoadingBusStudents(true);
    try {
      // Query active students currently assigned to this bus via API (PostgreSQL)
      const token = await currentUser?.getIdToken();
      const res = await fetch(`/api/students?busId=${encodeURIComponent(appBusId)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const studentsData = res.ok ? await res.json() : [];
      const busStudents: RPStudentData[] = studentsData.map((s: any) => ({
          id: s.id,
          fullName: s.fullName || s.name || s.id,
          enrollmentId: s.enrollmentId,
          stop_name: s.stop_name || '',
          busId: s.busId || s.busId || appBusId,
          shift: s.shift,
          semester: s.semester,
          phone: s.phoneNumber || s.phone,
          photoURL: s.profilePhotoUrl || s.photoURL,
      }));

      // Convert buses to ReassignmentPanel's BusData format
      const rpBuses: RPBusData[] = buses.map((b: any) => {
        const matchedRoute = routes.find((r: any) => r.routeId === b.routeId || r.id === b.routeId);
        const rawStops: Array<{ id?: string; stop_name?: string; name?: string; sequence?: number }> =
          matchedRoute?.stops || b.route?.stops || b.stops || [];
        const stops = rawStops.map((s: any) => ({
          id: s.id || s.stop_name || s.name || '',
          name: s.name || s.stop_name || s.id || '',
          sequence: s.sequence ?? 0,
        }));
        return {
          id: b.id || b.busId || '',
          busNumber: b.busNumber || b.id || '',
          routeId: b.routeId,
          routeName: b.routeName || matchedRoute?.routeName || (b.route?.routeName) || '',
          currentMembers: b.currentMembers || 0,
          capacity: b.capacity || b.totalCapacity || 55,
          shift: b.shift || 'both',
          stops,
          load: b.load || { morningCount: 0, eveningCount: 0 },
          route: matchedRoute || b.route || null,
        };
      });

      const currentBusRpb: RPBusData = rpBuses.find(b => b.id === appBusId) || {
        id: appBusId,
        busNumber: selectedBus.busNumber || `Bus-${appBusId}`,
        capacity: selectedBus.capacity || selectedBus.totalCapacity || 55,
        currentMembers: selectedBus.currentMembers || 0,
        shift: selectedBus.shift || 'both',
        stops: [],
        load: selectedBus.load || { morningCount: 0, eveningCount: 0 },
      };

      setReassignmentTarget({ item, busId: appBusId, busData: currentBusRpb, busStudents });
    } catch (err: any) {
      showToast(err?.message || 'Failed to load bus data', 'error');
    } finally {
      setLoadingBusStudents(false);
    }
  };

  /** O(1) inverted index mapping normalized stop names to route IDs */
  const stopToRouteIdsMap = useMemo(() => {
    const map = new Map<string, string[]>();
    routes.forEach((route: any) => {
      const routeId = route.routeId || route.id;
      if (!routeId) return;
      const route_stops = route.stops || [];
      route_stops.forEach((stop: any) => {
        const rsId = (stop.stop_name || stop.id || stop.name || '').toLowerCase().trim();
        const rsName = (stop.name || stop.stop_name || '').toLowerCase().trim();
        if (rsId) {
          if (!map.has(rsId)) map.set(rsId, []);
          if (!map.get(rsId)!.includes(routeId)) map.get(rsId)!.push(routeId);
        }
        if (rsName && rsName !== rsId) {
          if (!map.has(rsName)) map.set(rsName, []);
          if (!map.get(rsName)!.includes(routeId)) map.get(rsName)!.push(routeId);
        }
      });
    });
    return map;
  }, [routes]);

  /** Open the alternative-bus picker for a Case 2 application. */
  const openAlternativePicker = (item: any) => {
    const studentShift = (item.formData?.shift || 'Morning').toLowerCase();
    const appBusId = item.formData?.busId || item.formData?.routeId?.replace('route_', 'bus_') || '';
    const stop_name = item.formData?.stop_name || '';

    // Current (full) bus
    const currentBusDoc = buses.find((b: any) => b.id === appBusId || b.busId === appBusId);
    const currentBus: AlternativeBusData = currentBusDoc
      ? {
          id: currentBusDoc.id || currentBusDoc.busId || appBusId,
          busNumber: currentBusDoc.busNumber || `Bus-${appBusId}`,
          capacity: currentBusDoc.capacity || currentBusDoc.totalCapacity || 55,
          shift: currentBusDoc.shift || 'both',
          routeId: currentBusDoc.routeId,
          routeName: currentBusDoc.routeName || currentBusDoc.route?.routeName,
          load: currentBusDoc.load,
          currentMembers: currentBusDoc.currentMembers,
        }
      : { id: appBusId, busNumber: `Bus-${appBusId}`, capacity: 55, shift: 'both' };

    // Alternative buses (O(1) inverted index lookup)
    const normStopName = stop_name.toLowerCase().trim();
    const matchingRouteIds = stopToRouteIdsMap.get(normStopName) || [];

    const alternatives: AlternativeBusData[] = buses
      .filter((b: any) => {
        if ((b.id || b.busId) === appBusId) return false;
        if (!matchingRouteIds.includes(b.routeId)) return false;
        // Shift compatibility
        const bShift = (b.shift || 'Both').toLowerCase();
        if (studentShift === 'morning' && bShift !== 'morning' && bShift !== 'both') return false;
        if (studentShift === 'evening' && bShift !== 'both') return false;
        // Has capacity
        const busTotalCapacity = b.capacity || b.totalCapacity || 55;
        let busShiftLoad = 0;
        if (studentShift === 'morning') busShiftLoad = b.load?.morningCount ?? b.morningLoad ?? 0;
        else busShiftLoad = b.load?.eveningCount ?? b.eveningLoad ?? 0;
        return (busTotalCapacity - busShiftLoad) > 0;
      })
      .map((b: any) => ({
        id: b.id || b.busId || '',
        busNumber: b.busNumber || b.id || '',
        capacity: b.capacity || b.totalCapacity || 55,
        shift: b.shift || 'both',
        routeId: b.routeId,
        routeName: b.routeName || b.route?.routeName,
        load: b.load || { morningCount: 0, eveningCount: 0 },
        currentMembers: b.currentMembers,
      }));

    setAlternativePickerTarget({
      item,
      currentBus,
      alternatives,
    });
  };

  // Manual refresh handler - refreshes applications and renewals sections
  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      invalidateCollectionCache('applications');
      invalidateCollectionCache('buses');
      await Promise.all([
        refreshApplications(),
        refreshRoutes(),
        refreshBuses()
      ]);
    } catch (error) {
      console.error('Error refreshing applications:', error);
      setError("Failed to refresh data");
    } finally {
      setIsRefreshing(false);
    }
  };

  // Filter & Search States
  const [searchQuery, setSearchQuery] = useState("");
  const [shiftFilter, setShiftFilter] = useState<string[]>([]);

  // Local-First + Server Fallback search (Fix 133)
  const {
    items: searchedApplications,
    isSearching: isSearchLoading,
    isServerFallback,
  } = useLocalAndServerSearch<any>({
    items: pendingApplications,
    searchTerm: searchQuery,
    localMatcher: (item, query) => {
      const q = query.toLowerCase();
      const fn = (item.formData?.fullName || item.form_data?.fullName || item.studentName || '').toLowerCase();
      const en = (item.formData?.enrollmentId || item.form_data?.enrollmentId || item.enrollmentId || '').toLowerCase();
      const ph = (item.formData?.phoneNumber || item.form_data?.phoneNumber || '').toLowerCase();
      const em = (item.applicantEmail || item.email || item.formData?.studentEmail || '').toLowerCase();
      const id = (item.applicationId || item.application_id || item.id || '').toLowerCase();
      const bus = (item.busNumber || item.formData?.busNumber || '').toLowerCase();
      return fn.includes(q) || en.includes(q) || ph.includes(q) || em.includes(q) || id.includes(q) || bus.includes(q);
    },
    apiEndpoint: '/api/applications/all',
    responseExtractor: (data) => data.applications || data || [],
    getId: (item) => item.applicationId || item.application_id || item.id,
  });

  // Derive renewalRequests directly from searchedApplications dataset — zero redundant roundtrips
  const renewalRequests: any[] = useMemo(() => {
    return (searchedApplications || [])
      .filter((row: any) => {
        const state = row.state || '';
        const type = row.applicationType || row.application_type || '';
        const id = row.applicationId || row.application_id || row.id;
        return (state === 'submitted' || state === 'awaiting_verification' || state === 'pending') &&
               (type === 'renewal' || type === 'renewal_after_soft_block') &&
               !processedIds.has(id);
      })
      .map((row: any) => ({
        id: row.applicationId || row.application_id || row.id,
        applicationId: row.applicationId || row.application_id || row.id,
        studentId: row.applicantUid || row.applicant_uid || row.studentId,
        enrollmentId: row.formData?.enrollmentId || row.form_data?.enrollmentId || '',
        studentName: row.formData?.studentName || row.form_data?.studentName || row.applicantEmail || '',
        totalFee: row.formData?.totalFee || row.form_data?.totalFee || 0,
        durationYears: row.formData?.durationYears || row.form_data?.durationYears || 0,
        paymentMode: row.formData?.paymentMode || row.form_data?.paymentMode || 'online',
        paymentId: row.formData?.paymentId || row.form_data?.paymentId || row.paymentId || '',
        receiptImageUrl: row.formData?.receiptImageUrl || row.form_data?.receiptImageUrl || '',
        studentEmail: row.formData?.studentEmail || row.form_data?.studentEmail || row.applicantEmail || '',
        paidAt: row.formData?.paidAt || row.form_data?.paidAt || row.createdAt || row.created_at || '',
        status: row.state || 'pending',
        createdAt: row.createdAt || row.created_at,
        busNumber: row.busNumber || row.bus_number || row.formData?.busNumber || row.form_data?.busNumber || '',
        formData: row.formData || row.form_data || {},
      }));
  }, [searchedApplications, processedIds]);

  useEffect(() => {
    if (userData && userData.role !== "moderator") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  // Freshers queue: submitted, current-session (non-upcoming) applications.
  const applicationApplications = useMemo(
    () => searchedApplications.filter((app: any) => {
      const type = app.applicationType || app.application_type || '';
      const isRenewal = type === 'renewal' || type === 'renewal_after_soft_block';
      return app.state === 'submitted' && !isUpcomingApplication(app) && !isRenewal;
    }),
    [searchedApplications]
  );

  // Upcoming queue: submitted future-session applications.
  const upcomingApplications = useMemo(
    () => searchedApplications.filter((app: any) =>
      (app.state === 'submitted' && isUpcomingApplication(app)) || app.state === 'verified_upcoming' || app.state === 'pending_seat_allocation'
    ),
    [searchedApplications]
  );

  const getBusDisplayFromRoute = (routeId: string) => {
    if (!routeId) return 'Not Assigned';
    if (routesLoading || busesLoading) return 'Loading...';

    const route = routes?.find(r => r.routeId === routeId || r.id === routeId);
    if (!route) {
      const routeNum = routeId.replace(/\D/g, '');
      return routeNum ? `Route ${routeNum}` : routeId;
    }

    const busId = route.busId || route.busId;
    if (!busId) return `Route ${route.routeName || routeId}`;

    const bus = buses?.find(b => b.busId === busId || b.id === busId);
    if (!bus) {
      const busNum = busId.replace(/\D/g, '') || '?';
      return `Bus ${busNum}`;
    }

    return `${bus.busNumber || 'Bus'} (${route.routeName || 'Route'})`;
  };

  /**
   * Real-time capacity status check for an application.
   * Checks if the selected bus is at capacity for the student's shift.
   * Returns: { needsCapacityReview, reassignmentReason, busNumber, shift }
   */
  const getCapacityStatus = (item: any): {
    needsCapacityReview: boolean;
    reassignmentReason: 'bus_full_only_option' | 'bus_full_alternatives_exist' | 'no_issue';
    busNumber: string;
    shift: string;
  } => {
    // Upcoming applications do not check capacity or occupy seats until activation
    if (isUpcomingApplication(item)) {
      return {
        needsCapacityReview: false,
        reassignmentReason: 'no_issue',
        busNumber: item.formData?.busAssigned || 'Unknown',
        shift: item.formData?.shift || 'Morning'
      };
    }

    // If stored data already has capacity review info, use it
    if (item.needsCapacityReview && item.reassignmentReason) {
      return {
        needsCapacityReview: item.needsCapacityReview,
        reassignmentReason: item.reassignmentReason,
        busNumber: item.formData?.busAssigned || 'Unknown',
        shift: item.formData?.shift || 'Morning'
      };
    }

    // Real-time check from loaded buses data
    const busId = item.formData?.busId;
    const routeId = item.formData?.routeId;
    const stop_name = item.formData?.stop_name;
    const studentShift = (item.formData?.shift || 'Morning').toLowerCase();

    if (!busId || buses.length === 0) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue', busNumber: 'Unknown', shift: studentShift };
    }

    // Find the selected bus
    const selectedBus = buses.find((b: any) => b.id === busId || b.busId === busId);
    if (!selectedBus) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue', busNumber: 'Unknown', shift: studentShift };
    }

    const busNumber = selectedBus.busNumber || `Bus-${busId}`;
    const totalCapacity = selectedBus.totalCapacity || selectedBus.capacity || 50;

    // Get shift-specific load from bus document
    // The bus doc has: load.morningCount, load.eveningCount OR morningLoad, eveningLoad
    let shiftLoad = 0;
    if (studentShift === 'morning') {
      shiftLoad = selectedBus.load?.morningCount ?? selectedBus.morningLoad ?? 0;
    } else if (studentShift === 'evening') {
      shiftLoad = selectedBus.load?.eveningCount ?? selectedBus.eveningLoad ?? 0;
    } else {
      // For "both" shift, check both
      const morningLoad = selectedBus.load?.morningCount ?? selectedBus.morningLoad ?? 0;
      const eveningLoad = selectedBus.load?.eveningCount ?? selectedBus.eveningLoad ?? 0;
      shiftLoad = Math.max(morningLoad, eveningLoad);
    }

    const availableSeats = totalCapacity - shiftLoad;
    const isFull = availableSeats <= 0;

    if (!isFull) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue', busNumber, shift: studentShift };
    }

    // Bus is full - check if alternatives exist for this stop
    // Find all buses that serve this stop (via routes) and have capacity
    const normalizedStopName = (stop_name || '').toLowerCase().trim();
    const matchingRouteIds = stopToRouteIdsMap.get(normalizedStopName) || [];

    // Find alternative buses (on matching routes, with capacity, compatible with shift)
    const alternativeBuses = buses.filter((bus: any) => {
      if ((bus.id || bus.busId) === busId) return false; // Exclude current bus
      if (!matchingRouteIds.includes(bus.routeId)) return false; // Must serve the stop

      // Check shift compatibility
      const busShift = (bus.shift || 'Both').toLowerCase();
      if (studentShift === 'morning' && busShift !== 'morning' && busShift !== 'both') return false;
      if (studentShift === 'evening' && busShift !== 'both') return false;

      // Check if bus has capacity for the shift
      const busTotalCapacity = bus.totalCapacity || bus.capacity || 50;
      let busShiftLoad = 0;
      if (studentShift === 'morning') {
        busShiftLoad = bus.load?.morningCount ?? bus.morningLoad ?? 0;
      } else if (studentShift === 'evening') {
        busShiftLoad = bus.load?.eveningCount ?? bus.eveningLoad ?? 0;
      }

      return (busTotalCapacity - busShiftLoad) > 0;
    });

    if (alternativeBuses.length > 0) {
      // Case 2: Bus is full but alternatives exist
      return { needsCapacityReview: true, reassignmentReason: 'bus_full_alternatives_exist', busNumber, shift: studentShift };
    } else {
      // Case 1: Bus is full and no alternatives
      return { needsCapacityReview: true, reassignmentReason: 'bus_full_only_option', busNumber, shift: studentShift };
    }
  };

  const filteredData = useMemo(() => {
    const isApplicationSection = activeSection === 'applications' || activeSection === 'upcoming';
    let data = activeSection === 'applications'
      ? applicationApplications
      : activeSection === 'upcoming'
        ? upcomingApplications
        : renewalRequests;

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      data = data.filter((item: any) => {
        if (isApplicationSection) {
          return (
            item.formData?.fullName?.toLowerCase().includes(query) ||
            item.formData?.enrollmentId?.toLowerCase().includes(query) ||
            item.formData?.phoneNumber?.includes(query)
          );
        } else {
          const name = item.studentName || '';
          const enrollment = item.enrollmentId || '';
          const bus = item.busNumber || '';
          return (
            name.toLowerCase().includes(query) ||
            enrollment.toLowerCase().includes(query) ||
            bus.toLowerCase().includes(query)
          );
        }
      });
    }

    if (shiftFilter.length > 0 && isApplicationSection) {
      data = data.filter((item: any) => {
        const itemShift = (item.formData?.shift || 'both').toLowerCase();
        return shiftFilter.some(f => {
          if (f === 'morning') return itemShift === 'morning' || itemShift === 'both';
          if (f === 'evening') return itemShift === 'evening' || itemShift === 'both';
          if (f === 'both') return itemShift === 'both';
          return false;
        });
      });
    }

    if (isApplicationSection && processedIds.size > 0) {
      data = data.filter((item: any) => !processedIds.has(item.applicationId || item.uid));
    }

    return data;
  }, [activeSection, applicationApplications, upcomingApplications, renewalRequests, searchQuery, shiftFilter, processedIds]);

  const [reassignModalTarget, setReassignModalTarget] = useState<{ applicationId: string; studentName?: string; busName?: string; shift?: string } | null>(null);

  const handleRetryActivation = async (applicationId: string, itemData?: any) => {
    if (!currentUser) return;
    setApproving(applicationId);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/run-session-activation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ applicationId }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        const summary = data?.summary || data || {};
        const activatedCount = summary.activated ?? data?.activated ?? 0;

        if (activatedCount > 0) {
          showToast('Student application re-approved and seat allocated successfully!', 'success');
          setProcessedIds((prev) => {
            const next = new Set(prev);
            next.add(applicationId);
            return next;
          });
          await handleRefresh();
          setError('');
        } else {
          // Capacity full — open dark reddish warning modal card
          const studentName = itemData?.formData?.fullName || itemData?.full_name || itemData?.applicantEmail || 'Student';
          const routeId = itemData?.routeId || itemData?.formData?.routeId || '';
          const busName = getBusDisplayFromRoute(routeId);
          const shift = (itemData?.shift || itemData?.formData?.shift || 'Morning');
          setReassignModalTarget({
            applicationId,
            studentName,
            busName,
            shift,
          });
        }
      } else {
        const studentName = itemData?.formData?.fullName || itemData?.full_name || itemData?.applicantEmail || 'Student';
        const routeId = itemData?.routeId || itemData?.formData?.routeId || '';
        const busName = getBusDisplayFromRoute(routeId);
        const shift = (itemData?.shift || itemData?.formData?.shift || 'Morning');
        setReassignModalTarget({
          applicationId,
          studentName,
          busName,
          shift,
        });
      }
    } catch (err) {
      console.error('Re-approval error:', err);
      const studentName = itemData?.formData?.fullName || itemData?.full_name || itemData?.applicantEmail || 'Student';
      const routeId = itemData?.routeId || itemData?.formData?.routeId || '';
      const busName = getBusDisplayFromRoute(routeId);
      const shift = (itemData?.shift || itemData?.formData?.shift || 'Morning');
      setReassignModalTarget({
        applicationId,
        studentName,
        busName,
        shift,
      });
    } finally {
      setApproving(null);
    }
  };

  const handleApprove = async (applicationId: string, overrideBusId?: string) => {
    if (!currentUser) return;

    const appItem = pendingApplications.find((app: any) => app.applicationId === applicationId);
    const capStatus = appItem ? getCapacityStatus(appItem) : null;

    if (capStatus?.needsCapacityReview && capStatus.reassignmentReason === 'bus_full_only_option' && !overrideBusId) {
      const studentName = appItem?.formData?.fullName || appItem?.full_name || appItem?.applicantEmail || 'Student';
      const routeId = appItem?.routeId || appItem?.formData?.routeId || '';
      const busName = getBusDisplayFromRoute(routeId);
      const shift = (appItem?.shift || appItem?.formData?.shift || 'Morning');
      setReassignModalTarget({
        applicationId,
        studentName,
        busName,
        shift,
      });
      return false;
    }

    setApproving(applicationId);
    try {
      const token = await currentUser.getIdToken();
      const body: Record<string, unknown> = { applicationId, studentUid: applicationId };
      if (overrideBusId) body.overrideBusId = overrideBusId;
      const response = await fetch('/api/applications/approve-unauth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const studentName = appItem?.formData?.fullName || appItem?.full_name || appItem?.applicantEmail || 'Student';
        const routeId = appItem?.routeId || appItem?.formData?.routeId || '';
        const busName = getBusDisplayFromRoute(routeId);
        const shift = (appItem?.shift || appItem?.formData?.shift || 'Morning');
        setReassignModalTarget({
          applicationId,
          studentName,
          busName,
          shift,
        });
        return false;
      } else {
        setError("");
        // Clear staged bus selection if any
        sessionStorage.removeItem(`staged_bus_${applicationId}`);
        setStagedBusesTrigger(prev => prev + 1);

        // Format bus/route for toast
        const isUpcoming = appItem ? isUpcomingApplication(appItem) : false;
        const activeBusId = overrideBusId || appItem?.formData?.busId || appItem?.formData?.routeId?.replace('route_', 'bus_') || '';
        const selectedBus = buses.find((b: any) => (b.id || b.busId) === activeBusId);
        let busLabel = '';
        let routeLabel = '';
        if (selectedBus) {
          const busIdNum = activeBusId.replace(/[^0-9]/g, '');
          busLabel = `Bus-${busIdNum || activeBusId} (${selectedBus.busNumber})`;
          const routeIdVal = selectedBus.routeId || '';
          const routeNum = routeIdVal.replace(/[^0-9]/g, '');
          routeLabel = `Route-${routeNum || routeIdVal}`;
        }

        const msg = isUpcoming
          ? 'Upcoming application verified successfully! It will be activated when the new session begins.'
          : busLabel 
            ? `Application approved successfully with ${busLabel}${routeLabel ? ` on ${routeLabel}` : ''}!` 
            : 'Application approved successfully!';
        showToast(msg, 'success');

        // Optimistically hide the card
        setProcessedIds(prev => {
          const newSet = new Set(prev);
          newSet.add(applicationId);
          return newSet;
        });
        await handleRefresh();
        return true;
      }
    } catch (error) {
      console.error("Error approving application:", error);
      const studentName = appItem?.formData?.fullName || appItem?.full_name || appItem?.applicantEmail || 'Student';
      const routeId = appItem?.routeId || appItem?.formData?.routeId || '';
      const busName = getBusDisplayFromRoute(routeId);
      const shift = (appItem?.shift || appItem?.formData?.shift || 'Morning');
      setReassignModalTarget({
        applicationId,
        studentName,
        busName,
        shift,
      });
      return false;
    } finally {
      setApproving(null);
    }
  };

  // ── Case 2: alternative-bus selection → stage choice ───────────
  const handleAlternativeSelected = async (busId: string) => {
    if (!alternativePickerTarget) return;
    const { item } = alternativePickerTarget;
    
    // Find selected bus details
    const selectedBus = buses.find((b: any) => (b.id || b.busId) === busId);
    const busNum = selectedBus?.busNumber || busId;
    const routeId = selectedBus?.routeId || '';
    const routeName = selectedBus?.routeName || '';

    // Stage in sessionStorage
    const stageData = {
      busId,
      busNumber: busNum,
      routeId,
      routeName,
      stagedAt: Date.now()
    };
    sessionStorage.setItem(`staged_bus_${item.applicationId}`, JSON.stringify(stageData));

    const busIdNum = busId.replace(/[^0-9]/g, '');
    const formattedBusLabel = `Bus-${busIdNum || busId} (${busNum})`;

    showToast(`${formattedBusLabel} selected and staged for approval.`, 'success');
    setAlternativePickerTarget(null);
    setStagedBusesTrigger(prev => prev + 1);
  };

  // ── Case 1: reassignment completed → approve the now-unblocked application
  const handleReassignmentResolved = async () => {
    if (!reassignmentTarget) return;
    const { item } = reassignmentTarget;
    setReassignmentTarget(null);
    // The bus now has a freed seat — approve normally.
    const ok = await handleApprove(item.applicationId);
    if (ok) {
      showToast('Capacity freed and application approved', 'success');
    }
  };

  const handleRejectClick = (applicationId: string) => {
    setSelectedApplication(applicationId);
    setRejectionReason("");
    setShowRejectDialog(true);
  };

  const handleApproveRenewal = async (requestId: string) => {
    if (!currentUser) return;
    const renewalItem = renewalRequests.find(r => r.id === requestId);
    const busName = renewalItem?.busNumber ? `Bus ${renewalItem.busNumber}` : 'Requested Bus';

    setApproving(requestId);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/renewal-requests/approve-v2', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ requestId })
      });

      if (response.ok) {
        showToast('Renewal request approved successfully', 'success');
        setProcessedIds(prev => new Set([...prev, requestId]));
      } else {
        const studentName = renewalItem?.studentName || 'Student';
        setReassignModalTarget({
          applicationId: requestId,
          studentName,
          busName,
          shift: 'Morning',
        });
      }
    } catch (error) {
      console.error('Error approving renewal:', error);
      const studentName = renewalItem?.studentName || 'Student';
      setReassignModalTarget({
        applicationId: requestId,
        studentName,
        busName,
        shift: 'Morning',
      });
    } finally {
      setApproving(null);
    }
  };

  const confirmReject = async () => {
    if (!currentUser || !selectedApplication || !rejectionReason.trim()) return;

    setRejecting(selectedApplication);
    try {
      const token = await currentUser.getIdToken();
      if (activeSection === 'renewals') {
        const response = await fetch('/api/renewal-requests/reject', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            requestId: selectedApplication,
            reason: rejectionReason.trim(),
            rejectorName: userData?.displayName || userData?.fullName || 'Moderator',
            rejectorId: currentUser.uid
          })
        });

        if (!response.ok) {
          const errorData = await response.json();
          setError(errorData.error || "Failed to reject renewal request");
        } else {
          setError("");
          setShowRejectDialog(false);
          setRejectionReason("");
          setProcessedIds(prev => new Set([...prev, selectedApplication]));
          setSelectedApplication(null);
        }
      } else {
        const response = await fetch('/api/applications/reject-unauth', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ studentUid: selectedApplication, reason: rejectionReason })
        });

        if (!response.ok) {
          const errorData = await response.json();
          setError(errorData.error || "Failed to reject application");
        } else {
          setError("");
          // Clear staged bus selection if any
          sessionStorage.removeItem(`staged_bus_${selectedApplication}`);
          setStagedBusesTrigger(prev => prev + 1);
          
          setShowRejectDialog(false);
          setRejectionReason("");
          setProcessedIds(prev => {
            const newSet = new Set(prev);
            newSet.add(selectedApplication);
            return newSet;
          });
          await handleRefresh();
          setSelectedApplication(null);
        }
      }
    } catch (error) {
      setError("Failed to reject");
    } finally {
      setRejecting(null);
    }
  };

  if (!currentUser) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] flex items-center justify-center p-4">
        <Card className="bg-[#12131A] border-white/10">
          <CardContent className="py-8 text-center max-w-md">
            <Shield className="h-12 w-12 mx-auto mb-4 text-zinc-500" />
            <h2 className="text-xl font-semibold mb-2 text-white">Authentication Required</h2>
            <p className="text-zinc-400">
              You need to be signed in as a moderator to view applications.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!permsLoading && !canApplicationView) {
    return <PermissionDeniedCard title="Applications Section Restricted" actionName="Viewing Applications" showGoBack={false} />;
  }

  return (
    <div className="itms-admin-container space-y-6">
      {/* Page Header - Responsive Custom Implementation */}
      <div className="itms-page-header-container space-y-2 mb-8">
        <div className="flex items-center justify-between gap-2 w-full">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight pb-1 truncate">Student Applications</h1>
            <div className="hidden md:block shrink-0">
              <Badge className="text-[10px] font-bold px-2 py-0.5 bg-indigo-100 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/20 dark:text-indigo-400 dark:border-indigo-500/30 uppercase tracking-tight rounded-md">
                {activeSection === 'applications' ? 'Applications' : activeSection === 'upcoming' ? 'Upcoming' : 'Renewals'}: {filteredData.length}
              </Badge>
            </div>
          </div>
          {/* Desktop action toolbar */}
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              className="group h-8 px-3.5 bg-white/90 dark:bg-zinc-800/80 hover:bg-zinc-100 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 border border-zinc-300/80 dark:border-zinc-700/60 shadow-xs text-xs font-semibold rounded-lg transition-all duration-200 active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              onClick={handleRefresh}
              disabled={isRefreshing}
            >
              <RefreshCw className={cn(`mr-1.5 h-3 w-3 transition-transform duration-500`, isRefreshing ? "animate-spin" : "group-hover:rotate-180")} />
              <span>Refresh</span>
            </Button>
          </div>

          {/* Mobile Refresh Button - exact same line as Student Applications at rightmost end */}
          <div className="flex md:hidden items-center shrink-0">
            <Button
              size="sm"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="h-8 px-3 bg-white dark:bg-zinc-800 hover:bg-gray-50 dark:hover:bg-zinc-700 text-gray-700 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 border border-gray-200 dark:border-zinc-700 shadow-sm rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all shrink-0"
            >
              <RefreshCw className={cn("h-3.5 w-3.5 transition-transform duration-500", isRefreshing ? "animate-spin text-blue-600" : "group-hover:rotate-180")} />
              <span>Refresh</span>
            </Button>
          </div>
        </div>
        <p className="text-slate-500 dark:text-zinc-400 text-sm max-w-2xl">
          Review and manage all student bus application requests
        </p>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex gap-2 p-1 bg-slate-100 dark:bg-[#12131A]/40 border border-slate-200/90 dark:border-white/[0.05] rounded-lg flex-1 sm:flex-initial">
          <Button
            variant={activeSection === 'applications' ? 'default' : 'ghost'}
            onClick={() => setActiveSection('applications')}
            className={cn(
              "flex-1 gap-2 h-9",
              activeSection === 'applications' ? "bg-indigo-600 hover:bg-indigo-700 text-white" : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
            )}
            size="sm"
          >
            <FileText className="h-4 w-4" />
            Freshers
          </Button>
          <Button
            variant={activeSection === 'upcoming' ? 'default' : 'ghost'}
            onClick={() => setActiveSection('upcoming')}
            className={cn(
              "flex-1 gap-2 h-9 relative",
              activeSection === 'upcoming' ? "bg-indigo-600 hover:bg-indigo-700 text-white" : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
            )}
            size="sm"
          >
            <Calendar className="h-4 w-4" />
            Upcoming
            {upcomingApplications.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center text-[10px] font-bold min-w-[18px] h-[18px] px-1 rounded-full bg-purple-100 text-purple-700 border border-purple-200 dark:bg-purple-500/30 dark:text-purple-200 dark:border-purple-400/30">
                {upcomingApplications.length}
              </span>
            )}
          </Button>
          <Button
            variant={activeSection === 'renewals' ? 'default' : 'ghost'}
            onClick={() => setActiveSection('renewals')}
            className={cn(
              "flex-1 gap-2 h-9",
              activeSection === 'renewals' ? "bg-indigo-600 hover:bg-indigo-700 text-white" : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200"
            )}
            size="sm"
          >
            <ArrowRightLeft className="h-4 w-4" />
            Renewals
            {renewalRequests.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center text-[10px] font-bold min-w-[18px] h-[18px] px-1 rounded-full bg-purple-100 text-purple-700 border border-purple-200 dark:bg-purple-500/30 dark:text-purple-200 dark:border-purple-400/30">
                {renewalRequests.length}
              </span>
            )}
          </Button>
        </div>

        {(activeSection === 'applications' || activeSection === 'upcoming' || activeSection === 'renewals') && (
          <div className="flex flex-col sm:flex-row gap-2 flex-1 w-full font-sans">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 dark:text-zinc-500" />
              <Input
                placeholder="Search students..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 pr-8 h-10 w-full bg-[#EAECEF]/70 dark:bg-[#161b22] border-[#D0D5DD] dark:border-gray-700 focus:border-indigo-500/50 text-sm text-slate-900 dark:text-white"
              />
              {isSearchLoading && (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-slate-400 dark:text-zinc-400" />
              )}
            </div>
            {isServerFallback && (
              <div className="flex items-center">
                <span className="text-[10px] font-semibold text-sky-600 bg-sky-50 dark:bg-sky-950/40 dark:text-sky-400 px-2 py-0.5 rounded-full border border-sky-200 dark:border-sky-800">
                  Server Match
                </span>
              </div>
            )}
            <div className="flex gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="hidden md:flex h-10 gap-2 border-slate-200 dark:border-white/[0.05] bg-white dark:bg-[#12131A] text-slate-700 dark:text-zinc-200 text-sm">
                    <SlidersHorizontal className="h-4 w-4" />
                    Shift
                    <ChevronDown className="h-4 w-4 opacity-50" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="bg-white dark:bg-[#12131A] border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-300">
                  <DropdownMenuCheckboxItem
                    checked={shiftFilter.includes('morning')}
                    onCheckedChange={(c) => setShiftFilter(c ? [...shiftFilter, 'morning'] : shiftFilter.filter(s => s !== 'morning'))}
                  >Morning</DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={shiftFilter.includes('evening')}
                    onCheckedChange={(c) => setShiftFilter(c ? [...shiftFilter, 'evening'] : shiftFilter.filter(s => s !== 'evening'))}
                  >Evening</DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={shiftFilter.includes('both')}
                    onCheckedChange={(c) => setShiftFilter(c ? [...shiftFilter, 'both'] : shiftFilter.filter(s => s !== 'both'))}
                  >Both</DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {(searchQuery || shiftFilter.length > 0) && (
                <Button variant="ghost" onClick={() => { setSearchQuery(""); setShiftFilter([]); }} className="h-10 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-400/10">
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 text-red-600 dark:text-red-500 rounded-lg text-sm">
          {error}
        </div>
      )}

      {isDataLoading && filteredData.length === 0 ? (
        <div className="space-y-4">
          <CardLoader />
          <CardLoader />
          <CardLoader />
        </div>
      ) : filteredData.length === 0 ? (
        <Card className="bg-gradient-to-br from-slate-100 to-slate-200/70 dark:from-[#161b22] dark:to-[#1c2128] border border-slate-300/80 dark:border-gray-700/60 shadow-sm">
          <CardContent className="py-20 text-center">
            <div className="flex flex-col items-center gap-4">
              <FileText className="h-12 w-12 text-slate-400 dark:text-zinc-600" />
              <div className="space-y-1">
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">No items found</h3>
                <p className="text-slate-500 dark:text-zinc-500">There are no pending requests matching your criteria.</p>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {filteredData.map((item: any) => {
            const isApplication = activeSection === 'applications' || activeSection === 'upcoming';
            const isUpcoming = activeSection === 'upcoming';
            // Derived upcoming lifecycle status (no stored state): the frozen
            // eligibleApproval date alone decides waiting vs eligible.
            const upcomingStatus = isUpcoming
              ? getUpcomingStatus(item)
              : null;
            const isEligibleNow = upcomingStatus === 'eligible_for_approval';
            const key = isApplication ? item.applicationId : item.codeId;

            return (
              <Card key={key} style={{ contentVisibility: 'auto', containIntrinsicSize: '0 220px' }} className="group hover:border-indigo-300 dark:hover:border-indigo-500/20 transition-all duration-300 border-[#D0D5DD] dark:border-white/[0.05] bg-[#F5F7F9] dark:bg-[#12131A]/40 hover:bg-[#EAECEF]/80 dark:hover:bg-indigo-500/[0.03] shadow-sm hover:shadow-md overflow-hidden relative">
                <div className="absolute left-0 top-0 bottom-0 w-1 bg-indigo-500 transform scale-y-0 group-hover:scale-y-100 transition-transform duration-300" />

                {isApplication ? (() => {
                  // Get capacity status for this application (computed once on render)
                  const capacityStatus = getCapacityStatus(item);
                  const { needsCapacityReview, reassignmentReason, busNumber, shift } = capacityStatus;
                  const isExpanded = expandedCards.has(item.applicationId);
                  const toggleExpanded = () => {
                    setExpandedCards(prev => {
                      const next = new Set(prev);
                      if (next.has(item.applicationId)) {
                        next.delete(item.applicationId);
                      } else {
                        next.add(item.applicationId);
                      }
                      return next;
                    });
                  };

                  return (
                    <CardContent className="p-5">
                      <div className="flex flex-col gap-2">

                        {/* Header Section: Profile & Status */}
                        <div className="flex justify-between items-start">
                          <div className="flex items-start gap-4">
                            <Avatar className="h-12 w-12 ring-2 ring-slate-200 dark:ring-white/5 bg-slate-100 dark:bg-zinc-900 shadow-md dark:shadow-xl">
                              <AvatarImage src={item.formData?.profilePhotoUrl} />
                              <AvatarFallback className="bg-indigo-100 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 font-bold">
                                {item.formData?.fullName?.substring(0, 2).toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <div className="space-y-1">
                              <div className="flex items-center gap-2 mb-2">
                                <h3 className="font-bold text-base text-slate-900 dark:text-white leading-none">{item.formData?.fullName}</h3>
                                <StatusBadge status={item.state || 'submitted'} />
                              </div>
                              <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-3 mt-1">
                                <span className="flex items-center gap-1.5 bg-slate-100 dark:bg-zinc-900/50 px-2.5 py-1.5 md:py-0.5 rounded border border-slate-200 dark:border-white/5 font-mono text-[11px] md:text-xs text-slate-700 dark:text-zinc-300 w-full md:w-fit break-all">
                                  <User className="h-3 w-3 text-slate-500 dark:text-zinc-500 shrink-0" />
                                  {item.formData?.enrollmentId}
                                </span>
                                <span className="flex items-center gap-1.5 font-mono text-[11px] md:text-xs text-slate-600 dark:text-zinc-400 w-full md:w-auto px-1">
                                  <Phone className="h-3 w-3 text-slate-500 dark:text-zinc-500 shrink-0" />
                                  {item.formData?.phoneNumber}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Top Right: Payment Info (Desktop) */}
                          <div className="hidden md:flex flex-col items-end gap-2">
                            <Badge variant="outline" className={cn(
                              "gap-1.5 text-[10px] px-2.5 py-1 h-fit font-medium tracking-wide shadow-sm",
                              item.formData?.paymentInfo?.paymentMode === 'online' ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20" : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20"
                            )}>
                              <div className={cn("w-1.5 h-1.5 rounded-full", item.formData?.paymentInfo?.paymentMode === 'online' ? "bg-emerald-500 dark:bg-emerald-400" : "bg-amber-500 dark:bg-amber-400")} />
                              {item.formData?.paymentInfo?.paymentMode === 'online' ? 'ONLINE' : 'MANUAL'}
                            </Badge>
                            {item.formData?.paymentInfo?.amountPaid && (
                              <span className="text-xs font-mono font-bold text-slate-700 dark:text-zinc-500 bg-slate-100 dark:bg-zinc-900/80 px-2 py-1 rounded border border-slate-200 dark:border-white/5">
                                ₹{Number(item.formData.paymentInfo.amountPaid).toLocaleString('en-IN')}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Upcoming (future-session) lifecycle banner — indicates verification status */}
                        {isUpcoming && (
                          <div className="mt-3 rounded-lg p-3 border bg-indigo-50/80 dark:bg-indigo-500/5 border-indigo-200 dark:border-indigo-500/20 flex items-start gap-2.5">
                            <Clock className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                            <div className="flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-semibold text-xs text-indigo-800 dark:text-indigo-300">
                                  Upcoming Session Application
                                </h4>
                                {item.targetSession && (
                                  <Badge variant="outline" className="text-[9px] h-4 px-1.5 border-indigo-200 dark:border-white/10 text-indigo-700 dark:text-zinc-400">
                                    Session {item.targetSession.startYear}-{item.targetSession.endYear}
                                  </Badge>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 leading-relaxed">
                                This application is for the upcoming session and will transition to verified status upon review. It does not occupy a seat or affect capacity until session activation.
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Middle Section: Bus Info & Tags */}
                        <div className="space-y-3 mb-3">
                          {/* Desktop Layout */}
                          <div className="hidden md:flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300 group-hover:bg-slate-200/70 dark:group-hover:bg-zinc-800/60 transition-colors">
                              <BusIcon className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                              <span className="font-medium text-slate-900 dark:text-white/90">{item.formData?.busAssigned || getBusDisplayFromRoute(item.formData?.routeId)}</span>
                            </Badge>

                            {stagedBuses.has(item.applicationId) && (
                              <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/10 dark:text-purple-400 dark:border-purple-500/30 font-medium">
                                <Check className="h-3 w-3 text-purple-600 dark:text-purple-400 shrink-0" />
                                Staged Bus: {stagedBuses.get(item.applicationId)?.busNumber}
                              </Badge>
                            )}

                            <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300 capitalize">
                              <Clock className="h-3 -3 text-indigo-600 dark:text-indigo-400" />
                              {item.formData?.shift || 'Morning'}
                            </Badge>

                            {item.formData?.sessionInfo?.durationYears && (
                              <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300">
                                <Calendar className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                                {item.formData.sessionInfo.durationYears} Year Plan
                              </Badge>
                            )}

                            {needsCapacityReview && (
                              <Badge
                                variant="outline"
                                className={cn(
                                  "gap-1.5 text-[10px] py-1 px-2.5 cursor-pointer transition-all hover:scale-105 active:scale-95 select-none",
                                  reassignmentReason === 'bus_full_only_option'
                                    ? "bg-red-500/10 text-red-400 border-red-500/30 hover:bg-red-500/20 shadow-[0_0_10px_-3px_rgba(239,68,68,0.3)] animate-pulse"
                                    : "bg-amber-500/10 text-amber-400 border-amber-500/30 hover:bg-amber-500/20 shadow-[0_0_10px_-3px_rgba(245,158,11,0.3)]"
                                )}
                                onClick={toggleExpanded}
                              >
                                <AlertTriangle className="h-3 w-3" />
                                {reassignmentReason === 'bus_full_only_option' ? "Critical Limit" : "Over Capacity"}
                                <ChevronDown className={cn("h-3 w-3 ml-1 transition-transform duration-300", isExpanded && "rotate-180")} />
                              </Badge>
                            )}
                          </div>
                          <div className="flex md:hidden flex-col gap-2.5 mt-4">
                            {/* Row 1: Amount - Squared Badge */}
                            {item.formData?.paymentInfo?.amountPaid && (
                              <div className="w-full bg-slate-100 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 rounded-none py-2 px-3 flex justify-center items-center shadow-sm">
                                <span className="text-[13px] font-mono font-bold text-slate-800 dark:text-zinc-200 tracking-wide uppercase">
                                  PAYMENT AMOUNT : ₹{Number(item.formData.paymentInfo.amountPaid).toLocaleString('en-IN')}
                                </span>
                              </div>
                            )}

                            {/* Row 2: Bus & Shift - Rounded Badges */}
                            <div className="grid grid-cols-2 gap-2">
                              <Badge variant="outline" className="justify-center h-9 text-[11px] border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-zinc-800/50 text-slate-700 dark:text-zinc-200 rounded-full font-medium">
                                <BusIcon className="h-3.5 w-3.5 mr-1.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                <span className="truncate">{item.formData?.busAssigned || getBusDisplayFromRoute(item.formData?.routeId)}</span>
                              </Badge>
                              <Badge variant="outline" className="justify-center h-9 text-[11px] border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-zinc-800/50 text-slate-700 dark:text-zinc-200 rounded-full font-medium capitalize">
                                <Clock className="h-3.5 w-3.5 mr-1.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                {item.formData?.shift || 'Morning'}
                              </Badge>
                            </div>

                            {/* Row 3: Duration & Payment Mode - Mode Highlighted */}
                            <div className="grid grid-cols-2 gap-2">
                              <Badge variant="outline" className="justify-center h-9 text-[11px] border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-zinc-800/50 text-slate-700 dark:text-zinc-200 rounded-full font-medium">
                                <Calendar className="h-3.5 w-3.5 mr-1.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                {item.formData?.sessionInfo?.durationYears ? `${item.formData.sessionInfo.durationYears} Year Plan` : 'N/A'}
                              </Badge>

                              <Badge variant="outline" className={cn(
                                "justify-center h-9 text-[11px] border-none font-bold rounded-full",
                                item.formData?.paymentInfo?.paymentMode === 'online'
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400 shadow-xs"
                                  : "bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400 shadow-xs"
                              )}>
                                {item.formData?.paymentInfo?.paymentMode === 'online' ? 'ONLINE' : 'MANUAL'}
                              </Badge>
                            </div>

                            {/* Mobile Capacity Warning */}
                            {needsCapacityReview && (
                              <Badge
                                variant="outline"
                                className={cn(
                                  "w-full justify-center py-2 mt-1 text-[11px] cursor-pointer select-none rounded-lg",
                                  reassignmentReason === 'bus_full_only_option'
                                    ? "bg-red-500/10 text-red-400 border-red-500/30 animate-pulse"
                                    : "bg-amber-500/10 text-amber-400 border-amber-500/30"
                                )}
                                onClick={toggleExpanded}
                              >
                                <AlertTriangle className="h-4 w-4 mr-2" />
                                {reassignmentReason === 'bus_full_only_option' ? "Critical Limit - Tap to Review" : "Over Capacity - Tap to Review"}
                              </Badge>
                            )}
                          </div>

                          {/* Capacity Warning Expansion */}
                          {needsCapacityReview && isExpanded && (
                            <div className={cn(
                              "mt-3 rounded-lg p-3 border animate-in slide-in-from-top-2 fade-in duration-200",
                              reassignmentReason === 'bus_full_only_option'
                                ? "bg-red-500/5 border-red-500/20"
                                : "bg-amber-500/5 border-amber-500/20"
                            )}>
                              <div className="flex items-start gap-2">
                                <AlertTriangle className={cn(
                                  "h-4 w-4 shrink-0 mt-0.5",
                                  reassignmentReason === 'bus_full_only_option' ? "text-red-400" : "text-amber-400"
                                )} />
                                <div className="flex-1 space-y-2">
                                  <h4 className={cn(
                                    "font-semibold text-xs",
                                    reassignmentReason === 'bus_full_only_option' ? "text-red-400" : "text-amber-400"
                                  )}>
                                    {reassignmentReason === 'bus_full_only_option'
                                      ? "Action Required: No Alternative Buses"
                                      : "Warning: Bus Overloaded"}
                                  </h4>
                                  <div className="space-y-2">
                                    <p className="text-[11px] text-zinc-400 leading-relaxed">
                                      {reassignmentReason === 'bus_full_only_option'
                                        ? `Bus ${busNumber} (${shift}) is at full capacity. This is the only bus serving the student's stop. You must reassign other students or add bus capacity before approving.`
                                        : `Bus ${busNumber} (${shift}) exceeds capacity. Alternative buses are available for this route/stop. Please check reassignment options.`}
                                    </p>
                                  <div className="flex flex-col sm:flex-row gap-2">
                                    {reassignmentReason === 'bus_full_only_option' ? (
                                      <Button
                                        size="sm"
                                        className="h-7 text-[10px] gap-1.5 bg-gradient-to-r from-purple-600 to-pink-500 text-white hover:from-purple-500 hover:to-pink-400 border-0 shadow-md shadow-purple-500/20 transition-all"
                                        onClick={() => openReassignmentForBus(item, capacityStatus)}
                                        disabled={loadingBusStudents}
                                      >
                                        {loadingBusStudents ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowRightLeft className="h-3 w-3" />}
                                        Free Capacity
                                      </Button>
                                    ) : (
                                      <>
                                        <Button
                                          size="sm"
                                          className="h-7 text-[10px] gap-1.5 bg-gradient-to-r from-indigo-600 to-blue-500 text-white hover:from-indigo-500 hover:to-blue-400 border-0 shadow-md shadow-indigo-500/20 transition-all"
                                          onClick={() => openAlternativePicker(item)}
                                        >
                                          <BusIcon className="h-3 w-3" />
                                          {stagedBuses.has(item.applicationId) ? "Change Alternative Bus" : "Select Alternative Bus"}
                                        </Button>
                                        {stagedBuses.has(item.applicationId) && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7 text-[10px] border-zinc-700 text-zinc-300 hover:bg-zinc-800"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              sessionStorage.removeItem(`staged_bus_${item.applicationId}`);
                                              setStagedBusesTrigger(prev => prev + 1);
                                              showToast('Staged bus selection cleared.', 'info');
                                            }}
                                          >
                                            Clear Staged Bus
                                          </Button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Footer: Actions - Equal Length Grid */}
                        {item.state === 'verified_upcoming' ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
                            <Button
                              variant="outline"
                              className="w-full bg-white hover:bg-gray-100 text-black border-transparent shadow-sm font-medium h-10 gap-2 hover:scale-[1.02] active:scale-[0.98] transition-all"
                              onClick={() => router.push(`/moderator/applications/${item.applicationId}`)}
                            >
                              <Eye className="h-4 w-4" />
                              View
                            </Button>
                            <Button
                              disabled
                              className="w-full h-10 gap-2 font-medium bg-amber-500/20 text-amber-300 border border-amber-500/30 cursor-not-allowed"
                              title={item.eligibleApproval ? `Activates on ${new Date(item.eligibleApproval).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : 'Awaiting new academic session'}
                            >
                              <Calendar className="h-4 w-4" />
                              Approved (Awaiting Activation)
                            </Button>
                          </div>
                        ) : item.state === 'pending_seat_allocation' ? (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3">
                            <Button
                              variant="outline"
                              className="w-full bg-white hover:bg-gray-100 text-black border-transparent shadow-sm font-medium h-10 gap-2 hover:scale-[1.02] active:scale-[0.98] transition-all"
                              onClick={() => router.push(`/moderator/applications/${item.applicationId}`)}
                            >
                              <Eye className="h-4 w-4" />
                              View
                            </Button>
                            <Button
                              className="w-full h-10 gap-2 font-medium bg-amber-600 hover:bg-amber-500 text-white shadow-lg"
                              onClick={() => handleRetryActivation(item.applicationId, item)}
                              disabled={!canApplicationApprove || approving === item.applicationId}
                              title="Re-approve application — succeeds if a seat is available"
                            >
                              {approving === item.applicationId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                              Re-Approve
                            </Button>
                            <Button
                              variant="outline"
                              className={cn(
                                "w-full h-10 gap-2 transition-all",
                                !canApplicationReject
                                  ? "border-red-500/10 text-red-500/50 bg-red-500/5 opacity-60 cursor-pointer hover:bg-red-500/5 hover:text-red-500/50"
                                  : "border-red-500/20 text-red-400 bg-red-500/5 hover:bg-red-500/10 hover:text-red-300 hover:border-red-500/30 hover:scale-[1.02] active:scale-[0.98]"
                              )}
                              onClick={() => {
                                if (!canApplicationReject) {
                                  showToast("You are not authorized to reject students.", "error");
                                  return;
                                }
                                handleRejectClick(item.applicationId);
                              }}
                              disabled={canApplicationReject && (rejecting === item.applicationId)}
                            >
                              {rejecting === item.applicationId ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
                              Reject
                            </Button>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3">
                            <Button
                              variant="outline"
                              className="w-full bg-white hover:bg-gray-100 text-black border-transparent shadow-sm font-medium h-10 gap-2 hover:scale-[1.02] active:scale-[0.98] transition-all"
                              onClick={() => router.push(`/moderator/applications/${item.applicationId}`)}
                            >
                              <Eye className="h-4 w-4" />
                              View
                            </Button>

                            <Button
                              className={cn(
                                "w-full h-10 gap-2 font-medium transition-all",
                                !canApplicationApprove
                                  ? "bg-emerald-600/30 text-white/50 opacity-60 cursor-pointer border border-emerald-500/10 hover:bg-emerald-600/30"
                                  : (needsCapacityReview && !stagedBuses.has(item.applicationId))
                                    ? "bg-emerald-600/50 text-white/50 cursor-not-allowed shadow-lg shadow-emerald-900/20"
                                    : "bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-900/20 hover:shadow-emerald-900/40 hover:scale-[1.02] active:scale-[0.98]"
                              )}
                              onClick={() => {
                                if (!canApplicationApprove) {
                                  showToast("You are not authorized to approve students.", "error");
                                  return;
                                }
                                const staged = stagedBuses.get(item.applicationId);
                                handleApprove(item.applicationId, staged?.busId);
                              }}
                              disabled={canApplicationApprove && ((needsCapacityReview && !stagedBuses.has(item.applicationId)) || approving === item.applicationId)}
                            >
                              {approving === item.applicationId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                              {isUpcoming ? "Verify" : "Approve"}
                            </Button>

                            <Button
                              variant="outline"
                              className={cn(
                                "w-full h-10 gap-2 transition-all",
                                !canApplicationReject
                                  ? "border-red-500/10 text-red-500/50 bg-red-500/5 opacity-60 cursor-pointer hover:bg-red-500/5 hover:text-red-500/50"
                                  : "border-red-500/20 text-red-400 bg-red-500/5 hover:bg-red-500/10 hover:text-red-300 hover:border-red-500/30 hover:scale-[1.02] active:scale-[0.98]"
                              )}
                              onClick={() => {
                                if (!canApplicationReject) {
                                  showToast("You are not authorized to reject students.", "error");
                                  return;
                                }
                                handleRejectClick(item.applicationId);
                              }}
                              disabled={canApplicationReject && (rejecting === item.applicationId)}
                            >
                              {rejecting === item.applicationId ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
                              Reject
                            </Button>
                          </div>
                        )}

                      </div>
                    </CardContent>
                  );
                })() : (
                  <CardContent className="p-5">
                    <div className="flex flex-col gap-2">
                      {/* Profile & Status */}
                      <div className="flex justify-between items-start">
                        <div className="flex items-start gap-4">
                          <Avatar className="h-12 w-12 ring-2 ring-slate-200 dark:ring-white/5 bg-slate-100 dark:bg-zinc-900 shadow-md dark:shadow-xl">
                            <AvatarFallback className="bg-indigo-100 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 font-bold">
                              {item.studentName?.substring(0, 2).toUpperCase() || 'RN'}
                            </AvatarFallback>
                          </Avatar>
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 mb-2">
                              <h3 className="font-bold text-base text-slate-900 dark:text-white leading-none">{item.studentName || 'Renewal Student'}</h3>
                              <Badge className="text-[10px] bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-500/20 font-semibold rounded uppercase px-2 py-0.5">
                                Renewal
                              </Badge>
                            </div>
                            <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-3 mt-1">
                              <span className="flex items-center gap-1.5 bg-slate-100 dark:bg-zinc-900/50 px-2.5 py-0.5 rounded border border-slate-200 dark:border-white/5 font-mono text-[11px] md:text-xs text-slate-700 dark:text-zinc-300 w-fit">
                                <User className="h-3 w-3 text-slate-500 dark:text-zinc-500 shrink-0" />
                                {item.enrollmentId}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-2">
                          <Badge variant="outline" className={cn(
                            "gap-1.5 text-[10px] px-2.5 py-1 h-fit font-medium tracking-wide shadow-sm",
                            item.paymentMode === 'online' ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20" : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20"
                          )}>
                            <div className={cn("w-1.5 h-1.5 rounded-full", item.paymentMode === 'online' ? "bg-emerald-500 dark:bg-emerald-400" : "bg-amber-500 dark:bg-amber-400")} />
                            {item.paymentMode === 'online' ? 'ONLINE' : 'MANUAL'}
                          </Badge>
                          {item.amountPaid && (
                            <span className="text-xs font-mono font-bold text-slate-700 dark:text-zinc-500 bg-slate-100 dark:bg-zinc-900/80 px-2 py-1 rounded border border-slate-200 dark:border-white/5">
                              ₹{Number(item.amountPaid).toLocaleString('en-IN')}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Bus & Route info */}
                      <div className="flex flex-wrap items-center gap-2 mt-3 mb-4">
                        <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300">
                          <BusIcon className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                          <span className="font-medium text-slate-900 dark:text-white/90">{item.busNumber || item.busId || 'Bus'}</span>
                        </Badge>
                        <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300 capitalize">
                          <Clock className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                          {item.shift || 'Flexible'}
                        </Badge>
                        {item.durationYears && (
                          <Badge variant="outline" className="gap-1.5 text-[10px] py-1 px-2.5 bg-slate-100 dark:bg-zinc-800/40 border-slate-200 dark:border-white/5 text-slate-700 dark:text-zinc-300">
                            <Calendar className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                            {item.durationYears} Year Plan
                          </Badge>
                        )}
                      </div>

                      {/* Actions */}
                      <div className="flex justify-end gap-3 pt-3 border-t border-slate-200/80 dark:border-white/[0.05]">
                        <Button
                          variant="outline"
                          onClick={() => {
                            setSelectedApplication(item.id);
                            setRejectionReason("");
                            setShowRejectDialog(true);
                          }}
                          disabled={rejecting === item.id || approving === item.id}
                          className="border-red-500/20 text-red-400 bg-red-500/5 hover:bg-red-500/10 hover:text-red-300 hover:border-red-500/30 text-[11px] font-bold uppercase tracking-wider h-9 px-4 transition-all"
                        >
                          Reject
                        </Button>
                        <Button
                          onClick={() => handleApproveRenewal(item.id)}
                          disabled={rejecting === item.id || approving === item.id}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold uppercase tracking-wider h-9 px-4 transition-all shadow-md shadow-emerald-950/20"
                        >
                          {approving === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Approve'}
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* Rejection Dialog */}
      <Dialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
        <DialogContent className="sm:max-w-[425px] bg-white dark:bg-[#12131A] text-slate-900 dark:text-white border-slate-200 dark:border-white/10">
          <DialogHeader>
            <DialogTitle>Reject Application</DialogTitle>
            <DialogDescription className="text-slate-500 dark:text-zinc-400">
              Please provide a reason for rejecting this student application.
              The student will be notified via email.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="reason" className="text-slate-700 dark:text-zinc-300">Rejection Reason</Label>
              <Textarea
                id="reason"
                className="bg-slate-50 dark:bg-zinc-900/50 border-slate-200 dark:border-white/10 focus:border-red-500/50 min-h-[100px] text-slate-900 dark:text-zinc-200 resize-none"
                placeholder="e.g., Incorrect profile photo, Payment proof unclear, Invalid enrollment ID..."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRejectDialog(false)} className="border-slate-300 dark:border-white/10 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/5 dark:hover:text-white">
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmReject}
              disabled={!rejectionReason.trim() || rejecting !== null}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {rejecting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Confirm Rejection
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Capacity Full / Unable to Re-Approve Reddish Confirmation Pop-up Card */}
      <Dialog open={!!reassignModalTarget} onOpenChange={(open) => !open && setReassignModalTarget(null)}>
        <DialogContent className="max-w-xl w-full bg-white dark:bg-[#180e11] border border-rose-200 dark:border-rose-500/40 text-slate-900 dark:text-white p-0 rounded-2xl overflow-hidden shadow-2xl">
          {/* Header Banner */}
          <div className="p-6 sm:p-7 bg-rose-50 dark:bg-gradient-to-b dark:from-rose-950/60 dark:to-red-950/20 border-b border-rose-200 dark:border-white/10">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl flex items-center justify-center bg-rose-600 text-white shrink-0 shadow-lg">
                <AlertTriangle className="h-6 w-6 text-white" />
              </div>
              <div>
                <div className="inline-flex items-center px-3 py-0.5 rounded-full text-xs font-medium border bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-500/40 mb-1.5">
                  Capacity Full • Seat Unavailable
                </div>
                <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                  No Seats Available for Re-Approval
                </h1>
              </div>
            </div>
          </div>

          {/* Body Content */}
          <div className="p-6 sm:p-7 space-y-5">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 space-y-2">
              <h2 className="text-sm font-semibold text-slate-800 dark:text-zinc-200">
                Application for <strong className="text-slate-900 dark:text-white font-bold">{reassignModalTarget?.studentName}</strong>
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300 leading-relaxed">
                No seats are currently available on <strong className="text-rose-700 dark:text-rose-300">{reassignModalTarget?.busName}</strong> for the <strong className="text-slate-900 dark:text-zinc-100">{reassignModalTarget?.shift}</strong> shift, and no alternative buses serving this stop have free capacity.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 space-y-2">
              <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 text-xs font-semibold uppercase tracking-wider">
                <ArrowRightLeft className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                How to Make a Seat Available
              </div>
              <p className="text-xs text-slate-700 dark:text-zinc-300 leading-relaxed">
                To free up a seat for <strong className="text-slate-900 dark:text-white">{reassignModalTarget?.studentName}</strong>, navigate to <strong className="text-rose-700 dark:text-rose-300">Student Reassignment</strong> and transfer an existing active student on <strong className="text-rose-700 dark:text-rose-300">{reassignModalTarget?.busName}</strong> to another bus or route.
              </p>
            </div>

            {/* Footer Buttons */}
            <div className="flex flex-row justify-between items-center gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                className="w-1/2 bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/5 dark:hover:bg-white/10 dark:text-zinc-300 dark:hover:text-white border-slate-200 dark:border-white/10 h-11 font-medium rounded-xl transition-all"
                onClick={() => setReassignModalTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-1/2 bg-rose-600 hover:bg-rose-700 text-white border-rose-600 dark:bg-white/5 dark:hover:bg-white/10 dark:text-white dark:border-white/10 h-11 font-medium rounded-xl transition-all"
                onClick={() => {
                  setReassignModalTarget(null);
                  router.push('/moderator/smart-allocation');
                }}
              >
                Reassign Student
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Case 1 — Free Capacity: reuse the existing ReassignmentPanel, pre-targeted
          at the overloaded bus (its active students are the move candidates). */}
      {reassignmentTarget && (
        <ReassignmentPanel
          selectedStudents={reassignmentTarget.busStudents}
          allBuses={(buses as any[]).map((b: any) => {
            const matchedRoute = routes.find((r: any) => r.routeId === b.routeId || r.id === b.routeId);
            const rawStops: any[] = matchedRoute?.stops || b.route?.stops || b.stops || [];
            return {
              id: b.id || b.busId || '',
              busNumber: b.busNumber || b.id || '',
              routeId: b.routeId,
              routeName: b.routeName || matchedRoute?.routeName || b.route?.routeName || '',
              currentMembers: b.currentMembers || 0,
              capacity: b.capacity || b.totalCapacity || 55,
              shift: b.shift || 'both',
              stops: rawStops.map((s: any) => ({
                id: s.id || s.stop_name || s.name || '',
                name: s.name || s.stop_name || s.id || '',
                sequence: s.sequence ?? 0,
              })),
              load: b.load || { morningCount: 0, eveningCount: 0 },
              route: matchedRoute || b.route || null,
            };
          })}
          currentBus={reassignmentTarget.busData}
          onClose={() => setReassignmentTarget(null)}
          onSuccess={() => { void handleReassignmentResolved(); }}
        />
      )}

      {/* Case 2 — Select Alternative Bus: lightweight picker (no reassignment),
          same visual language as ReassignmentPanel. */}
      {alternativePickerTarget && (
        <AlternativeBusPicker
          applicantName={alternativePickerTarget.item.formData?.fullName || 'Applicant'}
          applicantStopName={alternativePickerTarget.item.formData?.stop_name || alternativePickerTarget.item.formData?.stop_name || ''}
          applicantShift={alternativePickerTarget.item.formData?.shift || 'Morning'}
          currentBus={alternativePickerTarget.currentBus}
          alternatives={alternativePickerTarget.alternatives}
          onSelect={handleAlternativeSelected}
          onClose={() => setAlternativePickerTarget(null)}
        />
      )}
    </div>
  );
}
