import * as React from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/layout/AppShell";
import { LoginPage } from "@/pages/LoginPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { WorkflowEditorPage } from "@/pages/WorkflowEditorPage";
import { RunsPage } from "@/pages/RunsPage";
import { RunDetailPage } from "@/pages/RunDetailPage";
import { TriggersPage } from "@/pages/TriggersPage";
import { ChaosLabPage } from "@/pages/ChaosLabPage";
import { StateExplorerPage } from "@/pages/StateExplorerPage";
import { IsolationDuelPage } from "@/pages/IsolationDuelPage";
import { TenantsPage } from "@/pages/TenantsPage";
import { ApiKeysPage } from "@/pages/ApiKeysPage";
import { PlaygroundPage } from "@/pages/PlaygroundPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { useAppStore } from "@/stores/appStore";
import { api } from "@/lib/api";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function TenantBootstrap({ children }: { children: React.ReactNode }) {
  const activeTenant = useAppStore((s) => s.activeTenant);
  const setActiveTenant = useAppStore((s) => s.setActiveTenant);
  const theme = useAppStore((s) => s.theme);

  React.useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const { data: tenants } = useQuery({
    queryKey: ["tenants"],
    queryFn: api.tenants.list,
  });

  React.useEffect(() => {
    if (!tenants || tenants.length === 0) return;
    if (!activeTenant || !tenants.some((t) => t.id === activeTenant.id)) {
      setActiveTenant(tenants[0]);
    }
  }, [tenants, activeTenant, setActiveTenant]);

  return <>{children}</>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <TenantBootstrap>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<AppShell />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/workflows/:id" element={<WorkflowEditorPage />} />
              <Route path="/runs" element={<RunsPage />} />
              <Route path="/runs/:id" element={<RunDetailPage />} />
              <Route path="/triggers" element={<TriggersPage />} />
              <Route path="/chaos" element={<ChaosLabPage />} />
              <Route path="/state-machines" element={<StateExplorerPage />} />
              <Route path="/showcase/duel" element={<IsolationDuelPage />} />
              <Route path="/tenants" element={<TenantsPage />} />
              <Route path="/api-keys" element={<ApiKeysPage />} />
              <Route path="/playground" element={<PlaygroundPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </TenantBootstrap>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
