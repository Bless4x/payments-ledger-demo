"""Step 2 of the parity check: send every request saved by gen.mjs to the REAL
payments-ledger FastAPI app (against its Postgres test database, which this
wipes, exactly like the project's own pytest suite does) and compare status,
Idempotent-Replayed header and JSON body with what the browser ledger answered.
Ids and timestamps are ignored; everything else must match exactly.

    python scripts/parity/check_against_real_api.py PATH/TO/payments-ledger

Needs the real repo's requirements installed and Postgres with ledger_test.
"""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://postgres@localhost:5433/ledger_test")
assert "test" in os.environ["DATABASE_URL"].rsplit("/", 1)[-1], "refusing: database name must contain test (it is wiped)"
sys.path.insert(0, sys.argv[1])
from sqlalchemy import text
from fastapi.testclient import TestClient
from app.db import get_engine, init_db
from app.main import app
eng = get_engine(); init_db(eng)
with eng.begin() as conn:
    conn.execute(text("ALTER TABLE entries DISABLE TRIGGER entries_no_truncate"))
    conn.execute(text("ALTER TABLE transfers DISABLE TRIGGER transfers_no_truncate"))
    conn.execute(text("TRUNCATE entries, transfers, accounts RESTART IDENTITY CASCADE"))
    conn.execute(text("ALTER TABLE entries ENABLE TRIGGER entries_no_truncate"))
    conn.execute(text("ALTER TABLE transfers ENABLE TRIGGER transfers_no_truncate"))
c = TestClient(app)
cases = json.load(open(os.path.join(HERE, "cases.json"), encoding="utf-8"))
VOLATILE = {"id", "created_at", "transfer_id"}
def strip(o):
    if isinstance(o, dict): return {k: strip(v) for k, v in o.items() if k not in VOLATILE}
    if isinstance(o, list): return [strip(x) for x in o]
    return o
diffs = 0
for i, case in enumerate(cases):
    q, js = case["req"], case["res"]
    if q["method"] == "GET": r = c.get(q["path"])
    else: r = c.post(q["path"], json=q["body"], headers=q.get("headers", {}))
    py = {"status": r.status_code, "replayed": r.headers.get("Idempotent-Replayed"), "body": strip(r.json())}
    j = {"status": js["status"], "replayed": js["headers"].get("Idempotent-Replayed"), "body": strip(js["body"])}
    if py != j:
        diffs += 1
        if diffs <= 15: print("DIFF", i, json.dumps(q)[:200], "\n  py:", json.dumps(py)[:300], "\n  js:", json.dumps(j)[:300])
from collections import Counter
print("cases", len(cases), "diffs", diffs)
print("outcomes:", Counter((c_["req"]["path"].split("?")[0][:12], c_["res"]["status"], (c_["res"]["body"].get("error") or {}).get("code")) for c_ in cases).most_common(40))
sys.exit(1 if diffs else 0)
