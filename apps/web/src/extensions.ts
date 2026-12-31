import type { ComponentType } from "react";
import type { AiCoachAdminUserRow } from "./api";
import type { Route } from "./router";

export type AdminSection = "ai" | "telegram" | "activity";

// Optional components registered by a distribution before mounting React.
export const extensions: {
  Session?: ComponentType<{ user: string; page: Route["name"] }>;
  Admin?: ComponentType<{
    users: AiCoachAdminUserRow[];
    section?: AdminSection;
    profileTimezone?: string | null;
    onOpenServerKey?: () => void;
  }>;
  AdminTabs?: boolean;
  Privacy?: ComponentType;
} = {};
