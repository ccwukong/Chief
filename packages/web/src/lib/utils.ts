import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Join class names; the last of two conflicting Tailwind classes wins. shadcn/ui expects it here. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
