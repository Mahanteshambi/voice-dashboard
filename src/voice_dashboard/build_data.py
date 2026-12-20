"""Generate TPC-H data locally and flatten it into one `sales` table for the board.

TPC-H is a public, synthetic benchmark dataset: no real companies or people.
Scale factor 1 is about 6M order lines from 1992 to 1998.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = ROOT / "data" / "tpch.duckdb"

PRIORITY = {
    "1-URGENT": "Urgent",
    "2-HIGH": "High",
    "3-MEDIUM": "Medium",
    "4-NOT SPECIFIED": "Not specified",
    "5-LOW": "Low",
}

FILTER_COLUMNS = [
    "region", "nation", "segment", "manufacturer", "brand", "part_type",
    "ship_mode", "priority", "year", "quarter", "month",
]

SALES_SQL = """
CREATE OR REPLACE MACRO title(s) AS
    array_to_string(list_transform(string_split(lower(s), ' '), lambda w: upper(w[1]) || w[2:]), ' ');
CREATE OR REPLACE TABLE sales AS
SELECT
    o.o_orderdate                                   AS order_date,
    year(o.o_orderdate)::INTEGER                    AS year,
    quarter(o.o_orderdate)::INTEGER                 AS quarter,
    month(o.o_orderdate)::INTEGER                   AS month,
    title((r.r_name))                        AS region,
    title((n.n_name))                        AS nation,
    c.c_name                                        AS customer,
    title((c.c_mktsegment))                  AS segment,
    CASE o.o_orderpriority {priority_cases} END     AS priority,
    replace(title(l.l_shipmode), 'Fob', 'FOB') AS ship_mode,
    replace(p.p_mfgr, 'Manufacturer#', 'Manufacturer ') AS manufacturer,
    replace(p.p_brand, 'Brand#', 'Brand ')          AS brand,
    title((split_part(p.p_type, ' ', 1)))    AS part_type,
    o.o_orderkey                                    AS order_key,
    (l.l_extendedprice * (1 - l.l_discount))::DOUBLE AS revenue,
    l.l_quantity::DOUBLE                            AS quantity,
    l.l_discount::DOUBLE                            AS discount,
    (l.l_returnflag = 'R')                          AS returned
FROM lineitem l
JOIN orders o   ON o.o_orderkey = l.l_orderkey
JOIN customer c ON c.c_custkey = o.o_custkey
JOIN nation n   ON n.n_nationkey = c.c_nationkey
JOIN region r   ON r.r_regionkey = n.n_regionkey
JOIN part p     ON p.p_partkey = l.l_partkey
"""


def _tpchgen() -> str:
    exe = Path(sys.executable).parent / "tpchgen-cli"
    if exe.exists():
        return str(exe)
    found = shutil.which("tpchgen-cli")
    if not found:
        raise SystemExit("tpchgen-cli not found; run `uv sync` first.")
    return found


def build(scale: float = 1.0, db_path: Path = DB_PATH, force: bool = False) -> Path:
    if db_path.exists() and not force:
        return db_path
    db_path.parent.mkdir(parents=True, exist_ok=True)
    start = time.time()
    with tempfile.TemporaryDirectory() as tmp:
        print(f"Generating TPC-H scale {scale} with tpchgen-cli ...", flush=True)
        subprocess.run(
            [_tpchgen(), "parquet", "-s", str(scale), f"--output-dir={tmp}",
             "--tables=lineitem,orders,customer,nation,region,part"],
            check=True,
        )
        tmp_db = db_path.with_suffix(".tmp.duckdb")
        tmp_db.unlink(missing_ok=True)
        con = duckdb.connect(str(tmp_db))
        for t in ["lineitem", "orders", "customer", "nation", "region", "part"]:
            con.execute(f"CREATE VIEW {t} AS SELECT * FROM read_parquet('{tmp}/{t}.parquet')")
        cases = " ".join(f"WHEN '{k}' THEN '{v}'" for k, v in PRIORITY.items())
        print("Building the sales table ...", flush=True)
        con.execute(SALES_SQL.format(priority_cases=cases))
        for t in ["lineitem", "orders", "customer", "nation", "region", "part"]:
            con.execute(f"DROP VIEW {t}")
        for col in FILTER_COLUMNS:
            con.execute(
                f"CREATE OR REPLACE TABLE values_{col} AS SELECT DISTINCT {col} FROM sales ORDER BY 1"
            )
        rows = con.execute("SELECT count(*) FROM sales").fetchone()[0]
        con.close()
        tmp_db.replace(db_path)
    write_vocab(db_path)
    print(f"Built {db_path} with {rows:,} rows in {time.time() - start:.0f} s", flush=True)
    return db_path


def write_vocab(db_path: Path = DB_PATH) -> Path:
    """Values the voice router can match, plus parent maps for strict hierarchies."""
    con = duckdb.connect(str(db_path), read_only=True)
    vocab: dict = {}
    for col in FILTER_COLUMNS:
        vocab[col] = [r[0] for r in con.execute(f"SELECT {col} FROM values_{col}").fetchall()]
    vocab["parents"] = {
        "nation": dict(con.execute("SELECT DISTINCT nation, region FROM sales").fetchall()),
        "brand": dict(con.execute("SELECT DISTINCT brand, manufacturer FROM sales").fetchall()),
        "month": {str(m): (m - 1) // 3 + 1 for m in range(1, 13)},
    }
    con.close()
    path = db_path.parent / "vocab.json"
    path.write_text(json.dumps(vocab, indent=1, sort_keys=True))
    return path


if __name__ == "__main__":
    build(force="--force" in sys.argv)
    write_vocab()
