import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './components/Shell';
import { HomePage } from './pages/HomePage';
import { WorkspacePage } from './pages/WorkspacePage';
import { DocsPage } from './pages/DocsPage';
import { ChatPage } from './pages/ChatPage';
import { DashboardPage } from './pages/DashboardPage';
import { GoalsPage } from './pages/GoalsPage';
import { TimePage } from './pages/TimePage';
import { AiPage } from './pages/AiPage';
import { WhiteboardPage } from './pages/WhiteboardPage';
import { SettingsPage } from './pages/SettingsPage';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { Button, Spinner } from './components/ui';
import { api, initApi, isDemo } from './lib/api';

function Splash({ message }: { message: string }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 bg-bg">
      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-brand to-indigo-600 text-lg font-black text-white">Y</div>
      <p className="flex items-center gap-2 text-xs text-muted"><Spinner /> {message}</p>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const [ready, setReady] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    initApi()
      .then((result) => {
        if (!alive) return;
        setNeedsLogin(!result.demo && !result.user);
        setReady(true);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Could not start YNK');
        setReady(true);
      });
    return () => { alive = false; };
  }, []);

  if (!ready) return <Splash message="Starting YNK…" />;
  if (error) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-bg p-6 text-center">
        <p className="text-sm font-semibold">YNK could not start</p>
        <p className="max-w-md text-xs text-muted">{error}</p>
        <Button variant="primary" onClick={() => window.location.reload()}>Retry</Button>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          needsLogin && !isDemo()
            ? <Navigate to="/login" replace />
            : <Shell />
        }
      >
        <Route path="/" element={<HomePage />} />
        <Route path="/everything" element={<WorkspacePage scope="everything" />} />
        <Route path="/list/:id" element={<WorkspacePage scope="list" />} />
        <Route path="/space/:id" element={<WorkspacePage scope="space" />} />
        <Route path="/folder/:id" element={<WorkspacePage scope="folder" />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/docs/:id" element={<DocsPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:id" element={<ChatPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/whiteboard" element={<WhiteboardPage />} />
        <Route path="/goals" element={<GoalsPage />} />
        <Route path="/time" element={<TimePage />} />
        <Route path="/ai" element={<AiPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
