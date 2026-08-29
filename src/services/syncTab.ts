import { generateUuid } from "./syncDevice";

export const currentTabId = generateUuid();

let globalAuthGeneration = 0;

export function getAuthGeneration(): number {
  return globalAuthGeneration;
}

export function incrementAuthGeneration(): void {
  globalAuthGeneration++;
}
