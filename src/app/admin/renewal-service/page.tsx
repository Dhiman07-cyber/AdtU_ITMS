"use client";

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card,CardContent,CardDescription,CardHeader,CardTitle } from '@/components/ui/card';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs,TabsContent,TabsList,TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/auth-context';
import { useModeratorPermissions } from '@/hooks/useModeratorPermissions';
import { safeImageSrc } from '@/lib/security/url-sanitizer';
import {
	AlertTriangle,
	AlertCircle,
	ArrowUpRight,
	BarChart3,
	Calendar,
	CheckCircle,
	Clock,
	Copy,
	CreditCard,
	Download,
	Eye,
	FileText,
	Filter,
	History,
	IndianRupee,
	Loader2,
	Receipt,
	RefreshCw,
	TrendingUp,
	User,
	Wallet,
	XCircle,
	Search
} from 'lucide-react';
import { useLocalAndServerSearch } from '@/hooks/useLocalAndServerSearch';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from '@/components/ui/select';
import { Area,AreaChart,CartesianGrid,ResponsiveContainer,Tooltip,XAxis,YAxis } from 'recharts';

import Avatar from '@/components/Avatar';
import { PaymentDetailModal } from '@/components/payment';

interface StudentData {
  fullName: string;
  email: string;
  phoneNumber: string;
  alternatePhone?: string;
  enrollmentId: string;
  faculty: string;
  course: string;
  semester: string;
  gender: string;
  busAssigned: string;
  busId?: string;
  shift: string;
  sessionStartYear: number;
  sessionEndYear: number;
  profilePhotoUrl?: string;
  status: string;
  address?: string;
  emergencyContact?: string;
}

interface RenewalRequest {
  id: string;
  studentId: string;
  studentName: string;
  enrollmentId: string;
  studentEmail?: string;
  durationYears: number;
  totalFee: number;
  transactionId?: string;
  receiptImageUrl?: string;
  paymentMode: string;
  paidAt?: string;
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string;
  createdAt: any;
  updatedAt: any;
  approvedBy?: string;
  approvedAt?: any;
  rejectedBy?: string;
  rejectedAt?: any;
  studentData?: StudentData;
}

interface Transaction {
  studentId: string;
  studentName: string;
  studentUid?: string;
  student_uid?: string;
  amount: number;
  paymentMethod: 'online' | 'offline' | 'manual';
  paymentId: string;
  timestamp: string;
  durationYears: number;
  validUntil: string;
  approvedBy?: string;
  status?: 'Completed' | 'Pending' | 'Rejected' | 'Duplicate_Pending_Refund' | 'Captured_Pending_Review' | 'Refunded' | 'Refund_Denied' | 'completed' | 'pending' | 'failed' | 'duplicate_pending_refund' | 'captured_pending_review' | 'refunded' | 'refund_denied';
}

interface EnrichedTransaction extends Transaction {
  profilePhotoUrl: string;
  userId?: string; // Firestore document ID
}

const RENEWAL_CACHE_TTL_MS = 3 * 60 * 1000;
const renewalPageCache: {
  dashboardStats: any | null;
  dashboardAt: number;
  renewalRequests: RenewalRequest[] | null;
  approvalAt: number;
  history: Map<string, { transactions: any[]; enriched: EnrichedTransaction[]; totalPages: number; at: number }>;
  studentUidByEnrollment: Map<string, string>;
} = {
  dashboardStats: null,
  dashboardAt: 0,
  renewalRequests: null,
  approvalAt: 0,
  history: new Map(),
  studentUidByEnrollment: new Map(),
};



