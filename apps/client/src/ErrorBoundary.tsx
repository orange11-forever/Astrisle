import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  resetKey?: string | number;
  reloadOnReset?: boolean;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleReset = () => {
    if (this.props.reloadOnReset) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      const title = this.props.fallbackTitle ?? '界面加载遇到意外错误';
      return (
        <div
          className={`error-boundary${this.props.reloadOnReset ? ' error-boundary-root' : ''}`}
          role="alert"
        >
          <h3>{title}</h3>
          <p className="quiet">{this.state.error.message || '请稍后重试。'}</p>
          <button type="button" className="primary" onClick={this.handleReset}>
            {this.props.reloadOnReset ? '重新加载工作室' : '重试'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
