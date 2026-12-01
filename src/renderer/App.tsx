import { Component, ReactNode } from 'react';
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import AuthGate from './components/AuthGate';
import Layout from './components/Layout';
import Jobs from './pages/Jobs';
import JobEditor from './pages/JobEditor';
import MappingRedirect from './pages/MappingRedirect';
import History from './pages/History';
import Settings from './pages/Settings';
import './themes.css';

class RouteErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="empty-state">
          <p>Something went wrong on this page.</p>
          <p className="muted">{this.state.error.message}</p>
          <button className="outline" onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  return (
    <AuthGate>
      <ThemeProvider>
        <Router>
          <Layout>
            <RouteErrorBoundary>
              <Routes>
                <Route path="/" element={<Jobs />} />
                <Route path="/jobs/new" element={<JobEditor />} />
                <Route path="/jobs/:id" element={<JobEditor />} />
                {/* Mappings belong to their job now: the old Mappings pages lead to the jobs. */}
                <Route path="/mappings" element={<Navigate to="/" replace />} />
                <Route path="/editor" element={<Navigate to="/jobs/new" replace />} />
                <Route path="/editor/:id" element={<MappingRedirect />} />
                <Route path="/history" element={<History />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </RouteErrorBoundary>
          </Layout>
        </Router>
      </ThemeProvider>
    </AuthGate>
  );
}

export default App;
