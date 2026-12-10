export const WAVE_WIDTH: number;
export const WAVE_HEIGHT: number;
export const WAVE_LINE: string;
export const SHAPE_FLOOR_DB: number;
export function binLoudness(channels: ArrayLike<number>[], bins: number): number[];
export function shapeLevels(rmsDb: readonly number[] | null | undefined): number[];
export function wavePath(levels: readonly number[] | null | undefined, bars: number): string;
export function shapeFromFile(file: Blob | null | undefined, bins?: number): Promise<number[] | null>;
