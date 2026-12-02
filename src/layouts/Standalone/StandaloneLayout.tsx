import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { StandaloneHeader } from "./StandaloneHeader";
import { StandaloneContent } from "./StandaloneContent";
import { StandaloneBottomAction } from "./StandaloneBottomAction";

export function StandaloneLayout({ children, routeId }: { children: ReactNode; routeId: string }) {
  const { pathname } = useLocation();
  const isInboxRoute = pathname === "/live-chat";
  return (
    <div className="standalone-layout">
      {!isInboxRoute ? <StandaloneHeader /> : null}
      <StandaloneContent>{children}</StandaloneContent>
      {!isInboxRoute ? <StandaloneBottomAction routeId={routeId} /> : null}
    </div>
  );
}
