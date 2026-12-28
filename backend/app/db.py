"""SQLite storage. One connection shared across threads, guarded by a lock."""
import json
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

# These two are also built by the migration, under the name it needs
SERVICES = """
CREATE TABLE IF NOT EXISTS {name} (
  id       INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  kind     TEXT NOT NULL,              -- decides icon and color; see kinds.py
  provider TEXT NOT NULL DEFAULT '',
  unit     TEXT NOT NULL DEFAULT '',   -- what usage is counted in; '' when there's nothing to count
  lag      INTEGER NOT NULL DEFAULT 0, -- months from using it to the bill
  utility  INTEGER NOT NULL DEFAULT 1, -- 0: a household cost such as groceries
  active   INTEGER NOT NULL DEFAULT 1
);
"""
NOTES = """
CREATE TABLE IF NOT EXISTS notes (
  household_id INTEGER NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  month        TEXT NOT NULL,
  text         TEXT NOT NULL,
  PRIMARY KEY (household_id, month)
);
"""
HOUSEHOLDS = """
CREATE TABLE IF NOT EXISTS households (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  currency    TEXT NOT NULL DEFAULT '$',
  place       TEXT,                    -- JSON, the town its weather is for; see weather.py
  sheets      TEXT NOT NULL DEFAULT '[]' -- JSON, links last imported from
);
"""
SCHEMA = HOUSEHOLDS + SERVICES.format(name="services") + NOTES + """
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bills (
  id           INTEGER PRIMARY KEY,
  service_id   INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  month        TEXT NOT NULL,          -- YYYY-MM it's counted in
  amount       REAL NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL,          -- 'sheet' | 'manual' | 'scan'
  file         TEXT,                   -- name in DATA_DIR/bills
  added_at     INTEGER,                -- when it was entered; NULL if imported, repeated or from before this was kept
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
            self._add_households(path)
            self._conn.execute("PRAGMA foreign_keys=ON")
            self._conn.executescript(SCHEMA)
            if "added_at" not in {c["name"] for c in self.query("PRAGMA table_info(bills)")}:
                self._conn.execute("ALTER TABLE bills ADD COLUMN added_at INTEGER")

    def _add_households(self, path: Path) -> None:
        """Databases from before there were several households: everything in them belongs to the first."""
        columns = {c["name"] for c in self.query("PRAGMA table_info(services)")}
        if not columns or "household_id" in columns:
            return
        backup = path.with_name(f"{path.stem}-before-households.db")
        if not backup.exists():
            self.execute("VACUUM INTO ?", (str(backup),))
        old = ", ".join(sorted(columns))
        # foreign keys are still off here, so replacing services leaves the rows that point to it alone
        self._conn.execute("PRAGMA foreign_keys=OFF")
        try:
            self._conn.executescript(f"""
                BEGIN IMMEDIATE;
                {HOUSEHOLDS}
                INSERT INTO households (id, name, currency, sheets) VALUES (1, 'Home',
                  COALESCE((SELECT json_extract(value, '$') FROM settings WHERE key = 'currency'), '$'),
                  COALESCE((SELECT value FROM settings WHERE key = 'sheets'), '[]'));
                DELETE FROM settings WHERE key IN ('currency', 'sheets');
                {SERVICES.format(name="services_new")}
                INSERT INTO services_new (household_id, {old}) SELECT 1, {old} FROM services;
                DROP TABLE services;
                ALTER TABLE services_new RENAME TO services;
                ALTER TABLE notes RENAME TO notes_old;
                {NOTES}
                INSERT INTO notes SELECT 1, month, text FROM notes_old;
                DROP TABLE notes_old;
                COMMIT;
            """)
        except sqlite3.Error:
            if self._conn.in_transaction:
                self._conn.execute("ROLLBACK")
            raise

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

    # --- households ----------------------------------------------------------------
    def households(self) -> list[dict]:
        """Without the sheet links, which open the sheets to anyone who has them."""
        rows = self.query("SELECT id, name, description, currency, place FROM households ORDER BY id")
        return [{**r, "place": json.loads(r["place"]) if r["place"] else None} for r in rows]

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
