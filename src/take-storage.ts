import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  statfsSync,
} from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { durableRemove, durableRemoveSync } from './file-durability.js';

const GIB = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const WAV_HEADER_BYTES = 44;
const TAKE_WAV_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.wav$/i;
const TAKE_WAV_PART_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.wav\.part$/i;
const TAKE_METADATA_PART_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json\.part$/i;
const TAKE_METADATA_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/i;

export type TakeStoragePolicy = {
  maxBytes: number;
  maxAgeMs: number;
  minFreeBytes: number;
};

/** A finalized Take that retention deleted, and which limit it passed. */
export type RemovedTake = {
  takeId: string;
  reason: 'age' | 'budget';
  sizeBytes: number;
  mtimeMs: number;
};

export type TakeStoragePreparation = {
  removedPartialFiles: number;
  removedArtifactFiles: number;
  removedMetadataFiles: number;
  removedTakes: RemovedTake[];
  maxTakeDataBytes: number;
};

type ArtifactRecord = {
  takeId: string;
  fileName: string;
  sizeBytes: number;
  mtimeMs: number;
};

function envNonNegative(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Pi-safe defaults: enough room for several long sessions without allowing
 * forgotten PCM WAV files to grow forever. Set either retention limit to 0 to
 * disable that dimension explicitly.
 */
export function takeStoragePolicyFromEnv(): TakeStoragePolicy {
  return {
    maxBytes: Math.floor(envNonNegative('RELAY_TAKE_MAX_GIB', 10) * GIB),
    maxAgeMs: envNonNegative('RELAY_TAKE_RETENTION_DAYS', 7) * DAY_MS,
    minFreeBytes: Math.floor(envNonNegative('RELAY_TAKE_MIN_FREE_GIB', 1) * GIB),
  };
}

function removedTake(record: ArtifactRecord, reason: RemovedTake['reason']): RemovedTake {
  return { takeId: record.takeId, reason, sizeBytes: record.sizeBytes, mtimeMs: record.mtimeMs };
}

function artifactNamesToRemove(
  records: ArtifactRecord[],
  policy: TakeStoragePolicy,
  preserveFileName: string | null,
  nowMs: number,
) {
  const removals = new Map<string, RemovedTake['reason']>();

  if (policy.maxAgeMs > 0) {
    for (const record of records) {
      if (
        record.fileName !== preserveFileName
        && nowMs - record.mtimeMs > policy.maxAgeMs
      ) removals.set(record.fileName, 'age');
    }
  }

  if (policy.maxBytes > 0) {
    let retainedBytes = records.reduce(
      (total, record) => total + (removals.has(record.fileName) ? 0 : record.sizeBytes),
      0,
    );
    const oldestFirst = records
      .filter((record) => !removals.has(record.fileName))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);

    for (const record of oldestFirst) {
      if (retainedBytes <= policy.maxBytes) break;
      if (record.fileName === preserveFileName) continue;
      removals.set(record.fileName, 'budget');
      retainedBytes -= record.sizeBytes;
    }
  }

  return removals;
}

function currentTakeBudget(directory: string, policy: TakeStoragePolicy) {
  const filesystem = statfsSync(directory);
  const freeBytes = filesystem.bavail * filesystem.bsize;
  const freeDataBytes = freeBytes - policy.minFreeBytes - WAV_HEADER_BYTES;
  if (!Number.isFinite(freeDataBytes) || freeDataBytes <= 0) {
    throw new Error('Take storage does not have the configured free-space reserve.');
  }

  const policyDataBytes = policy.maxBytes > 0
    ? policy.maxBytes - WAV_HEADER_BYTES
    : freeDataBytes;
  const writableBytes = Math.floor(Math.min(freeDataBytes, policyDataBytes) / 2) * 2;
  if (writableBytes <= 0) {
    throw new Error('Take storage retention budget is too small for a PCM WAV artifact.');
  }
  return writableBytes;
}

function pairedMetadataFileName(takeId: string) {
  return `${takeId}.json`;
}

function removeMetadataOrphansSync(directory: string) {
  const names = new Set(readdirSync(directory));
  let removed = 0;
  for (const name of names) {
    const match = TAKE_METADATA_PATTERN.exec(name);
    if (!match || names.has(`${match[1]}.wav`)) continue;
    rmSync(path.join(directory, name), { force: true });
    removed += 1;
  }
  return removed;
}