export default function AdminRenewalServicePage() {
  const { currentUser, userData, loading } = useAuth();
  const { canApproveOfflinePayment, canRejectOfflinePayment } = useModeratorPermissions();
  const router = useRouter();
  const isAdmin = userData?.role === 'admin';

  const [activeTab, setActiveTab] = useState('approval');
  
  // Set default tab based on role
  useEffect(() => {
    if (userData?.role === 'admin') {
      setActiveTab('dashboard');
    } else {
      setActiveTab('approval');
    }
  }, [userData?.role]);

  const [renewalRequests, setRenewalRequests] = useState<RenewalRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<RenewalRequest | null>(null);
  const [showViewDialog, setShowViewDialog] = useState(false);
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [processing, setProcessing] = useState(false);

  // Local-First + Server Fallback search for pending renewals (Fix 134)
  const [renewalSearchQuery, setRenewalSearchQuery] = useState('');
  const {
    items: searchedRenewalRequests,
    isSearching: isRenewalSearching,
    isServerFallback: isRenewalServerFallback,
  } = useLocalAndServerSearch<RenewalRequest>({
    items: renewalRequests,
    searchTerm: renewalSearchQuery,
    localMatcher: (req, q) => {
      const query = q.toLowerCase();
      const name = (req.studentName || '').toLowerCase();
      const en = (req.enrollmentId || '').toLowerCase();
      const bus = (req.studentData?.busAssigned || '').toLowerCase();
      const email = (req.studentEmail || req.studentData?.email || '').toLowerCase();
      return name.includes(query) || en.includes(query) || bus.includes(query) || email.includes(query);
    },
    apiEndpoint: '/api/applications/all',
    responseExtractor: (data) => {
      const apps = data.applications || [];
      return apps
        .filter((row: any) => {
          const state = row.state || '';
          const type = row.applicationType || row.application_type || '';
          return (state === 'submitted' || state === 'awaiting_verification' || state === 'pending') &&
                 (type === 'renewal' || type === 'renewal_after_soft_block');
        })
        .map((row: any) => ({
          id: row.applicationId || row.application_id || row.id,
          studentId: row.applicantUid || row.applicant_uid || row.studentId,
          enrollmentId: row.formData?.enrollmentId || row.form_data?.enrollmentId || '',
          studentName: row.formData?.studentName || row.form_data?.studentName || row.applicantEmail || '',
          totalFee: row.formData?.totalFee || row.form_data?.totalFee || 0,
          durationYears: row.formData?.durationYears || row.form_data?.durationYears || 0,
          paymentMode: row.formData?.paymentMode || row.form_data?.paymentMode || 'online',
          paymentId: row.formData?.paymentId || row.form_data?.paymentId || row.paymentId || '',
          receiptImageUrl: row.formData?.receiptImageUrl || row.form_data?.receiptImageUrl || '',
          studentEmail: row.formData?.studentEmail || row.form_data?.studentEmail || row.applicantEmail || '',
          studentPhone: row.formData?.studentPhone || row.form_data?.studentPhone || '',
          paidAt: row.formData?.paidAt || row.form_data?.paidAt || row.createdAt || row.created_at || '',
          status: 'pending' as const,
          createdAt: row.createdAt || row.created_at,
          updatedAt: row.updatedAt || row.updated_at,
        }));
    },
    getId: (item) => item.id,
  });

  // Transaction history states
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [enrichedTransactions, setEnrichedTransactions] = useState<EnrichedTransaction[]>([]);
  const [loadingTransactions, setLoadingTransactions] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [filterYear, setFilterYear] = useState('default');
  const [filterStudentId, setFilterStudentId] = useState('');
  const [filterPaymentMethod, setFilterPaymentMethod] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [buses, setBuses] = useState<any[]>([]);

  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(null);
  const [showPaymentDetailModal, setShowPaymentDetailModal] = useState(false);
  const [searchTrigger, setSearchTrigger] = useState(0);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);

  // Export states
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [exportSession, setExportSession] = useState('');
  const [exporting, setExporting] = useState(false);

  const exportSessionOptions = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth() + 1; // 1-12
    const currYear = currentMonth >= 7 ? now.getFullYear() : now.getFullYear() - 1;

    return [
      { value: `${currYear}-${currYear + 1}`, label: `${currYear}-${currYear + 1} (Current Session)`, start: currYear, end: currYear + 1 },
      { value: `${currYear - 1}-${currYear}`, label: `${currYear - 1}-${currYear} (Last Session)`, start: currYear - 1, end: currYear },
      { value: `${currYear - 2}-${currYear - 1}`, label: `${currYear - 2}-${currYear - 1}`, start: currYear - 2, end: currYear - 1 },
      { value: `${currYear - 3}-${currYear - 2}`, label: `${currYear - 3}-${currYear - 2}`, start: currYear - 3, end: currYear - 2 },
      { value: `${currYear - 4}-${currYear - 3}`, label: `${currYear - 4}-${currYear - 3}`, start: currYear - 4, end: currYear - 3 }
    ];
  }, []);

  useEffect(() => {
    if (exportSessionOptions.length > 0 && !exportSession) {
      setExportSession(exportSessionOptions[0].value);
    }
  }, [exportSessionOptions, exportSession]);

  const handleExportPayments = async () => {
    if (!currentUser || !exportSession) return;

    setExporting(true);
    const loadingToastId = toast.loading('Fetching payment data for export...');

    try {
      const selectedOption = exportSessionOptions.find(opt => opt.value === exportSession);
      if (!selectedOption) {
        toast.dismiss(loadingToastId);
        toast.error('Invalid session selected');
        setExporting(false);
        return;
      }

      const token = await currentUser.getIdToken();
      const response = await fetch(
        `/api/payment/export?startYear=${selectedOption.start}&endYear=${selectedOption.end}`,
        {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        }
      );

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Failed to fetch export data');
      }

      const result = await response.json();
      const payments = result.payments || [];

      if (payments.length === 0) {
        toast.dismiss(loadingToastId);
        toast.error(`No payments found for session ${exportSession}`);
        setExporting(false);
        return;
      }

      // Business-friendly header names
      const headers = [
        'Sl No',
        'Payment ID',
        'Student Name',
        'Student / Enrollment ID',
        'Amount (INR)',
        'Transaction Date',
        'Payment Method',
        'Payment Status',
        'Academic Session',
        'Valid Until',
        'Offline Reference ID',
        'Razorpay Payment ID',
        'Razorpay Order ID',
        'Approved By (Name)',
        'Approved By (Role)',
        'Approved By (Employee ID)',
        'Approved At'
      ];

      const dataRows = payments.map((p: any, index: number) => {
        const formatDateStr = (dateStr: string) => {
          if (!dateStr) return 'N/A';
          const d = new Date(dateStr);
          if (isNaN(d.getTime())) return 'N/A';
          return d.toLocaleString('en-IN', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          });
        };

        return [
          (index + 1).toString(),
          p.paymentId || 'N/A',
          p.studentName || 'N/A',
          p.studentId || 'N/A',
          p.amount ? `₹${p.amount}` : 'N/A',
          formatDateStr(p.transactionDate),
          p.method || 'N/A',
          p.status || 'N/A',
          p.session || 'N/A',
          formatDateStr(p.validUntil),
          p.offlineTransactionId || 'N/A',
          p.razorpayPaymentId || 'N/A',
          p.razorpayOrderId || 'N/A',
          p.approvedByName || 'N/A',
          p.approvedByRole || 'N/A',
          p.approvedByEmpId || 'N/A',
          formatDateStr(p.approvedAt)
        ];
      });

      const exportData = [headers, ...dataRows];

      const { exportToExcel } = await import('@/lib/export-helpers');
      await exportToExcel(exportData, `ADTU_Payments_Report_${exportSession}_${new Date().toISOString().split('T')[0]}`, 'Payments');

      toast.dismiss(loadingToastId);
      toast.success(`Payments exported successfully for session ${exportSession}!`);
      setShowExportDialog(false);
    } catch (error: any) {
      console.error('Error exporting payments:', error);
      toast.dismiss(loadingToastId);
      toast.error(error.message || 'Failed to export payments');
    } finally {
      setExporting(false);
    }
  };

  // Payment Dashboard states (admin-only)
  const [dashboardStats, setDashboardStats] = useState<{
    totalRevenue: number;
    completedCount: number;
    pendingCount: number;
    duplicateRefundCount?: number;
    monthlyData: { name: string; amount: number }[];
  } | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  // Handler for clicking on manual payment badge
  const handleManualPaymentClick = (paymentId: string) => {
    setSelectedPaymentId(paymentId);
    setShowPaymentDetailModal(true);
  };

  // Cache flags to prevent re-fetching / showing loading spinner when switching tabs
  const loadedTabsRef = useRef<{
    dashboard: boolean;
    approval: boolean;
    historyKey: string;
    refreshVersion: number;
  }>({
    dashboard: false,
    approval: false,
    historyKey: '',
    refreshVersion: 0,
  });

  // Fetch dashboard analytics (admin-only)
  useEffect(() => {
    const fetchDashboardStats = async () => {
      if (!currentUser || !isAdmin || activeTab !== 'dashboard') return;
      if (loadedTabsRef.current.dashboard && loadedTabsRef.current.refreshVersion === searchTrigger) return;
      if (
        renewalPageCache.dashboardStats &&
        Date.now() - renewalPageCache.dashboardAt < RENEWAL_CACHE_TTL_MS
      ) {
        setDashboardStats(renewalPageCache.dashboardStats);
        loadedTabsRef.current.dashboard = true;
        loadedTabsRef.current.refreshVersion = searchTrigger;
        return;
      }
      setLoadingDashboard(true);
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch('/api/admin/analytics/payments', {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (response.ok) {
          const data = await response.json();
          setDashboardStats(data.stats);
          renewalPageCache.dashboardStats = data.stats;
          renewalPageCache.dashboardAt = Date.now();
          loadedTabsRef.current.dashboard = true;
          loadedTabsRef.current.refreshVersion = searchTrigger;
        }
      } catch (error) {
        console.error('Error fetching dashboard stats:', error);
      } finally {
        setLoadingDashboard(false);
      }
    };
    fetchDashboardStats();
  }, [currentUser, isAdmin, activeTab, searchTrigger]);

  // Manual refresh handler
  const handleManualRefresh = () => {
    loadedTabsRef.current.dashboard = false;
    loadedTabsRef.current.approval = false;
    loadedTabsRef.current.historyKey = '';
    renewalPageCache.dashboardAt = 0;
    renewalPageCache.approvalAt = 0;
    renewalPageCache.history.clear();
    setIsManualRefreshing(true);
    setSearchTrigger(prev => prev + 1);
    // Reset the flag after a short delay for visual feedback
    setTimeout(() => setIsManualRefreshing(false), 1500);
  };

  // Check admin access - REMOVED: Handled by AdminLayout/ModeratorLayout

  // Fetch renewal requests with student data
  useEffect(() => {
    const fetchRenewalRequests = async () => {
      if (!currentUser || activeTab !== 'approval') return;
      if (loadedTabsRef.current.approval && loadedTabsRef.current.refreshVersion === searchTrigger) return;
      if (
        renewalPageCache.renewalRequests &&
        Date.now() - renewalPageCache.approvalAt < RENEWAL_CACHE_TTL_MS
      ) {
        setRenewalRequests(renewalPageCache.renewalRequests);
        loadedTabsRef.current.approval = true;
        loadedTabsRef.current.refreshVersion = searchTrigger;
        return;
      }

      try {
        setLoadingRequests(true);
        const token = await currentUser.getIdToken();
        const res = await fetch('/api/applications/all?limit=200', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) throw new Error(`API error: ${res.status}`);
        const responseData = await res.json();
        const apps = responseData.applications || [];

        const requests: RenewalRequest[] = apps
          .filter((row: any) => {
            const state = row.state || '';
            const type = row.applicationType || row.application_type || '';
            return (state === 'submitted' || state === 'awaiting_verification' || state === 'pending') &&
                   (type === 'renewal' || type === 'renewal_after_soft_block');
          })
          .map((row: any) => ({
            id: row.applicationId || row.application_id || row.id,
            studentId: row.applicantUid || row.applicant_uid || row.studentId,
            enrollmentId: row.formData?.enrollmentId || row.form_data?.enrollmentId || '',
            studentName: row.formData?.studentName || row.form_data?.studentName || row.applicantEmail || '',
            totalFee: row.formData?.totalFee || row.form_data?.totalFee || 0,
            durationYears: row.formData?.durationYears || row.form_data?.durationYears || 0,
            paymentMode: row.formData?.paymentMode || row.form_data?.paymentMode || 'online',
            paymentId: row.formData?.paymentId || row.form_data?.paymentId || row.paymentId || '',
            receiptImageUrl: row.formData?.receiptImageUrl || row.form_data?.receiptImageUrl || '',
            studentEmail: row.formData?.studentEmail || row.form_data?.studentEmail || row.applicantEmail || '',
            studentPhone: row.formData?.studentPhone || row.form_data?.studentPhone || '',
            paidAt: row.formData?.paidAt || row.form_data?.paidAt || row.createdAt || row.created_at || '',
            status: 'pending',
            createdAt: row.createdAt || row.created_at,
            updatedAt: row.updatedAt || row.updated_at,
          }));

        // Single batch fetch for student data across all requests (eliminating N+1 waterfall)
        const uniqueEnrollmentIds = Array.from(
          new Set(requests.map(r => r.enrollmentId).filter(Boolean))
        );
        const studentMap = new Map<string, StudentData>();
        if (uniqueEnrollmentIds.length > 0 && currentUser) {
          try {
            const token = await currentUser.getIdToken();
            const res = await fetch(`/api/students?enrollmentIds=${encodeURIComponent(uniqueEnrollmentIds.join(','))}&limit=200`, {
              headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
              const students = await res.json();
              if (Array.isArray(students)) {
                students.forEach((s: any) => {
                  if (s.enrollmentId) studentMap.set(s.enrollmentId.toLowerCase().trim(), s as StudentData);
                });
              }
            }
          } catch (error) {
            console.error('Error batch fetching student data for renewal requests:', error);
          }
        }

        const requestsWithStudentData = requests.map(request => ({
          ...request,
          studentData: studentMap.get(request.enrollmentId.toLowerCase().trim())
        }));

        setRenewalRequests(requestsWithStudentData);
        renewalPageCache.renewalRequests = requestsWithStudentData;
        renewalPageCache.approvalAt = Date.now();
        loadedTabsRef.current.approval = true;
        loadedTabsRef.current.refreshVersion = searchTrigger;
      } catch (error) {
        console.error('Error fetching renewal requests:', error);
        toast.error('Failed to load renewal requests');
      } finally {
        setLoadingRequests(false);
      }
    };

    fetchRenewalRequests();
  }, [currentUser, activeTab, searchTrigger]);

  // Fetch transaction history
  useEffect(() => {
    const fetchTransactions = async () => {
      if (!currentUser || activeTab !== 'history') return;

      const historyKey = `${currentPage}|${filterYear}|${filterStudentId}|${filterPaymentMethod}|${filterStatus}`;
      const cachedHistory = renewalPageCache.history.get(historyKey);
      if (
        cachedHistory &&
        Date.now() - cachedHistory.at < RENEWAL_CACHE_TTL_MS
      ) {
        setTransactions(cachedHistory.transactions);
        setEnrichedTransactions(cachedHistory.enriched);
        setTotalPages(cachedHistory.totalPages);
        loadedTabsRef.current.historyKey = `${historyKey}|${searchTrigger}`;
        return;
      }
      if (loadedTabsRef.current.historyKey === `${historyKey}|${searchTrigger}`) return;

      setLoadingTransactions(true);
      try {
        const token = await currentUser.getIdToken();
        const params = new URLSearchParams({
          page: currentPage.toString(),
          limit: '20',
          year: (filterYear && filterYear !== 'default') ? filterYear : new Date().getFullYear().toString(),
          ...(filterStudentId && { studentId: filterStudentId }),
          ...(filterPaymentMethod !== 'all' && { paymentMethod: filterPaymentMethod }),
          ...(filterStatus !== 'all' && { status: filterStatus })
        });

        const response = await fetch(`/api/payment/transactions?${params}`, {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });

        if (response.ok) {
          const data = await response.json();
          const rawTransactions = data.transactions || [];
          const nextTotalPages = data.totalPages || 1;
          setTransactions(rawTransactions);
          setTotalPages(nextTotalPages);

          // Render immediately using student_uid / cached enrollment->uid map (avoid blocking on N+1 HTTP calls)
          const immediateEnriched: EnrichedTransaction[] = rawTransactions.map((t: any) => {
            const enroll = typeof t.studentId === 'string' ? t.studentId.trim() : '';
            const cachedUid = enroll ? renewalPageCache.studentUidByEnrollment.get(enroll) : undefined;
            return {
              ...t,
              userId: t.userId || t.student_uid || cachedUid,
            };
          });
          setEnrichedTransactions(immediateEnriched);
          setLoadingTransactions(false);
          loadedTabsRef.current.historyKey = `${historyKey}|${searchTrigger}`;
          renewalPageCache.history.set(historyKey, {
            transactions: rawTransactions,
            enriched: immediateEnriched,
            totalPages: nextTotalPages,
            at: Date.now(),
          });

          // Background-enrich only unique missing enrollmentIds without blocking the table
          const missingEnrollments = Array.from(
            new Set<string>(
              immediateEnriched
                .filter((t) => !t.userId && typeof t.studentId === 'string' && t.studentId.trim() && t.studentId !== 'N/A')
                .map((t) => t.studentId.trim())
            )
          );

          if (missingEnrollments.length > 0) {
            Promise.all(
              missingEnrollments.map(async (enroll) => {
                try {
                  const res = await fetch(`/api/students?enrollmentId=${encodeURIComponent(enroll)}`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                  });
                  if (res.ok) {
                    const students = await res.json();
                    if (Array.isArray(students) && students.length > 0) {
                      const uid = students[0].id || students[0].uid;
                      if (uid) renewalPageCache.studentUidByEnrollment.set(enroll, uid);
                    }
                  }
                } catch {
                  // non-blocking enrichment
                }
              })
            ).then(() => {
              const updatedEnriched: EnrichedTransaction[] = rawTransactions.map((t: any) => {
                const enroll = typeof t.studentId === 'string' ? t.studentId.trim() : '';
                const cachedUid = enroll ? renewalPageCache.studentUidByEnrollment.get(enroll) : undefined;
                return {
                  ...t,
                  userId: t.userId || t.student_uid || cachedUid,
                };
              });
              setEnrichedTransactions(updatedEnriched);
              renewalPageCache.history.set(historyKey, {
                transactions: rawTransactions,
                enriched: updatedEnriched,
                totalPages: nextTotalPages,
                at: Date.now(),
              });
            });
          }
        }
      } catch (error) {
        console.error('Error fetching transactions:', error);
        toast.error('Failed to load transaction history');
      } finally {
        setLoadingTransactions(false);
      }
    };

    fetchTransactions();
  }, [currentUser, activeTab, currentPage, searchTrigger]);

  // Fetch buses data via API (PostgreSQL)
  useEffect(() => {
    const fetchBuses = async () => {
      if (!currentUser) return;

      try {
        const res = await fetch('/api/buses');
        const json = await res.json();
        const busesData = (json.buses || []).map((b: any) => ({
          id: b.busId || b.id,
          ...b
        }));
        setBuses(busesData);
      } catch (error) {
        console.error('Error fetching buses:', error);
      }
    };

    fetchBuses();
  }, [currentUser]);

  // Fetch bus fee from settings via API




  // Helper function to format bus display with busNumber
  const getBusDisplay = (busId: string): string => {
    if (!busId || busId === 'Not Assigned') return 'Not Assigned';

    // Extract bus number from busId
    const extractNumber = (str: string): string => {
      const match = str.match(/\d+/);
      return match ? match[0] : '';
    };

    const busNum = extractNumber(busId);

    // Find the bus in the buses array
    const bus = buses.find(b =>
      b.id === busId ||
      b.busId === busId ||
      extractNumber(b.id || '') === busNum ||
      extractNumber(b.busId || '') === busNum
    );

    if (bus && bus.busNumber) {
      return `Bus-${busNum} (${bus.busNumber})`;
    }

    return `Bus-${busNum}`;
  };



  const handleApproveRequest = async () => {
    if (!selectedRequest || !currentUser) return;

    if (userData?.role === 'moderator' && !canApproveOfflinePayment) {
      toast.error('This moderator account is not allowed to approve offline payments');
      return;
    }

    setProcessing(true);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/renewal-requests/approve-v2', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          requestId: selectedRequest.id
        })
      });

      if (response.ok) {
        toast.success('Renewal request approved successfully');
        // Remove from local state immediately
        setRenewalRequests(prev => prev.filter(r => r.id !== selectedRequest.id));
        setShowViewDialog(false);
        setSelectedRequest(null);
        // Refresh the list (optional, but local update is faster)
        // setActiveTab('approval');
      } else {
        const error = await response.json();
        toast.error(error.error || 'Failed to approve renewal request');
      }
    } catch (error) {
      console.error('Error approving request:', error);
      toast.error('Failed to approve renewal request');
    } finally {
      setProcessing(false);
    }
  };

  const handleRejectRequest = async () => {
    if (!selectedRequest || !currentUser || !rejectionReason.trim()) {
      toast.error('Please provide a rejection reason');
      return;
    }

    if (userData?.role === 'moderator' && !canRejectOfflinePayment) {
      toast.error('This moderator account is not allowed to reject offline payments');
      return;
    }

    setProcessing(true);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/renewal-requests/reject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          requestId: selectedRequest.id,
          reason: rejectionReason.trim(),
          rejectorName: userData?.displayName || userData?.fullName || 'Admin',
          rejectorId: currentUser.uid
        })
      });

      if (response.ok) {
        toast.success('Renewal request rejected');
        // Remove from local state immediately
        setRenewalRequests(prev => prev.filter(r => r.id !== selectedRequest.id));
        setShowRejectDialog(false);
        setSelectedRequest(null);
        setRejectionReason('');
        // Refresh the list (optional, but local update is faster)
        // setActiveTab('approval');
      } else {
        toast.error('Failed to reject renewal request');
      }
    } catch (error) {
      console.error('Error rejecting request:', error);
      toast.error('Failed to reject renewal request');
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadReceipt = async (paymentId: string) => {
    const loadingToastId = toast.loading('Preparing receipt...');
    setDownloadingReceiptId(paymentId);
    try {
      if (!currentUser) {
        toast.dismiss(loadingToastId);
        toast.error('Authentication required');
        return;
      }

      const token = await currentUser.getIdToken();
      const response = await fetch(`/api/payment/receipt/${paymentId}`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to generate receipt');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Receipt_${paymentId}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      toast.dismiss(loadingToastId);
      toast.success('Receipt downloaded successfully');
    } catch (error) {
      console.error('Error downloading receipt:', error);
      toast.dismiss(loadingToastId);
      toast.error('Failed to download receipt');
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  if (loading && !currentUser) {
    return (
      <div className="itms-admin-container space-y-6 animate-pulse">
        <div className="h-10 w-64 bg-slate-200 dark:bg-zinc-800 rounded-md" />
        <div className="h-64 bg-slate-100 dark:bg-gray-800 rounded-xl border border-slate-200 dark:border-gray-700" />
      </div>
    );
  }

  // Dashboard computed values
  const avgPayment = useMemo(() => {
    if (!dashboardStats) return 0;
    const total = dashboardStats.completedCount + dashboardStats.pendingCount;
    return total > 0 ? Math.round(dashboardStats.totalRevenue / total) : 0;
  }, [dashboardStats]);

  const onlinePayments = useMemo(() => {
    if (!enrichedTransactions.length) return 0;
    return enrichedTransactions.filter(t => t.paymentMethod === 'online').length;
  }, [enrichedTransactions]);

  const offlinePayments = useMemo(() => {
    if (!enrichedTransactions.length) return 0;
    return enrichedTransactions.filter(t => t.paymentMethod !== 'online').length;
  }, [enrichedTransactions]);

  const CHART_COLORS = ['#8b5cf6', '#f97316'];

  return (
    <div className="itms-admin-container space-y-6">
      {/* Header */}
      <div className="itms-page-header-container mb-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-foreground leading-tight pb-1">
            Renewal Management
          </h1>
          <p className="text-muted-foreground mt-1 text-xs sm:text-sm">
            Manage student renewal requests and view payment history
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleManualRefresh}
            disabled={isManualRefreshing}
            className="group h-8 min-w-[96px] px-3.5 bg-white/80 dark:bg-zinc-800/80 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 border border-zinc-200 dark:border-zinc-700/60 shadow-xs text-xs font-semibold rounded-lg transition-all duration-200 active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 transition-transform duration-500 ${isManualRefreshing ? 'animate-spin' : 'group-hover:rotate-180'}`} />
            <span>Refresh</span>
          </Button>
          <Button
            onClick={() => setShowExportDialog(true)}
            className="group h-8 min-w-[96px] px-3.5 bg-white/80 dark:bg-zinc-800/80 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 border border-zinc-200 dark:border-zinc-700/60 shadow-xs text-xs font-semibold rounded-lg transition-all duration-200 active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors" />
            <span>Export</span>
          </Button>
        </div>
      </div>

        {/* Tabs - Custom Theme Tabs */}
        <div className="mb-4">
          <div className="flex gap-2 border-b border-slate-200 dark:border-gray-700/30 px-4">
            {/* Dashboard Tab - Admin Only */}
            {isAdmin && (
              <button
                onClick={() => setActiveTab('dashboard')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-t-lg font-semibold text-[10px] sm:text-xs transition-all border-b-2 cursor-pointer ${activeTab === 'dashboard'
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25 border-blue-500'
                  : 'bg-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 dark:text-gray-400 dark:hover:text-gray-200 border-transparent dark:hover:bg-gray-800/30'
                  }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                Dashboard
              </button>
            )}
            <button
              onClick={() => setActiveTab('approval')}
              className={`flex-1 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-t-lg font-semibold text-[10px] sm:text-xs transition-all border-b-2 cursor-pointer ${activeTab === 'approval'
                ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25 border-blue-500'
                : 'bg-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 dark:text-gray-400 dark:hover:text-gray-200 border-transparent dark:hover:bg-gray-800/30'
                }`}
            >
              <CheckCircle className="h-3.5 w-3.5" />
              Payment Approval
              {renewalRequests.length > 0 && (
                <Badge className="ml-1.5 bg-amber-500 text-white text-[10px] px-1.5 py-0">
                  {renewalRequests.length}
                </Badge>
              )}
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`flex-1 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-t-lg font-semibold text-[10px] sm:text-xs transition-all border-b-2 cursor-pointer ${activeTab === 'history'
                ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/25 border-blue-500'
                : 'bg-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 dark:text-gray-400 dark:hover:text-gray-200 border-transparent dark:hover:bg-gray-800/30'
                }`}
            >
              <History className="h-3.5 w-3.5" />
              Transaction History
            </button>
          </div>
        </div>

        <Tabs defaultValue={isAdmin ? "dashboard" : "approval"} value={activeTab} onValueChange={setActiveTab}>
          <div className="hidden">
            <TabsList>
              {isAdmin && <TabsTrigger value="dashboard">Dashboard</TabsTrigger>}
              <TabsTrigger value="approval">Approval</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
            </TabsList>
          </div>

          {/* Payment Dashboard Tab - Admin Only */}
          {isAdmin && (
            <TabsContent value="dashboard" className="mt-0 px-0 py-4">
              {loadingDashboard ? (
                <div className="flex justify-center py-16">
                  <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
                </div>
              ) : (
                <div className="space-y-4">
                  {/* KPI Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Total Revenue */}
                    <Card className="bg-gradient-to-br from-emerald-50 to-teal-50/70 dark:from-emerald-500/10 dark:to-teal-500/15 border border-emerald-200/90 dark:border-emerald-500/25 hover:shadow-lg hover:shadow-emerald-500/10 transition-all duration-300 group">
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between mb-2">
                          <div className="h-8 w-8 rounded-xl bg-emerald-100 dark:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
                            <IndianRupee className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                          </div>
                          <div className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <ArrowUpRight className="h-3 w-3" />
                            <span className="text-[10px] font-bold">Revenue</span>
                          </div>
                        </div>
                        <p className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                          ₹{(dashboardStats?.totalRevenue || 0).toLocaleString('en-IN')}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-gray-400 mt-1 uppercase tracking-wider font-semibold">Total Collection</p>
                      </CardContent>
                    </Card>

                    {/* Completed Payments */}
                    <Card className="bg-gradient-to-br from-blue-50 to-indigo-50/70 dark:from-blue-500/10 dark:to-indigo-500/15 border border-blue-200/90 dark:border-blue-500/25 hover:shadow-lg hover:shadow-blue-500/10 transition-all duration-300 group">
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between mb-2">
                          <div className="h-8 w-8 rounded-xl bg-blue-100 dark:bg-blue-500/20 border border-blue-200 dark:border-blue-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
                            <CheckCircle className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                          </div>
                          <Badge className="bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-500/20 dark:text-blue-400 dark:border-blue-500/30 text-[9px] px-1.5 py-0">Verified</Badge>
                        </div>
                        <p className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                          {dashboardStats?.completedCount || 0}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-gray-400 mt-1 uppercase tracking-wider font-semibold">Completed</p>
                      </CardContent>
                    </Card>

                    {/* Pending Payments */}
                    <Card className="bg-gradient-to-br from-amber-50 to-orange-50/70 dark:from-amber-500/10 dark:to-orange-500/15 border border-amber-200/90 dark:border-amber-500/25 hover:shadow-lg hover:shadow-amber-500/10 transition-all duration-300 group">
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between mb-2">
                          <div className="h-8 w-8 rounded-xl bg-amber-100 dark:bg-amber-500/20 border border-amber-200 dark:border-amber-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
                            <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                          </div>
                          <Badge className="bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/20 dark:text-amber-400 dark:border-amber-500/30 text-[9px] px-1.5 py-0">Pending</Badge>
                        </div>
                        <p className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                          {dashboardStats?.pendingCount || 0}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-gray-400 mt-1 uppercase tracking-wider font-semibold">Awaiting</p>
                      </CardContent>
                    </Card>

                    {/* Avg Payment */}
                    <Card className="bg-gradient-to-br from-indigo-50 to-purple-50/70 dark:from-indigo-500/10 dark:to-blue-500/15 border border-indigo-200/90 dark:border-indigo-500/25 hover:shadow-lg hover:shadow-indigo-500/10 transition-all duration-300 group">
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between mb-2">
                          <div className="h-8 w-8 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 border border-indigo-200 dark:border-indigo-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
                            <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                          </div>
                          <div className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                            <TrendingUp className="h-3 w-3" />
                            <span className="text-[10px] font-bold">Avg</span>
                          </div>
                        </div>
                        <p className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
                          ₹{avgPayment.toLocaleString('en-IN')}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-gray-400 mt-1 uppercase tracking-wider font-semibold">Per Student</p>
                      </CardContent>
                    </Card>
                  </div>

                  {/* Duplicate / Refund Queue Alert for Staff */}
                  {dashboardStats?.duplicateRefundCount && dashboardStats.duplicateRefundCount > 0 ? (
                    <Card className="bg-gradient-to-r from-amber-500/15 via-orange-500/10 to-amber-500/15 border border-amber-500/30 p-4 rounded-xl shadow-lg">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center shrink-0">
                            <AlertTriangle className="h-5 w-5 text-amber-400" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-bold text-white">Duplicate Payments — Review Required</h3>
                              <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/40 text-[10px] px-2 py-0.5">
                                {dashboardStats.duplicateRefundCount} Record{dashboardStats.duplicateRefundCount > 1 ? 's' : ''} Flagged
                              </Badge>
                            </div>
                            <p className="text-xs text-amber-200/80 mt-0.5">
                              Students initiated secondary payment captures for an already-paid session. Recorded in ledger for administrative review without issuing duplicate seats or automated refunds.
                            </p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => {
                            setActiveTab('history');
                            setFilterStatus('Duplicate_Pending_Refund');
                            setFilterPaymentMethod('all');
                            setFilterStudentId('');
                            setCurrentPage(1);
                            setSearchTrigger(prev => prev + 1);
                          }}
                          className="bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs h-8 px-4 rounded-lg shrink-0 cursor-pointer shadow-sm"
                        >
                          Review Duplicate Queue
                          <ArrowUpRight className="h-3.5 w-3.5 ml-1" />
                        </Button>
                      </div>
                    </Card>
                  ) : null}

                  {/* Charts Row */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {/* Monthly Revenue Trend */}
                    <Card className="lg:col-span-2 border border-slate-200/90 dark:border-gray-700/50 shadow-lg bg-white dark:bg-gray-800/60">
                      <CardHeader className="pb-2">
                        <div className="flex items-center justify-between">
                          <div>
                            <CardTitle className="text-sm text-slate-900 dark:text-white flex items-center gap-2">
                              <TrendingUp className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                              Monthly Revenue
                            </CardTitle>
                            <CardDescription className="text-[10px] text-slate-500 dark:text-gray-400 mt-0.5">
                              Payment collection trend for {new Date().getFullYear()}
                            </CardDescription>
                          </div>
                          <Badge className="bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/20 dark:text-purple-400 dark:border-purple-500/30 text-[9px]">
                            FY {new Date().getFullYear()}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className="pt-0">
                        {dashboardStats?.monthlyData && dashboardStats.monthlyData.some(d => d.amount > 0) ? (
                          <div className="h-[220px] w-full">
                            <ResponsiveContainer width="100%" height={220} minWidth={0} minHeight={0}>
                              <AreaChart data={dashboardStats.monthlyData}>
                                <defs>
                                  <linearGradient id="dashRevGrad" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.6} />
                                    <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                                  </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" stroke="#374151" vertical={false} opacity={0.4} />
                                <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#9ca3af' }} tickLine={false} axisLine={false} />
                                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} tickLine={false} axisLine={false} width={50} tickFormatter={(v) => `₹${v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}`} />
                                <Tooltip
                                  contentStyle={{ backgroundColor: '#1e1e2e', border: '1px solid #374151', borderRadius: '12px', fontSize: '11px', boxShadow: '0 10px 30px rgba(0,0,0,0.5)' }}
                                  labelStyle={{ color: '#9ca3af', marginBottom: '4px', fontWeight: 600 }}
                                  formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, 'Revenue']}
                                />
                                <Area
                                  type="monotone"
                                  dataKey="amount"
                                  stroke="#8b5cf6"
                                  strokeWidth={2.5}
                                  fillOpacity={1}
                                  fill="url(#dashRevGrad)"
                                  dot={{ fill: '#8b5cf6', strokeWidth: 0, r: 3 }}
                                  activeDot={{ fill: '#a78bfa', stroke: '#8b5cf6', strokeWidth: 2, r: 5 }}
                                />
                              </AreaChart>
                            </ResponsiveContainer>
                          </div>
                        ) : (
                          <div className="h-[220px] flex flex-col items-center justify-center text-gray-500">
                            <BarChart3 className="h-10 w-10 mb-3 opacity-40" />
                            <p className="text-sm font-medium">No revenue data yet</p>
                            <p className="text-[10px] text-gray-600 mt-1">Revenue chart will appear after payments are processed</p>
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    {/* Payment Method Breakdown */}
                    <Card className="border border-slate-200/90 dark:border-gray-700/50 shadow-lg bg-white dark:bg-gray-800/60">
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm text-slate-900 dark:text-white flex items-center gap-2">
                          <CreditCard className="h-4 w-4 text-pink-600 dark:text-pink-400" />
                          Payment Methods
                        </CardTitle>
                        <CardDescription className="text-[10px] text-slate-500 dark:text-gray-400">Online vs Offline breakdown</CardDescription>
                      </CardHeader>
                      <CardContent>
                        {(dashboardStats?.completedCount || 0) + (dashboardStats?.pendingCount || 0) > 0 ? (
                          <div className="space-y-4">
                            {/* Active Payment Gateway */}
                            <div className="bg-slate-50 dark:bg-gray-800/60 rounded-xl p-3 border border-slate-200/80 dark:border-gray-700">
                              <div className="flex items-center justify-between mb-1.5">
                                <span className="text-[10px] text-slate-500 dark:text-gray-400 font-semibold uppercase tracking-wider">Active Gateway</span>
                                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-500/20">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  Razorpay
                                </span>
                              </div>
                              <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                                Online checkout &amp; offline verification enabled
                              </p>
                            </div>

                            {/* Stats Breakdown */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between bg-slate-50/80 dark:bg-zinc-800/30 rounded-lg px-3 py-2 border border-slate-200/70 dark:border-zinc-700/30 hover:border-purple-400/50 dark:hover:border-purple-500/30 transition-colors">
                                <div className="flex items-center gap-2">
                                  <div className="h-2 w-2 rounded-full bg-purple-500 shadow-[0_0_8px_rgba(139,92,246,0.6)]" />
                                  <span className="text-[10px] text-slate-700 dark:text-gray-300 font-bold uppercase tracking-wider">Completed</span>
                                </div>
                                <span className="text-sm font-black text-slate-900 dark:text-white">{dashboardStats?.completedCount || 0}</span>
                              </div>
                              <div className="flex items-center justify-between bg-slate-50/80 dark:bg-zinc-800/30 rounded-lg px-3 py-2 border border-slate-200/70 dark:border-zinc-700/30 hover:border-amber-400/50 dark:hover:border-amber-500/30 transition-colors">
                                <div className="flex items-center gap-2">
                                  <div className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.6)]" />
                                  <span className="text-[10px] text-slate-700 dark:text-gray-300 font-bold uppercase tracking-wider">Pending</span>
                                </div>
                                <span className="text-sm font-black text-slate-900 dark:text-white">{dashboardStats?.pendingCount || 0}</span>
                              </div>
                              <div className="flex items-center justify-between bg-slate-50/80 dark:bg-zinc-800/30 rounded-lg px-3 py-2 border border-slate-200/70 dark:border-zinc-700/30 hover:border-emerald-400/50 dark:hover:border-emerald-500/30 transition-colors">
                                <div className="flex items-center gap-2">
                                  <div className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]" />
                                  <span className="text-[10px] text-slate-700 dark:text-gray-300 font-bold uppercase tracking-wider">Total Revenue</span>
                                </div>
                                <span className="text-sm font-black text-emerald-600 dark:text-emerald-400">₹{(dashboardStats?.totalRevenue || 0).toLocaleString('en-IN')}</span>
                              </div>
                            </div>

                            {/* Revenue per completed */}
                            <div className="pt-2 border-t border-slate-200/80 dark:border-zinc-700/30">
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-slate-500 font-medium">Avg Revenue / Payment</span>
                                <span className="text-xs font-bold text-purple-600 dark:text-purple-400">₹{avgPayment.toLocaleString('en-IN')}</span>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="h-[200px] flex flex-col items-center justify-center text-gray-500">
                            <CreditCard className="h-10 w-10 mb-3 opacity-40" />
                            <p className="text-sm font-medium">No payments yet</p>
                            <p className="text-[10px] text-gray-600 mt-1">Method breakdown will appear after payments</p>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  </div>

                  {/* Monthly Detail Table */}
                  {dashboardStats?.monthlyData && dashboardStats.monthlyData.some(d => d.amount > 0) && (
                    <Card className="border border-slate-200/90 dark:border-gray-700/50 shadow-lg bg-white dark:bg-gray-800/60">
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm text-slate-900 dark:text-white flex items-center gap-2">
                          <Calendar className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                          Monthly Breakdown
                        </CardTitle>
                        <CardDescription className="text-[10px] text-slate-500 dark:text-gray-400">Revenue collected per month</CardDescription>
                      </CardHeader>
                      <CardContent className="pt-0">
                        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-2">
                          {dashboardStats.monthlyData.map((m, i) => (
                            <div
                              key={m.name}
                              className={`rounded-xl p-2.5 text-center border transition-all duration-200 hover:scale-105 ${m.amount > 0
                                ? 'bg-purple-50 dark:bg-gradient-to-b dark:from-purple-500/15 dark:to-purple-500/5 border-purple-200 dark:border-purple-500/30 hover:border-purple-400'
                                : 'bg-slate-50 dark:bg-zinc-800/30 border-slate-200/80 dark:border-zinc-700/30 opacity-70'
                                }`}
                            >
                              <p className="text-[9px] font-bold text-slate-500 dark:text-gray-400 uppercase tracking-wider mb-1">{m.name}</p>
                              <p className={`text-xs font-black ${m.amount > 0 ? 'text-purple-700 dark:text-purple-300' : 'text-slate-400 dark:text-gray-600'}`}>
                                {m.amount > 0 ? `₹${m.amount >= 1000 ? `${(m.amount / 1000).toFixed(1)}k` : m.amount}` : '—'}
                              </p>
                            </div>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </div>
              )}
            </TabsContent>
          )}

            {/* Payment Approval Tab */}
          <TabsContent value="approval" className="mt-0 px-0 py-2">
            <Card className="border border-[#D0D5DD] dark:border-gray-800 shadow-xl bg-white dark:bg-gray-900 overflow-hidden p-0 py-0 min-h-[calc(100dvh-210px)] flex flex-col max-w-[90vw] sm:max-w-full mx-auto">
              <CardHeader className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/40 dark:to-indigo-950/40 border-t-2 border-t-blue-500 pb-3 pt-3 m-0 rounded-t-lg">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-base text-gray-900 dark:text-gray-100">Pending Renewal Requests</CardTitle>
                    <CardDescription className="text-xs text-gray-600 dark:text-gray-400">
                      Review and approve offline payment renewal requests
                    </CardDescription>
                  </div>
                  <div className="relative w-full sm:w-72">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                    <Input
                      placeholder="Search student, enrollment, bus..."
                      value={renewalSearchQuery}
                      onChange={(e) => setRenewalSearchQuery(e.target.value)}
                      className="pl-9 pr-8 h-9 text-xs bg-[#EAECEF]/70 dark:bg-[#161b22] border-[#D0D5DD] dark:border-gray-700"
                    />
                    {isRenewalSearching && (
                      <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-zinc-400" />
                    )}
                  </div>
                </div>
                {isRenewalServerFallback && (
                  <div className="mt-2 flex items-center gap-1.5">
                    <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 dark:text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
                      Server Match
                    </span>
                    <span className="text-[10px] text-zinc-500">Matching remote database records</span>
                  </div>
                )}
              </CardHeader>
              <CardContent className="pt-4 px-4 pb-4">
                {loadingRequests ? (
                  <div className="flex flex-col items-center justify-center gap-3 text-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-indigo-500" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">Loading Renewal Requests...</p>
                      <p className="text-[10px] text-slate-500 dark:text-zinc-500">Fetching pending approvals...</p>
                    </div>
                  </div>
                ) : searchedRenewalRequests.length === 0 ? (
                  <div className="text-center py-10 bg-slate-50/80 dark:bg-gray-800/40 rounded-xl border border-dashed border-slate-200 dark:border-gray-700 text-sm text-slate-500 dark:text-gray-400">
                    {renewalSearchQuery ? 'No matching renewal requests found' : 'No pending renewal requests'}
                  </div>
                ) : (
                  <div className="overflow-x-auto pb-2 no-scrollbar">
                    <div className="min-w-[800px] lg:min-w-0 space-y-1.5">
                      {/* Header Row */}
                      <div className="grid grid-cols-[36px_1.4fr_1.5fr_1.5fr_0.8fr_0.5fr_85px_220px] gap-2 px-3 py-2 border-b border-gray-200/50 dark:border-gray-700/50 mb-1 items-center">
                        <div></div> {/* Avatar Space */}
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider pl-1 text-left">Student</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider pl-3 text-left">Enrollment</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider pl-3 text-left">Bus Assigned</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider text-left">Session</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider text-left">Shift</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider text-center">Duration</div>
                        <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider text-right pr-4">Actions</div>
                      </div>

                      {/* Data Rows */}
                      {searchedRenewalRequests.map((request, index) => (
                        <div
                          key={request.id}
                          style={{ contentVisibility: 'auto', containIntrinsicSize: '0 48px' }}
                          className="relative bg-white dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-lg p-2 hover:shadow-md hover:border-green-400 dark:hover:border-green-600 transition-all group grid grid-cols-[36px_1.4fr_1.5fr_1.5fr_0.8fr_0.5fr_85px_220px] gap-2 items-center"
                        >
                          {/* Student Number Badge */}
                          <div className="absolute -left-1.5 -top-1.5 w-5 h-5 bg-gradient-to-br from-yellow-500 to-orange-500 rounded-full flex items-center justify-center text-white font-bold text-[9px] shadow-lg border-2 border-white dark:border-gray-900 z-10">
                            {index + 1}
                          </div>

                          {/* Avatar Column */}
                          <div className="flex justify-center">
                            <Avatar
                              src={safeImageSrc(request.studentData?.profilePhotoUrl)}
                              name={request.studentName}
                              size="sm"
                              className="h-7 w-7 flex-shrink-0"
                            />
                          </div>

                          {/* Student Name & Email */}
                          <div className="pl-1 overflow-hidden">
                            <div className="max-w-[110px]">
                              <p className="font-semibold text-[11px] text-gray-900 dark:text-gray-100 truncate leading-tight" title={request.studentName}>
                                {request.studentName}
                              </p>
                            </div>
                            <div className="max-w-[110px]">
                              <p className="text-[10px] text-gray-500 dark:text-gray-400 truncate" title={request.studentData?.email}>
                                {request.studentData?.email || 'N/A'}
                              </p>
                            </div>
                          </div>

                          {/* Enrollment */}
                          <div className="overflow-hidden pl-2">
                            <p className="font-mono text-[10px] text-gray-700 dark:text-gray-300 font-medium truncate" title={request.enrollmentId}>{request.enrollmentId}</p>
                          </div>

                          {/* Bus Assigned */}
                          <div className="overflow-hidden pl-2">
                            <p className="text-[10px] text-gray-700 dark:text-gray-300 font-medium truncate" title={getBusDisplay(request.studentData?.busAssigned || request.studentData?.busId || 'N/A')}>
                              {getBusDisplay(request.studentData?.busAssigned || request.studentData?.busId || 'N/A')}
                            </p>
                          </div>

                          {/* Session */}
                          <div className="overflow-hidden">
                            <p className="text-[10px] text-gray-700 dark:text-gray-300 font-medium truncate">
                              {request.studentData?.sessionStartYear || 'N/A'}-{request.studentData?.sessionEndYear || 'N/A'}
                            </p>
                          </div>

                          {/* Shift */}
                          <div className="overflow-hidden">
                            <p className="text-[10px] text-gray-700 dark:text-gray-300 font-medium truncate">
                              {request.studentData?.shift || 'N/A'}
                            </p>
                          </div>

                          {/* Duration Badge */}
                          <div className="flex justify-center">
                            <Badge className="bg-yellow-500 hover:bg-yellow-600 text-white text-[9px] h-5 px-2 whitespace-nowrap">
                              {request.durationYears} Year(s)
                            </Badge>
                          </div>

                          {/* Action Buttons */}
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              size="sm"
                              onClick={() => {
                                setSelectedRequest(request);
                                setShowViewDialog(true);
                              }}
                              className="h-6 w-6 p-0 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </Button>

                            <Button
                              size="sm"
                              onClick={() => handleApproveRequest()}
                              className="h-6 px-2 text-[10px] bg-green-600 hover:bg-green-700 text-white border-0"
                            >
                              <CheckCircle className="h-3 w-3 mr-1" />
                              Approve
                            </Button>

                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => {
                                setSelectedRequest(request);
                                setShowRejectDialog(true);
                              }}
                              className="h-6 px-2 text-[10px] bg-red-600 hover:bg-red-700 text-white border-0"
                            >
                              <XCircle className="h-3 w-3 mr-1" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Transaction History Tab */}
          <TabsContent value="history" className="mt-0 px-0 py-2 max-w-[90vw] sm:max-w-full mx-auto">
            <Card className="border border-[#D0D5DD] dark:border-gray-800 shadow-xl bg-white dark:bg-gray-900 overflow-hidden p-0 py-0 min-h-[calc(100dvh-210px)] flex flex-col">
              <CardHeader className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/40 dark:to-indigo-950/40 border-t-2 border-t-blue-500 pb-3 pt-3 m-0 rounded-t-lg px-4">
                <CardTitle className="text-base text-gray-900 dark:text-gray-100 font-bold">Transaction History</CardTitle>
                <CardDescription className="text-xs text-gray-600 dark:text-gray-400">
                  All payment transactions across the system
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-4 pb-6 px-6">
                {/* Filters */}
                {/* Filters */}
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4 w-full">
                  <div>
                    <Label className="text-[10px] text-gray-500 dark:text-gray-400 mb-1 block">Year</Label>
                    <Select value={filterYear} onValueChange={setFilterYear}>
                      <SelectTrigger className="w-full bg-zinc-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 border-zinc-200 dark:border-gray-700 h-8 text-[10px]">
                        <SelectValue placeholder="Select a year" />
                      </SelectTrigger>
                      <SelectContent className="bg-white dark:bg-gray-800 border-zinc-200 dark:border-gray-700">
                        <SelectItem value="default" className="text-[10px]">Select a year</SelectItem>
                        {Array.from({ length: 3 }, (_, i) => new Date().getFullYear() - i).map(year => (
                          <SelectItem key={year} value={year.toString()} className="text-[10px]">
                            {year}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label className="text-[10px] text-gray-500 dark:text-gray-400 mb-1 block">Payment Method</Label>
                    <Select value={filterPaymentMethod} onValueChange={setFilterPaymentMethod}>
                      <SelectTrigger className="w-full bg-zinc-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 border-zinc-200 dark:border-gray-700 h-8 text-[10px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-white dark:bg-gray-800 border-zinc-200 dark:border-gray-700">
                        <SelectItem value="all" className="text-[10px]">All Methods</SelectItem>
                        <SelectItem value="online" className="text-[10px]">Online (Razorpay)</SelectItem>
                        <SelectItem value="offline" className="text-[10px]">Offline (Manual)</SelectItem>
                        <SelectItem value="manual" className="text-[10px]">Manual (Admin)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label className="text-[10px] text-gray-500 dark:text-gray-400 mb-1 block">Status</Label>
                    <Select value={filterStatus} onValueChange={setFilterStatus}>
                      <SelectTrigger className="w-full bg-zinc-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 border-zinc-200 dark:border-gray-700 h-8 text-[10px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-white dark:bg-gray-800 border-zinc-200 dark:border-gray-700">
                        <SelectItem value="all" className="text-[10px]">All Statuses</SelectItem>
                        <SelectItem value="Completed" className="text-[10px]">Completed</SelectItem>
                        <SelectItem value="Duplicate_Pending_Refund" className="text-[10px] text-amber-500 dark:text-amber-400 font-bold">Duplicate Payment — Review Required</SelectItem>
                        <SelectItem value="Captured_Pending_Review" className="text-[10px] text-indigo-500 dark:text-indigo-400 font-bold">Captured — Pending Review</SelectItem>
                        <SelectItem value="Refunded" className="text-[10px] text-slate-500 dark:text-slate-400 font-bold">Refunded</SelectItem>
                        <SelectItem value="Pending" className="text-[10px]">Pending</SelectItem>
                        <SelectItem value="Rejected" className="text-[10px]">Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label className="text-[10px] text-gray-500 dark:text-gray-400 mb-1 block">Student ID</Label>
                    <Input
                      placeholder="Enter enrollment ID"
                      value={filterStudentId}
                      onChange={(e) => setFilterStudentId(e.target.value)}
                      className="w-full bg-zinc-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 border-zinc-200 dark:border-gray-700 h-8 text-[10px] placeholder:text-gray-500"
                    />
                  </div>

                  <div>
                    <Label className="text-[10px] text-transparent mb-1 block select-none">Apply</Label>
                    <Button
                      onClick={() => {
                        setSearchTrigger(prev => prev + 1);
                        setCurrentPage(1);
                      }}
                      className="w-full bg-blue-600 hover:bg-blue-700 h-8 text-[10px] text-white rounded-md cursor-pointer"
                    >
                      <Filter className="mr-1.5 h-3 w-3" />
                      Apply Filters
                    </Button>
                  </div>
                </div>

                {loadingTransactions ? (
                  <div className="flex flex-col items-center justify-center gap-3 text-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin text-indigo-500" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">Loading Transactions...</p>
                      <p className="text-[10px] text-slate-500 dark:text-zinc-500">Fetching payment records...</p>
                    </div>
                  </div>
                ) : enrichedTransactions.length === 0 ? (
                  <div className="text-center py-12 bg-gray-50 dark:bg-gray-800/60 rounded-xl border border-dashed border-gray-300 dark:border-gray-700 mx-4">
                    <Receipt className="h-10 w-10 text-gray-400 mx-auto mb-2" />
                    <p className="text-gray-500 dark:text-gray-400 text-sm">No transactions found</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto pb-6 -mx-2 no-scrollbar">
                    <div className="w-full space-y-3 px-2 min-w-[800px]">
                      <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-2 items-center w-full px-4 py-3 bg-zinc-100 dark:bg-gray-800 border border-zinc-200 dark:border-gray-700 rounded-xl mb-3 pl-5 shadow-sm">
                        <div className="col-span-5">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider pl-5">Student Information</p>
                        </div>
                        <div className="col-span-2 text-center">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider mr-3">Mode</p>
                        </div>
                        <div className="col-span-3">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider ml-4">Reference ID</p>
                        </div>
                        <div className="col-span-2">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider ml-2">Date/Time</p>
                        </div>
                        <div className="col-span-2">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider ml-4">Amount</p>
                        </div>
                        <div className="col-span-3 text-center">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider">Status</p>
                        </div>
                        <div className="col-span-3 text-left pl-2">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider whitespace-nowrap ml-2">Approved By</p>
                        </div>
                        <div className="col-span-4 text-right pr-2">
                          <p className="text-[9px] font-extrabold text-gray-600 dark:text-gray-300 uppercase tracking-wider mr-14">Actions</p>
                        </div>
                      </div>

                      {enrichedTransactions.map((transaction, index) => {
                        const isDuplicate = transaction.status === 'Duplicate_Pending_Refund' || (transaction.status || '').toLowerCase() === 'duplicate_pending_refund';
                        const isUnresolvedReview = transaction.status === 'Captured_Pending_Review' || (transaction.status || '').toLowerCase() === 'captured_pending_review';
                        const isRefunded = transaction.status === 'Refunded' || (transaction.status || '').toLowerCase() === 'refunded';
                        const isRefundDenied = transaction.status === 'Refund_Denied' || (transaction.status || '').toLowerCase() === 'refund_denied';
                        const isPending = transaction.status === 'Pending' || (transaction.status || '').toLowerCase() === 'pending';

                        return (
                        <div
                          key={index}
                          style={{ contentVisibility: 'auto', containIntrinsicSize: '0 80px' }}
                          className={`relative bg-white dark:bg-gray-800/60 border ${
                            isDuplicate
                              ? 'border-amber-300 dark:border-amber-800/60 hover:border-amber-500 dark:hover:border-amber-400 bg-amber-500/[0.02]'
                              : isUnresolvedReview
                              ? 'border-indigo-300 dark:border-indigo-800/60 hover:border-indigo-500 dark:hover:border-indigo-400 bg-indigo-500/[0.02]'
                              : isRefunded
                              ? 'border-slate-300 dark:border-slate-800/60 hover:border-slate-500 dark:hover:border-slate-400 bg-slate-500/[0.02]'
                              : isRefundDenied
                              ? 'border-rose-300 dark:border-rose-800/60 hover:border-rose-500 dark:hover:border-rose-400 bg-rose-500/[0.02]'
                              : 'border-zinc-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-500'
                          } rounded-lg shadow-sm hover:shadow-lg transition-all duration-300 overflow-hidden`}
                        >
                          <div className={`absolute left-0 top-0 bottom-0 w-1 ${
                            isDuplicate
                              ? 'bg-gradient-to-b from-amber-500 via-orange-500 to-amber-600'
                              : isUnresolvedReview
                              ? 'bg-gradient-to-b from-indigo-500 via-purple-500 to-indigo-600'
                              : isRefunded
                              ? 'bg-gradient-to-b from-slate-500 via-zinc-500 to-slate-600'
                              : isRefundDenied
                              ? 'bg-gradient-to-b from-rose-500 via-red-500 to-pink-600'
                              : 'bg-gradient-to-b from-blue-500 via-indigo-500 to-blue-500'
                          }`}></div>

                          <div className={`absolute -left-4 top-1/2 -translate-y-1/2 w-10 h-10 ${
                            isDuplicate
                              ? 'bg-gradient-to-br from-amber-600 via-orange-600 to-amber-700'
                              : isUnresolvedReview
                              ? 'bg-gradient-to-br from-indigo-600 via-purple-600 to-indigo-700'
                              : isRefunded
                              ? 'bg-gradient-to-br from-slate-600 via-zinc-600 to-slate-700'
                              : isRefundDenied
                              ? 'bg-gradient-to-br from-rose-600 via-red-600 to-pink-700'
                              : 'bg-gradient-to-br from-blue-600 via-indigo-600 to-blue-600'
                          } rounded-full flex items-center justify-center text-white font-bold text-[12px] shadow-xl border-4 border-white dark:border-gray-900 z-10 scale-110`}>
                            #{index + 1}
                          </div>

                          <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-2 items-center w-full px-5 py-4 pl-8">
                            {/* Student Details */}
                            <div className="col-span-5 flex items-center gap-2">
                              <div className="relative">
                                <Avatar
                                  name={transaction.studentName}
                                  size="sm"
                                  className="ring-1 ring-blue-100 dark:ring-blue-900/50 h-8 w-8"
                                />
                                <div className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 ${isDuplicate ? 'bg-amber-500' : 'bg-green-500'} rounded-full border border-white dark:border-gray-800`}></div>
                              </div>
                              <div className="min-w-0">
                                <p className="text-[11px] font-bold text-gray-900 dark:text-gray-100 truncate">{transaction.studentName}</p>
                                <p className="text-[9px] font-mono font-medium text-blue-600 dark:text-blue-400 break-all leading-tight mt-0.5">{transaction.studentId}</p>
                              </div>
                            </div>

                            {/* Payment Method */}
                            <div className="col-span-2 text-center">
                              <Badge className={`${transaction.paymentMethod === 'online'
                                ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400 border-blue-200 dark:border-blue-800'
                                : 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-400 border-orange-200 dark:border-orange-800'
                                } text-[9px] font-black px-1.5 py-0 rounded-full capitalize mr-4`}>
                                {transaction.paymentMethod === 'online' ? 'Online' : 'Offline'}
                              </Badge>
                            </div>

                            {/* Payment ID */}
                            <div className="col-span-3">
                              <div className="group/id flex items-center gap-1.5 bg-gray-50 dark:bg-gray-800/60 rounded-lg px-2 py-0.5 border border-zinc-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-500/50 transition-colors h-7 w-fit max-w-[120px]">
                                <p className="text-[8px] font-mono text-gray-500 dark:text-gray-400 truncate flex-1">{transaction.paymentId}</p>
                                <Copy className="h-2.5 w-2.5 text-gray-400 group-hover/id:text-blue-500 cursor-pointer flex-shrink-0" onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard.writeText(transaction.paymentId);
                                  toast.success('Payment ID copied!');
                                }} />
                              </div>
                            </div>

                            {/* Date & Time */}
                            <div className="col-span-2">
                              <p className="text-[10px] font-bold text-gray-900 dark:text-gray-100">
                                {new Date(transaction.timestamp).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                              </p>
                              <p className="text-[9px] text-gray-500 dark:text-gray-400 font-medium">{new Date(transaction.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</p>
                            </div>

                            {/* Amount */}
                            <div className="col-span-2">
                              <p className="text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400 ml-2">
                                ₹{transaction.amount?.toLocaleString('en-IN') || '0'}
                              </p>
                            </div>

                            {/* Status */}
                            <div className="col-span-3 flex justify-center">
                              {isDuplicate ? (
                                <Badge className="bg-amber-500/15 text-amber-500 dark:text-amber-400 border border-amber-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                                  <span>DUPLICATE (REVIEW REQUIRED)</span>
                                </Badge>
                              ) : isUnresolvedReview ? (
                                <Badge className="bg-indigo-500/15 text-indigo-500 dark:text-indigo-400 border border-indigo-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <AlertCircle className="h-2.5 w-2.5 shrink-0" />
                                  <span>CAPTURED (REVIEW REQUIRED)</span>
                                </Badge>
                              ) : isRefunded ? (
                                <Badge className="bg-slate-500/15 text-slate-500 dark:text-slate-400 border border-slate-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <CheckCircle className="h-2.5 w-2.5 shrink-0" />
                                  <span>REFUNDED</span>
                                </Badge>
                              ) : isRefundDenied ? (
                                <Badge className="bg-rose-500/15 text-rose-500 dark:text-rose-400 border border-rose-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <XCircle className="h-2.5 w-2.5 shrink-0" />
                                  <span>REFUND DENIED</span>
                                </Badge>
                              ) : isPending ? (
                                <Badge className="bg-yellow-500/15 text-yellow-600 dark:text-yellow-400 border border-yellow-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <Clock className="h-2.5 w-2.5 shrink-0" />
                                  <span>PENDING</span>
                                </Badge>
                              ) : (
                                <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-[9px] font-black px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                                  <CheckCircle className="h-2.5 w-2.5 shrink-0" />
                                  <span>COMPLETED</span>
                                </Badge>
                              )}
                            </div>

                            {/* Approved By */}
                            <div className="col-span-3 text-left pl-2">
                              <p className="text-[10px] font-bold text-gray-700 dark:text-gray-300 truncate" title={transaction.approvedBy}>
                                {isDuplicate ? 'Duplicate Capture' : isUnresolvedReview ? 'Unresolved Capture' : isRefunded ? 'Refund Recorded' : isRefundDenied ? 'Refund Denied' : (transaction.paymentMethod === 'online' || transaction.approvedBy === 'AdtU ITMS System' || transaction.approvedBy === 'System Verified' ? 'System-Approved' : (transaction.approvedBy || 'System-Approved'))}
                              </p>
                            </div>

                            {/* Actions Buttons */}
                            <div className="col-span-4 flex flex-col items-end gap-1 pr-2">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleManualPaymentClick(transaction.paymentId)}
                                className="h-6 gap-1 text-[9px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 bg-indigo-50/50 dark:bg-indigo-900/20 border-indigo-200 dark:border-indigo-800/50 hover:bg-indigo-100 w-full shadow-xs px-2 cursor-pointer"
                              >
                                <Eye className="h-2.5 w-2.5" />
                                DETAILS
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleDownloadReceipt(transaction.paymentId)}
                                disabled={downloadingReceiptId === transaction.paymentId}
                                className="h-6 gap-1 text-[9px] font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 bg-blue-50/50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/50 hover:bg-blue-100 w-full shadow-xs px-2 cursor-pointer"
                              >
                                {downloadingReceiptId === transaction.paymentId ? (
                                  <>
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                    Processing
                                  </>
                                ) : (
                                  <>
                                    <Download className="h-2.5 w-2.5" />
                                    {isDuplicate ? 'AUDIT RECORD' : 'DOWNLOAD'}
                                  </>
                                )}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                   const tx = transaction as any;
                                   const targetUid = tx.student_uid || tx.studentUid || tx.userId || tx.student_id || tx.studentId;
                                   if (targetUid) {
                                     const baseRoute = userData?.role === 'moderator' ? '/moderator' : '/admin';
                                     router.push(`${baseRoute}/students/view/${encodeURIComponent(targetUid)}`);
                                   } else {
                                     toast.error('Student profile unavailable');
                                   }
                                }}
                                className="h-5 text-[9px] font-bold w-full text-zinc-500 dark:text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 cursor-pointer"
                              >
                                VIEW PROFILE
                              </Button>
                            </div>
                          </div>
                        </div>
                      )})}
                    </div>
                  </div>
                )}

                {/* Pagination */}
                {totalPages > 1 && (
                  <div className="flex justify-center items-center gap-2 mt-4">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="h-7 text-[10px]"
                    >
                      Previous
                    </Button>
                    <span className="text-[10px] font-medium text-gray-500">
                      Page {currentPage} of {totalPages}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                      className="h-7 text-[10px]"
                    >
                      Next
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Dialog open={showViewDialog} onOpenChange={setShowViewDialog}>
          <DialogContent className="w-[90%] sm:w-full max-w-3xl max-h-[90vh] overflow-y-auto border-slate-200 dark:border-gray-700 bg-white dark:bg-gray-900/95 p-0 top-[8%] translate-y-0 shadow-2xl rounded-2xl gap-0 z-[150] mt-2">
            <DialogTitle className="sr-only">Renewal Request Details</DialogTitle>
            <DialogDescription className="sr-only">Review details for this renewal request.</DialogDescription>

            {/* Modal Header with Gradient */}
            <div className="relative bg-gradient-to-r from-indigo-50 via-white to-purple-50 dark:from-slate-950 dark:via-indigo-950/50 dark:to-slate-950 border-b border-slate-200 dark:border-white/10 p-6">


              <div className="flex items-center gap-5">
                <div className="relative">
                  <div className="absolute -inset-1 bg-gradient-to-br from-indigo-500 to-purple-500 rounded-full opacity-40 dark:opacity-70 blur-md"></div>
                  <Avatar
                    src={safeImageSrc(selectedRequest?.studentData?.profilePhotoUrl)}
                    name={selectedRequest?.studentName || 'Student'}
                    size="xl"
                    className="relative h-16 w-16 sm:h-20 sm:w-20 ring-4 ring-white dark:ring-black/50 shadow-xl"
                  />
                  <div className="absolute -bottom-2 left-1/2 -translate-x-1/2">
                    <Badge className="bg-amber-500/90 hover:bg-amber-600 text-white border-0 shadow-lg px-2 py-0.5 text-[10px] sm:text-xs font-bold uppercase tracking-wider whitespace-nowrap">
                      Pending
                    </Badge>
                  </div>
                </div>

                <div className="space-y-1">
                  <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">{selectedRequest?.studentName}</h2>
                  <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3 text-xs sm:text-sm">
                    <span className="font-mono text-indigo-700 dark:text-indigo-300 bg-indigo-100 dark:bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-500/20">
                      {selectedRequest?.enrollmentId}
                    </span>
                    <span className="text-slate-500 dark:text-zinc-400 flex items-center gap-1 hidden sm:flex">
                      <Clock className="h-3.5 w-3.5" />
                      {selectedRequest?.createdAt?.toDate ? new Date(selectedRequest.createdAt.toDate()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Just now'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {/* Main Info Grid */}
              <div className="grid grid-cols-1 gap-4">
                {/* Personal Info */}
                <div className="space-y-4">
                  <h3 className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-zinc-500 uppercase tracking-widest pl-1">Personal Details</h3>
                  <div className="bg-slate-50 dark:bg-white/5 border border-slate-200/80 dark:border-white/5 rounded-xl p-4 space-y-3 hover:bg-slate-100/70 dark:hover:bg-white/[0.07] transition-colors">
                    <div className="grid grid-cols-[24px_1fr] gap-3 items-start">
                      <div className="w-6 h-6 rounded-md bg-white dark:bg-zinc-800 border border-slate-200 dark:border-transparent flex items-center justify-center text-slate-500 dark:text-zinc-400">
                        <User className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs text-slate-500 dark:text-zinc-500">Full Contact</p>
                        <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-zinc-200 truncate">{selectedRequest?.studentEmail || selectedRequest?.studentData?.email || 'No email'}</p>
                        <p className="text-[10px] sm:text-sm text-slate-600 dark:text-zinc-400 mt-0.5">{selectedRequest?.studentData?.phoneNumber || 'No phone'}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-[24px_1fr] gap-3 items-start">
                      <div className="w-6 h-6 rounded-md bg-white dark:bg-zinc-800 border border-slate-200 dark:border-transparent flex items-center justify-center text-slate-500 dark:text-zinc-400">
                        <FileText className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] sm:text-xs text-slate-500 dark:text-zinc-500">Academic Info</p>
                        <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-zinc-200 line-clamp-1">{selectedRequest?.studentData?.faculty || 'N/A'}</p>
                        <p className="text-[10px] sm:text-sm text-slate-600 dark:text-zinc-400 mt-0.5">Session: {selectedRequest?.studentData?.sessionStartYear}-{selectedRequest?.studentData?.sessionEndYear}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Transport Info */}
                <div className="space-y-4">
                  <h3 className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-zinc-500 uppercase tracking-widest pl-1">Transport Allocation</h3>
                  <div className="bg-slate-50 dark:bg-white/5 border border-slate-200/80 dark:border-white/5 rounded-xl p-4 space-y-3 hover:bg-slate-100/70 dark:hover:bg-white/[0.07] transition-colors h-fit">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-indigo-600 to-indigo-800 flex items-center justify-center text-white shadow-lg shadow-indigo-500/20">
                          <CreditCard className="h-5 w-5" />
                        </div>
                        <div>
                          <p className="text-[10px] sm:text-xs text-slate-500 dark:text-zinc-500">Assigned Bus</p>
                          <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">{getBusDisplay(selectedRequest?.studentData?.busAssigned || selectedRequest?.studentData?.busId || 'N/A')}</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="bg-white dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 text-[10px] sm:text-xs">
                        {selectedRequest?.studentData?.shift || 'Morning'} Shift
                      </Badge>
                    </div>
                  </div>
                </div>
              </div>

              {/* Payment Details Ticket */}
              <div className="relative overflow-hidden rounded-2xl bg-slate-50 dark:bg-gradient-to-br dark:from-zinc-900 dark:to-zinc-950 border border-slate-200 dark:border-gray-700">
                {/* Decorative Elements */}
                <div className="hidden dark:block absolute top-0 right-0 -mt-8 -mr-8 w-32 h-32 bg-emerald-500/10 rounded-full blur-3xl"></div>
                <div className="hidden dark:block absolute bottom-0 left-0 -mb-8 -ml-8 w-32 h-32 bg-indigo-500/10 rounded-full blur-3xl"></div>

                <div className="relative p-5">
                  <div className="flex items-center justify-between mb-6">
                    <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <IndianRupee className="h-4 w-4 text-emerald-600 dark:text-emerald-500" />
                      Payment Summary
                    </h3>
                    {selectedRequest?.receiptImageUrl && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => window.open(selectedRequest?.receiptImageUrl, '_blank')}
                        className="h-7 text-[10px] border-slate-300 bg-white hover:bg-slate-100 text-slate-700 dark:border-zinc-700 dark:bg-gray-800/60 dark:hover:bg-zinc-800 dark:text-zinc-300 dark:hover:text-white"
                      >
                        <Eye className="h-3 w-3 mr-1.5" />
                        View Receipt
                      </Button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-y-5 gap-x-4 border-t border-dashed border-slate-200 dark:border-gray-700 pt-5">
                    {/* Duration */}
                    <div>
                      <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Duration</p>
                      <p className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">{selectedRequest?.durationYears} Year<span className="text-slate-500 dark:text-zinc-600 text-sm font-normal">(s)</span></p>
                    </div>

                    {/* Amount */}
                    <div className="text-right">
                      <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Amount Paid</p>
                      <p className="text-lg sm:text-xl font-bold text-emerald-600 dark:text-emerald-400">₹{selectedRequest?.totalFee?.toLocaleString('en-IN')}</p>
                    </div>

                    {/* Date */}
                    <div>
                      <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Date</p>
                      <p className="text-xs sm:text-sm font-mono text-slate-700 dark:text-zinc-300">
                        {selectedRequest?.createdAt?.toDate ? new Date(selectedRequest.createdAt.toDate()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'N/A'}
                      </p>
                    </div>

                    {/* Payment Mode */}
                    <div className="text-right">
                      <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Payment Mode</p>
                      <Badge className="bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400 border-0 capitalize text-[10px] sm:text-xs">
                        {selectedRequest?.paymentMode || 'Offline'}
                      </Badge>
                    </div>

                    {/* Transaction Ref */}
                    <div className={selectedRequest?.paidAt ? "col-span-1 pt-2" : "col-span-2 pt-2"}>
                      <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Transaction Reference</p>
                      <p className="text-[10px] sm:text-sm font-mono text-slate-700 dark:text-zinc-400 break-all bg-white dark:bg-gray-800/60 p-2 rounded border border-slate-200 dark:border-gray-700/50">
                        {selectedRequest?.transactionId || 'N/A'}
                      </p>
                    </div>

                    {/* Paid At (Offline only) */}
                    {selectedRequest?.paidAt && (
                      <div className="col-span-1 pt-2 text-right">
                        <p className="text-[9px] sm:text-[10px] uppercase font-bold text-slate-500 dark:text-zinc-600 mb-1">Payment Date/Time</p>
                        <p className="text-[10px] sm:text-sm font-mono text-amber-600 dark:text-amber-400 break-all bg-white dark:bg-gray-800/60 p-2 rounded border border-slate-200 dark:border-gray-700/50">
                          {(() => {
                            try {
                              return new Date(selectedRequest.paidAt).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              });
                            } catch (e) {
                              return selectedRequest.paidAt;
                            }
                          })()}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Action Footer */}
            <div className="p-4 bg-slate-50 dark:bg-gray-900/80 border-t border-slate-200 dark:border-white/5 flex gap-3 justify-end sticky bottom-0 z-10">
              <Button
                variant="outline"
                onClick={() => {
                  setShowViewDialog(false);
                  setShowRejectDialog(true);
                }}
                className="bg-red-700 text-white hover:bg-red-800 text-xs sm:text-sm"
              >
                Reject Request
              </Button>
              <Button
                onClick={() => handleApproveRequest()}
                disabled={processing}
                className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-lg shadow-emerald-900/20 px-6 font-semibold text-xs sm:text-sm"
              >
                {processing ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <CheckCircle className="mr-2 h-4 w-4" />
                    Approve Renewal
                  </>
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
          <DialogContent className="w-[90%] sm:w-full max-w-md bg-white dark:bg-gray-900/95 border-slate-200 dark:border-gray-700 shadow-2xl p-0 gap-0 rounded-2xl overflow-hidden">
            <DialogTitle className="sr-only">Reject Renewal Request</DialogTitle>
            <DialogDescription className="sr-only">Provide a reason for rejecting this renewal request.</DialogDescription>

            <div className="bg-red-50 dark:bg-gradient-to-r dark:from-red-950/40 dark:via-red-900/20 dark:to-red-950/40 border-b border-red-200 dark:border-red-500/20 p-6">
              <div className="flex items-center gap-3 mb-1">
                <div className="h-10 w-10 rounded-full bg-red-100 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-500" />
                </div>
                <div>
                  <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">Reject Request</h3>
                  <p className="text-slate-600 dark:text-zinc-400 text-xs sm:text-sm leading-tight">
                    This action cannot be undone. Please provide a valid reason.
                  </p>
                </div>
              </div>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <Label className="text-slate-700 dark:text-zinc-300 text-xs sm:text-sm font-medium mb-2 block">Rejection Reason</Label>
                <Textarea
                  placeholder="e.g. Invalid payment receipt, Incorrect amount paid..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  className="bg-slate-50 dark:bg-gray-800/60 border-slate-200 dark:border-zinc-700 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-red-500/50 focus:ring-red-500/20 min-h-[120px] resize-none rounded-xl p-3 text-sm focus-visible:ring-1 focus-visible:ring-offset-0"
                />
              </div>
            </div>

            <div className="p-4 bg-slate-50 dark:bg-gray-800/60 border-t border-slate-200 dark:border-white/5 flex gap-3 justify-end">
              <Button
                variant="outline"
                onClick={() => {
                  setShowRejectDialog(false);
                  setRejectionReason('');
                }}
                className="bg-white dark:bg-transparent border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 text-xs sm:text-sm h-9"
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleRejectRequest}
                disabled={processing || !rejectionReason.trim()}
                className="bg-gradient-to-r from-red-600 to-red-800 hover:from-red-500 hover:to-red-700 text-white shadow-lg shadow-red-900/20 text-xs sm:text-sm h-9 border-0"
              >
                {processing ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <XCircle className="mr-2 h-4 w-4" />
                )}
                Confirm Rejection
              </Button>
            </div>
          </DialogContent>
        </Dialog >

        {/* Payment Detail Modal for Manual Payments */}
        <PaymentDetailModal
          isOpen={showPaymentDetailModal}
          onClose={() => {
            setShowPaymentDetailModal(false);
            setSelectedPaymentId(null);
          }
          }
          paymentId={selectedPaymentId}
        />

        {/* Export Payments Dialog */}
        <Dialog open={showExportDialog} onOpenChange={setShowExportDialog}>
          <DialogContent className="w-[90%] sm:w-full max-w-md bg-white dark:bg-gray-900/95 border-slate-200 dark:border-gray-700 shadow-2xl p-6 rounded-2xl overflow-hidden">
            <DialogHeader>
              <DialogTitle className="text-slate-900 dark:text-white text-lg font-bold">Export Payment Data</DialogTitle>
              <DialogDescription className="text-slate-600 dark:text-zinc-400 text-xs sm:text-sm">
                Select the academic session you want to export. The export covers payments made from July (start year) to June (end year).
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 my-4">
              <div>
                <Label className="text-slate-700 dark:text-zinc-300 text-xs sm:text-sm font-medium mb-2 block">Academic Session</Label>
                <Select value={exportSession} onValueChange={setExportSession}>
                  <SelectTrigger className="w-full bg-slate-50 dark:bg-gray-800 border-slate-200 dark:border-zinc-700 text-slate-900 dark:text-zinc-100 h-10 text-sm">
                    <SelectValue placeholder="Select a session" />
                  </SelectTrigger>
                  <SelectContent className="bg-white dark:bg-gray-900 border-slate-200 dark:border-gray-700 text-slate-900 dark:text-zinc-100">
                    {exportSessionOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-sm">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter className="flex gap-2 justify-end">
              <Button
                variant="outline"
                onClick={() => setShowExportDialog(false)}
                className="bg-white dark:bg-transparent border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 text-xs sm:text-sm h-9"
              >
                Cancel
              </Button>
              <Button
                onClick={handleExportPayments}
                disabled={exporting}
                className="bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-700 hover:to-pink-700 text-white shadow-lg text-xs sm:text-sm h-9 border-0"
              >
                {exporting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Exporting...
                  </>
                ) : (
                  <>
                    <Download className="mr-2 h-4 w-4" />
                    Export to Excel
                  </>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
  );
}


