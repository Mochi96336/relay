export const WAVE_WIDTH: number;
export const WAVE_HEIGHT: number;
export const WAVE_LINE: string;
export function binPeaks(channels: ArrayLike<number>[], bins: number): number[];
export function peakLevel(peak: number): number;
export function wavePath(peaks: readonly number[] | null | undefined, bars: number): string;
export function peaksFromFile(file: Blob | null | undefined, bins?: number): Promise<number[] | null>;
