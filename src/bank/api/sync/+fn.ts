import { parseSince, toETag } from "@lib/server/sync/cursor.ts";
import {
  type SnapshotRows,
  toSnapshotSql,
  toSyncPayload,
} from "@lib/server/sync/payload.ts";
import type { BankData, VisitData } from "../../+types.ts";

/**
 * Keeps answers out of every HTTP cache: clients keep their copy themselves
 * and say where it stands with `since`
 */
const CACHE_CONTROL = "private, no-store";

/**
 * The viewer's copy of the bank, brought up to date: `GET
 * /bank/api/sync?since=<cursor>` answers the rows changed past the cursor
 * (every row unless it is the viewer's cursor of the current epoch) as a
 * `SyncPayload`, or `304` if the cursor is current. `If-None-Match` is
 * ignored: only the cursor says what the client holds.
 */
export const onRequestGet: PagesFunction<Env, string, BankData & VisitData> =
  async ({ request, env, data }) => {
    const viewer = data.token;
    const since = parseSince(
      new URL(request.url).searchParams.get("since"),
      viewer,
    );

    // The middleware read the version for free; it is current unless this
    // request's own streak visit wrote since
    const { syncVersion } = data.visit;
    if (since > 0 && since === syncVersion) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: toETag(viewer, since),
          "Cache-Control": CACHE_CONTROL,
        },
      });
    }

    /** Reads everything past `from` as one snapshot: a batch is one transaction */
    const readSnapshot = async (from: number) =>
      (await env.DB.batch(
        toSnapshotSql(viewer.userId, from).map((sql) => env.DB.prepare(sql)),
      )).map(({ results }) => results) as SnapshotRows;

    const snapshot = await readSnapshot(since);
    // A cursor past the server's version (say, after restoring the database)
    // stands for a copy that no longer exists: it gets everything instead
    const [[{ version }]] = snapshot;
    const [rows, from] = since > version
      ? [await readSnapshot(0), 0]
      : [snapshot, since];

    const payload = toSyncPayload({
      viewer,
      since: from,
      rows,
      streakReward: data.visit.streakReward,
    });
    return Response.json(payload, {
      headers: {
        ETag: `"${payload.cursor}"`,
        "Cache-Control": CACHE_CONTROL,
      },
    });
  };
