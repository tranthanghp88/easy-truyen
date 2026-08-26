import { isValidUuid } from "./syncValidators";

const DEVICE_ID_KEY = "novel-reader:device-id:v1";

export interface DeviceIdentity {
  formatVersion: 1;
  deviceId: string;
  createdAt: string;
}

export function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
  }
  throw new Error("Secure random UUID generation is unavailable");
}

export function getOrInitializeDeviceId(): string {
  const raw = localStorage.getItem(DEVICE_ID_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as DeviceIdentity;
      if (parsed && parsed.formatVersion === 1 && typeof parsed.deviceId === "string" && isValidUuid(parsed.deviceId)) {
        return parsed.deviceId;
      }
    } catch {
      // Corrupted value - falls through to generation
    }
  }

  const deviceId = generateUuid();
  const identity: DeviceIdentity = {
    formatVersion: 1,
    deviceId,
    createdAt: new Date().toISOString(),
  };

  const serialized = JSON.stringify(identity);
  localStorage.setItem(DEVICE_ID_KEY, serialized);

  // Verification read-back
  const readBack = localStorage.getItem(DEVICE_ID_KEY);
  if (readBack !== serialized) {
    throw new Error("Device ID verification failed during initialization");
  }

  return deviceId;
}
