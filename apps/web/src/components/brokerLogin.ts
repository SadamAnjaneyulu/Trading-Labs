import { connectBroker, startBrokerLogin } from "@/app/brokerActions";
import type { BrokerId, BrokerStatus } from "@/lib/brokers/types";

/**
 * Today's login, from any page. A broker with its own login page takes the browser there; one that logs in
 * from the saved key answers with the new statuses.
 */
export async function logIn(id: BrokerId, saved: boolean): Promise<{ statuses?: BrokerStatus[]; error?: string }> {
  try {
    if (saved) {
      const result = await connectBroker(id);
      return result.ok ? { statuses: result.data } : { error: result.error };
    }
    const result = await startBrokerLogin(id);
    if (!result.ok) return { error: result.error };
    window.location.assign(result.data.url);
    return {};
  } catch {
    return { error: "Could not reach the server. Try again." };
  }
}
