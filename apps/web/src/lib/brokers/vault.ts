import "server-only";
import { sealer } from "@/lib/growwSession";
import type { BrokerId } from "./types";

const box = sealer("trading-labs/broker/v1", "BROKER_ENCRYPTION_KEY");
const owner = (userId: string, broker: BrokerId) => `${userId}:${broker}`;

export const vaultReady = box.ready;
export const sealFor = (userId: string, broker: BrokerId, value: unknown) => box.seal(owner(userId, broker), value);
export const openFor = <T>(userId: string, broker: BrokerId, text: string) => box.unseal<T>(owner(userId, broker), text);
