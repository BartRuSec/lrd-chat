import React, { Component, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          backgroundColor: '#121212',
          color: '#fff',
          fontFamily: 'sans-serif',
          padding: 20,
        }}>
          <h2 style={{ color: '#f44336' }}>Something went wrong</h2>
          <pre style={{
            backgroundColor: '#1e1e1e',
            padding: 16,
            borderRadius: 8,
            maxWidth: '600px',
            overflow: 'auto',
            fontSize: 12,
          }}>
            {this.state.error?.message}
          </pre>
          <p style={{ marginTop: 16, color: '#999' }}>
            Check the browser console (Cmd+Option+I) for more details.
          </p>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
