import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { TenantDTO } from "@flowcraft/shared";

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant?: "default" | "success" | "warning" | "error";
}

interface AppState {
  theme: "dark" | "light";
  sidebarCollapsed: boolean;
  commandOpen: boolean;
  activeTenant: TenantDTO | null;
  activeApiKey: string;
  platformAdminToken: string;
  toasts: ToastItem[];
  setTheme: (theme: "dark" | "light") => void;
  toggleTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setActiveTenant: (tenant: TenantDTO | null) => void;
  setActiveApiKey: (key: string) => void;
  setPlatformAdminToken: (token: string) => void;
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      theme: "dark",
      sidebarCollapsed: false,
      commandOpen: false,
      activeTenant: null,
      activeApiKey: "",
      platformAdminToken: "flowcraft-demo-admin-token-change-me",
      toasts: [],
      setTheme: (theme) => {
        if (typeof document !== "undefined") {
          document.documentElement.classList.toggle("dark", theme === "dark");
        }
        set({ theme });
      },
      toggleTheme: () =>
        set((state) => {
          const next = state.theme === "dark" ? "light" : "dark";
          if (typeof document !== "undefined") {
            document.documentElement.classList.toggle("dark", next === "dark");
          }
          return { theme: next };
        }),
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
      setActiveTenant: (activeTenant) => set({ activeTenant }),
      setActiveApiKey: (activeApiKey) => set({ activeApiKey }),
      setPlatformAdminToken: (platformAdminToken) => set({ platformAdminToken }),
      pushToast: (toast) => {
        const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        set((state) => ({ toasts: [...state.toasts.slice(-4), { ...toast, id }] }));
        setTimeout(() => {
          set((state) => ({
            toasts: state.toasts.filter((t) => t.id !== id),
          }));
        }, 4200);
      },
      dismissToast: (id) =>
        set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
    }),
    {
      name: "flowcraft-app-state",
      partialize: (state) => ({
        theme: state.theme,
        sidebarCollapsed: state.sidebarCollapsed,
        activeTenant: state.activeTenant,
      }),
    }
  )
);
