"use client";

import { Button } from '@/components/ui/button';
import { AlertTriangle,RefreshCw } from 'lucide-react';
import { Component,ErrorInfo,ReactNode } from 'react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('❌ Error caught by boundary:', error);
    console.error('Error info:', errorInfo);
    
    this.setState({
      error,
      errorInfo
    });

    // Log to error tracking service here (e.g., Sentry)
  }

  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null
    });
    
    // Reload the page
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      // Custom fallback UI
      if (this.props.fallback) {
        return this.props.fallback;
      }

      // Default error UI - fully responsive with dark mode support
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090a0f] p-4">
          <div className="max-w-md w-full bg-white dark:bg-[#12131a] rounded-2xl shadow-xl border border-gray-200 dark:border-white/10 p-6 sm:p-8">
            <div className="flex items-center justify-center w-14 h-14 sm:w-16 sm:h-16 bg-red-100 dark:bg-red-500/15 rounded-full mx-auto mb-4">
              <AlertTriangle className="h-7 w-7 sm:h-8 sm:w-8 text-red-600 dark:text-red-400" />
            </div>
            
            <h2 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white text-center mb-2">
              Oops! Something went wrong
            </h2>
            
            <p className="text-sm text-gray-600 dark:text-gray-400 text-center mb-6 leading-relaxed">
              The application encountered an unexpected issue. Your data and account status are safe.
            </p>

            {process.env.NODE_ENV === 'development' && this.state.error && (
              <div className="mb-4 p-3 bg-gray-50 dark:bg-black/50 border border-gray-200 dark:border-white/10 rounded-xl overflow-auto max-h-40">
                <p className="text-xs font-mono text-red-600 dark:text-red-400">
                  {this.state.error.toString()}
                </p>
              </div>
            )}

            <Button
              onClick={this.handleReset}
              className="w-full h-11 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-md transition-colors"
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Reload Application
            </Button>

            <p className="text-[11px] text-gray-500 dark:text-gray-400 text-center mt-4">
              If this persists, please contact transport administration
            </p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
