export const START: string;
export const END: string;
export function moduleScripts(html: string): string[];
export function modulePreloadPaths(root: string): string[];
export function preloadBlock(paths: string[], indent?: string): string;
export function listedPreloads(html: string): string[] | null;