function removeMetadataPartialOrphansSync(directory: string) {
  const names = new Set(readdirSync(directory));
  let removed = 0;
  for (const name of names) {
    const match = TAKE_METADATA_PART_PATTERN.exec(name);
    if (!match || names.has(`${match[1]}.wav`)) continue;
    rmSync(path.join(directory, name), { force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Runs only on the control-plane path before the first Take of this process.
 * This directory is single-writer storage owned by one Relay process.
 */
export function prepareTakeStorage(
  directory: string,
  policy: TakeStoragePolicy,
  nowMs = Date.now(),
): TakeStoragePreparation {
  mkdirSync(directory, { recursive: true });

  let removedPartialFiles = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !TAKE_WAV_PART_PATTERN.test(entry.name)) continue;
    rmSync(path.join(directory, entry.name), { force: true });
    removedPartialFiles += 1;
  }

  const artifacts: ArtifactRecord[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = TAKE_WAV_PATTERN.exec(entry.name);
    if (!match) continue;
    const info = statSync(path.join(directory, entry.name));
    artifacts.push({
      takeId: match[1],
      fileName: entry.name,
      sizeBytes: info.size,
      mtimeMs: info.mtimeMs,
    });
  }

  const removals = artifactNamesToRemove(artifacts, policy, null, nowMs);
  let removedMetadataFiles = 0;
  const removedTakes: RemovedTake[] = [];
  for (const record of artifacts) {
    const reason = removals.get(record.fileName);
    if (!reason) continue;
    // The WAV is the recovery authority. Make its deletion durable before
    // touching metadata so a crash cannot resurrect a retention-pruned Take.
    durableRemoveSync(path.join(directory, record.fileName));
    removedTakes.push(removedTake(record, reason));
    const metadataPath = path.join(directory, pairedMetadataFileName(record.takeId));
    if (existsSync(metadataPath)) {
      durableRemoveSync(metadataPath);
      removedMetadataFiles += 1;
    }
  }
  removedMetadataFiles += removeMetadataOrphansSync(directory);
  // A metadata transaction beside a retained finalized WAV may contain the
  // complete rich Take record from a crash just before rename. Leave that
  // candidate for TakeLibrary to validate and promote; only true orphans are
  // unrecoverable here.
  removedPartialFiles += removeMetadataPartialOrphansSync(directory);

  return {
    removedPartialFiles,
    removedArtifactFiles: removals.size,
    removedMetadataFiles,
    removedTakes,
    maxTakeDataBytes: currentTakeBudget(directory, policy),
  };
}

export function takeStorageBudget(directory: string, policy: TakeStoragePolicy) {
  mkdirSync(directory, { recursive: true });
  return currentTakeBudget(directory, policy);
}

/**
 * Prunes only finalized WAVs and their finalized metadata sidecars. It
 * deliberately ignores `.part` files so this asynchronous maintenance can
 * never race a newly started Take writer or an atomic metadata write. The
 * finalized WAV namespace is captured before the first await so a later Take
 * cannot publish into an already-planned prune.
 */
export async function pruneTakeArtifacts(
  directory: string,
  policy: TakeStoragePolicy,
  preserveFileName: string | null,
  nowMs = Date.now(),
) {
  mkdirSync(directory, { recursive: true });
  const artifacts: ArtifactRecord[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = TAKE_WAV_PATTERN.exec(entry.name);
    if (!match) continue;
    try {
      const info = statSync(path.join(directory, entry.name));
      artifacts.push({
        takeId: match[1],
        fileName: entry.name,
        sizeBytes: info.size,
        mtimeMs: info.mtimeMs,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  const removals = artifactNamesToRemove(artifacts, policy, preserveFileName, nowMs);
  let removedBytes = 0;
  let removedMetadataFiles = 0;
  const removedTakes: RemovedTake[] = [];
  for (const record of artifacts) {
    const reason = removals.get(record.fileName);
    if (!reason) continue;
    // Invalidate the recoverable artifact durably before metadata cleanup. Once
    // this await resolves, restart recovery cannot legitimately revive the Take.
    await durableRemove(path.join(directory, record.fileName));
    removedBytes += record.sizeBytes;
    removedTakes.push(removedTake(record, reason));
    const metadataPath = path.join(directory, pairedMetadataFileName(record.takeId));
    try {
      await stat(metadataPath);
      await durableRemove(metadataPath);
      removedMetadataFiles += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  const retainedNames = new Set(await readdir(directory));
  for (const name of retainedNames) {
    const match = TAKE_METADATA_PATTERN.exec(name);
    if (!match || retainedNames.has(`${match[1]}.wav`)) continue;
    await rm(path.join(directory, name), { force: true });
    removedMetadataFiles += 1;
  }

  return { removedFiles: removals.size, removedBytes, removedMetadataFiles, removedTakes };
}
