export function graphemes(value: string): string[];
export function limitDisplayText(value: string, maxGraphemes: number, maxUnits: number): string;
export function normalizeDisplayText(value: unknown, maxGraphemes: number, maxUnits: number): string | null;
export const NICKNAME_MAX_GRAPHEMES: number;
export const NICKNAME_MAX_UNITS: number;
export function normalizeNickname(value: unknown): string | null;
export function displayInitial(value: unknown): string | null;
