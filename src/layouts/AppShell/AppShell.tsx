import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Header } from "./Header";
import { Main } from "./Main";
import { BottomNav } from "./BottomNav";

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const isInboxRoute = pathname === "/app/live-chat";
  return (
    <div className="app-shell">
      {!isInboxRoute ? <Header /> : null}
      <Main>{children}</Main>
      <BottomNav />
    </div>
  );
}
