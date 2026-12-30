export type DeviceValues = Record<string, string>;
export const DEVICE_VALUES_KEY: "meander:device";
export const MAX_BYTES: number;
export function readDeviceValues(raw: unknown): DeviceValues | undefined;
export function writeDeviceValues(values: DeviceValues): string;
export function mergeDeviceValues(saved: { values?: DeviceValues }, next: { values?: DeviceValues }): { values: DeviceValues };
