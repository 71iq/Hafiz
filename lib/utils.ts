import { twMerge } from "tailwind-merge";

export type ClassValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ClassValue[]
  | Record<string, boolean | null | undefined>;

function joinClasses(inputs: ClassValue[]): string {
  const parts: string[] = [];
  for (const input of inputs) {
    if (!input) continue;
    if (typeof input === "string" || typeof input === "number") {
      parts.push(String(input));
    } else if (Array.isArray(input)) {
      const nested = joinClasses(input);
      if (nested) parts.push(nested);
    } else if (typeof input === "object") {
      for (const [key, value] of Object.entries(input)) {
        if (value) parts.push(key);
      }
    }
  }
  return parts.join(" ");
}

/** Merge NativeWind class names */
export function cn(...inputs: ClassValue[]) {
  return twMerge(joinClasses(inputs));
}
