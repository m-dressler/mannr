/**
 * Sync cursors: where a viewer's copy of the bank stands, as
 * `<epoch>.<userId>.<sessionVersion>.<version>`. The version is the global
 * version of synced data (`bank_meta.version`, see `lib/d1/versioning.sql`)
 * the copy is current to; the epoch is the shape of the synced projection
 * it was fetched in; the viewer in between (as `toViewerKey` names them) is
 * whose copy it is, as answers hold that viewer's private data.
 *
 * @module
 */
import { toViewerKey } from "../session.ts";

/**
 * The epoch of the synced projection. Bump it by hand whenever what
 * `/bank/api/sync` sends per row changes, so every client fetches all rows
 * anew in the new shape instead of merging changes into stale ones.
 */
export const SYNC_EPOCH = 2;

/**
 * Reads the global version of synced data. Also fits as a subquery, so a
 * request can read it along with another row.
 */
export const SYNC_VERSION_SQL = "SELECT version FROM bank_meta WHERE id = 1";

/** Whose copy a cursor stands for: a user, at their session version */
export type SyncViewer = { userId: number; sessionVersion: number };

/** The cursor of `viewer`'s copy, current to global version `version` */
export const formatCursor = (viewer: SyncViewer, version: number): string =>
  `${SYNC_EPOCH}.${
    toViewerKey(viewer.userId, viewer.sessionVersion)
  }.${version}`;

/**
 * The global version `viewer`'s copy holds the rows up to, as `since` names
 * it, so it needs those changed past it: the cursor's version if `since` is
 * a cursor of this {@link SYNC_EPOCH} and of `viewer`, else 0 (every row),
 * be it missing, malformed, of another epoch or of another viewer.
 */
export const parseSince = (
  since: string | null,
  viewer: SyncViewer,
): number => {
  const match = since?.match(/^(\d+)\.(\d+\.\d+)\.(\d+)$/);
  if (
    !match || Number(match[1]) !== SYNC_EPOCH ||
    match[2] !== toViewerKey(viewer.userId, viewer.sessionVersion)
  ) return 0;
  const version = Number(match[3]);
  return Number.isSafeInteger(version) ? version : 0;
};

/** The entity tag of `viewer`'s copy at `version`: its cursor, quoted */
export const toETag = (viewer: SyncViewer, version: number): string =>
  `"${formatCursor(viewer, version)}"`;
