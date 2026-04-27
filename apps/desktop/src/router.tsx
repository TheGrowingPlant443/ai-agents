import { createRoute, createRootRoute, createRouter } from "@tanstack/react-router";
import { AppShell } from "./App";
import { AgentsPage, ApprovalsPage, AuditPage, BoardPage, ProvidersPage, SettingsPage } from "./pages";

const rootRoute = createRootRoute({
  component: AppShell
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: BoardPage
});

const providersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/providers",
  component: ProvidersPage
});

const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agents",
  component: AgentsPage
});

const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat",
  component: AgentsPage
});

const approvalsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/approvals",
  component: ApprovalsPage
});

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  component: AuditPage
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([boardRoute, providersRoute, agentsRoute, chatRoute, approvalsRoute, auditRoute, settingsRoute])
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
