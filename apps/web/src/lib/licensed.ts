import { isAdminEmail } from "./admin";
import { usFutures } from "./live/session";

/** US futures bars are licensed to the desk alone: the vendors' terms forbid showing them to other people. */
export function licensedRefusal(market: string, email: string | null | undefined): string | null {
  return usFutures.includes(market.trim().toLowerCase()) && !isAdminEmail(email)
    ? "US futures data is licensed to the desk's admins only (ADMIN_EMAILS)." : null;
}
