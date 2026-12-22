# Phase 3: Gmail ingestion

Phase 3 is split so historical import can land before live push sync.

| Part | Doc | Status |
|---|---|---|
| **3A** Historical import (list + metadata rows, `syncCursor`, backfill jobs) | [PHASE-3A.md](./PHASE-3A.md) | **Verified** 2026-12-18 (`pnpm test:int` green) |
| **3B** Watch + Pub/Sub webhook + `history.list` + renew + sweep | [PHASE-3B.md](./PHASE-3B.md) | **Verified locally**; production Pub/Sub not provisioned |

ARCHITECTURE.md §15 still lists Phase 3 as one delivery bucket; the 3A/3B split is the practical sequencing used in this repo.
