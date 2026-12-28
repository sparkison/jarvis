"""SQLite storage. One connection shared across threads, guarded by a lock."""
import json
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS services (
  id       INTEGER PRIMARY KEY,
  name     TEXT NOT NULL,
  kind     TEXT NOT NULL,              -- decides icon and color; see kinds.py
  provider TEXT NOT NULL DEFAULT '',
  unit     TEXT NOT NULL DEFAULT '',   -- what usage is counted in; '' when there's nothing to count
  lag      INTEGER NOT NULL DEFAULT 0, -- months from using it to the bill
  utility  INTEGER NOT NULL DEFAULT 1, -- 0: a household cost such as groceries
  active   INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bills (
  id           INTEGER PRIMARY KEY,
  service_id   INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  month        TEXT NOT NULL,          -- YYYY-MM it's counted in
  amount       REAL NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL,          -- 'sheet' | 'manual' | 'scan'
  file         TEXT,                   -- name in DATA_DIR/bills
  UNIQUE (service_id, month)
);
CREATE TABLE IF NOT EXISTS usage (
  service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  month      TEXT NOT NULL,            -- YYYY-MM it was used in, which may be before its bill
  amount     REAL NOT NULL,
  source     TEXT NOT NULL,
  PRIMARY KEY (service_id, month)
);
CREATE TABLE IF NOT EXISTS readings (
  id          INTEGER PRIMARY KEY,
  service_id  INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  value       REAL NOT NULL,           -- the meter's counter, in the service's unit
  cycle_start INTEGER NOT NULL DEFAULT 0,
  source      TEXT NOT NULL,
  UNIQUE (service_id, date)
);
CREATE TABLE IF NOT EXISTS daily (     -- from a smart meter
  service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  amount     REAL NOT NULL,
  PRIMARY KEY (service_id, date)
);
CREATE TABLE IF NOT EXISTS plans (
  id         INTEGER PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  starts     TEXT NOT NULL,            -- YYYY-MM of the first usage it prices
  per        REAL NOT NULL,
  fees       TEXT NOT NULL,            -- JSON [{name, amount}]
  tiers      TEXT NOT NULL,            -- JSON [{up_to, rate}], up_to null for the last
  source     TEXT NOT NULL,
  UNIQUE (service_id, starts)
);
CREATE TABLE IF NOT EXISTS notes (
  month TEXT PRIMARY KEY,
  text  TEXT NOT NULL
);
"""


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._depth = 0
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA foreign_keys=ON")
            self._conn.executescript(SCHEMA)

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """All or nothing. Nested ones join the outer one."""
        with self._lock:
            if self._depth == 0:
                self._conn.execute("BEGIN IMMEDIATE")
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if self._depth == 0:
                    self._conn.execute("ROLLBACK")
                raise
            self._depth -= 1
            if self._depth == 0:
                self._conn.execute("COMMIT")

    def query(self, sql: str, params: tuple | list = ()) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, params).fetchall()]

    def one(self, sql: str, params: tuple | list = ()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def execute(self, sql: str, params: tuple | list = ()) -> int:
        """Returns the number of rows changed."""
        with self._lock:
            return self._conn.execute(sql, params).rowcount

    def insert(self, table: str, row: dict) -> int:
        with self._lock:
            return self._conn.execute(
                f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", list(row.values()),
            ).lastrowid

    def update(self, table: str, row_id: int, changes: dict) -> None:
        if changes:
            cols = ", ".join(f"{k} = ?" for k in changes)
            self.execute(f"UPDATE {table} SET {cols} WHERE id = ?", [*changes.values(), row_id])

    # --- settings ------------------------------------------------------------------
    def get_setting(self, key: str, default: Any = None) -> Any:
        row = self.one("SELECT value FROM settings WHERE key = ?", (key,))
        return json.loads(row["value"]) if row else default

    def set_setting(self, key: str, value: Any) -> None:
        self.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, json.dumps(value)),
        )

    # --- plans ---------------------------------------------------------------------
    def plans(self, service_id: int | None = None) -> list[dict]:
        where, params = ("WHERE service_id = ?", (service_id,)) if service_id is not None else ("", ())
        rows = self.query(f"SELECT * FROM plans {where} ORDER BY starts", params)
        return [{**r, "fees": json.loads(r["fees"]), "tiers": json.loads(r["tiers"])} for r in rows]

    # --- usage ---------------------------------------------------------------------
    def set_usage(self, service_id: int, month: str, amount: float | None, source: str) -> None:
        if amount is None:
            self.execute("DELETE FROM usage WHERE service_id = ? AND month = ?", (service_id, month))
        else:
            self.execute(
                "INSERT INTO usage (service_id, month, amount, source) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(service_id, month) DO UPDATE SET amount = excluded.amount, source = excluded.source",
                (service_id, month, amount, source),
            )
