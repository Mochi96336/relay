function validQualityVerdict(value) {
  return value === null || value === 'clean' || value === 'review' || value === 'degraded';
}

function validTracks(value) {
  return value === undefined || value === null
    || (typeof value === 'object' && typeof value.voice === 'string' && typeof value.music === 'string');
}

export function validHistoryEntry(entry) {
  return Boolean(
    entry
    && typeof entry === 'object'
    && typeof entry.takeId === 'string'
    && Number.isFinite(Number(entry.endedAtMs))
    && (entry.songVideoId === null || typeof entry.songVideoId === 'string')
    // Absent from servers that predate song titles and the Mic count.
    && (entry.songTitle === undefined || entry.songTitle === null || typeof entry.songTitle === 'string')
    && (entry.voiced === undefined || entry.voiced === null || typeof entry.voiced === 'boolean')
    // Absent from servers that predate local file Takes.
    && (entry.localFileTitle === undefined || entry.localFileTitle === null
      || typeof entry.localFileTitle === 'string')
    // Absent from servers that predate separate voice and music.
    && validTracks(entry.tracks)
    && entry.artifact
    && typeof entry.artifact.url === 'string'
    && Number.isFinite(Number(entry.artifact.durationMs))
    && validQualityVerdict(entry.qualityVerdict)
    && typeof entry.recovered === 'boolean',
  );
}

/** Whether a Mic was up in the Take (src/take-controller.ts takeVoiced); null when not counted. */
function takeVoiced(quality) {
  const evidence = quality?.evidence;
  if (!Number.isFinite(Number(evidence?.micExpectedSamples))) return null;
  return Number(evidence.micExpectedSamples) > 0 || Number(evidence.secondaryAudibleSamples ?? 0) > 0;
}

function historyEntryFromCurrentTake(take) {
  if (
    !take
    || typeof take.takeId !== 'string'
    || !Number.isFinite(Number(take.endedAtMs))
    || !take.artifact
    || typeof take.artifact.url !== 'string'
    || !Number.isFinite(Number(take.artifact.durationMs))
  ) return null;

  const verdict = take.quality?.verdict;
  const songVideoId = typeof take.song?.videoId === 'string' && take.song.videoId
    ? take.song.videoId
    : null;
  return {
    takeId: take.takeId,
    endedAtMs: Number(take.endedAtMs),
    songVideoId,
    songTitle: songVideoId && typeof take.song?.title === 'string' && take.song.title ? take.song.title : null,
    voiced: takeVoiced(take.quality),
    localFileTitle: take.song?.localFile?.heard === true
      ? (typeof take.song.localFile.title === 'string' ? take.song.localFile.title : '')
      : null,
    artifact: {
      url: take.artifact.url,
      durationMs: Number(take.artifact.durationMs),
    },
    qualityVerdict: validQualityVerdict(verdict) ? verdict : null,
    recovered: false,
  };
}

export function historyFromStatus(status, previous = []) {
  const next = Array.isArray(status?.history)
    ? status.history.filter(validHistoryEntry).map((entry) => structuredClone(entry))
    : previous.filter(validHistoryEntry).map((entry) => structuredClone(entry));

  // A finalized WAV is still a valid current review target if its metadata
  // sidecar failed to persist. Map the existing lifecycle payload down to the
  // same product history shape rather than leaking the richer TakeRecord into
  // the history collection.
  const current = status?.lifecycle === 'ready'
    ? historyEntryFromCurrentTake(status.take)
    : null;
  if (current) {
    const existing = next.findIndex((entry) => entry.takeId === current.takeId);
    // Only the history knows whether the Take's voice and music were kept.
    if (existing >= 0) {
      const { tracks } = next[existing];
      next.splice(existing, 1, tracks ? { ...current, tracks } : current);
    } else next.unshift(current);
  }

  return next.sort((a, b) => Number(b.endedAtMs) - Number(a.endedAtMs));
}

export function groupHistory(entries) {
  const groups = new Map();
  for (const entry of entries.filter(validHistoryEntry)) {
    const videoId = typeof entry.songVideoId === 'string' && entry.songVideoId
      ? entry.songVideoId
      : null;
    // A local file heard in the Take; '' is one without a name.
    const localFileTitle = !videoId && typeof entry.localFileTitle === 'string'
      ? entry.localFileTitle
      : null;
    const kind = videoId
      ? 'song'
      : localFileTitle !== null
        ? 'localFile'
        : entry.recovered === true
          ? 'recovered'
          : 'voice';
    const key = kind === 'song' ? `song:${videoId}` : kind === 'localFile' ? `localFile:${localFileTitle}` : kind;
    if (!groups.has(key)) groups.set(key, { key, kind, videoId, songTitle: null, localFileTitle, entries: [] });
    const group = groups.get(key);
    // Newest first: the newest Take that knew the video's title names the group.
    if (kind === 'song' && group.songTitle === null && typeof entry.songTitle === 'string' && entry.songTitle) {
      group.songTitle = entry.songTitle;
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}
