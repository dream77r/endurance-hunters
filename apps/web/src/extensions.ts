import type { ComponentType } from "react";
import type { AiCoachAdminUserRow } from "./api";
import type { Route } from "./router";

// Optional components registered by a distribution before mounting React.
export const extensions: {
  Session?: ComponentType<{ user: string; page: Route["name"] }>;
  Admin?: ComponentType<{ users: AiCoachAdminUserRow[] }>;
  Privacy?: ComponentType;
} = {};
