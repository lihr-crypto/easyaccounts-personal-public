-- Internal, non-exported receipt: retries never apply the same restore twice.
-- guard is also a transactional assertion against a changed live snapshot.
CREATE TABLE backup_restore_requests (
  request_id TEXT PRIMARY KEY CHECK(length(request_id)>=12 AND length(request_id)<=100),
  backup_hash TEXT NOT NULL,
  guard INTEGER NOT NULL CHECK(guard=1),
  created_at INTEGER NOT NULL
);
