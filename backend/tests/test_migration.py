import sqlite3

from app.db import Database

# the tables as they were before households
OLD = """
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE services (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '', lag INTEGER NOT NULL DEFAULT 0, utility INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE bills (
  id INTEGER PRIMARY KEY, service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  month TEXT NOT NULL, amount REAL NOT NULL, note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL, file TEXT,
  UNIQUE (service_id, month)
);
CREATE TABLE notes (month TEXT PRIMARY KEY, text TEXT NOT NULL);
INSERT INTO settings VALUES ('started', 'true'), ('currency', '"€"'), ('sheets', '["https://example.com"]');
INSERT INTO services VALUES (3, 'Water', 'water', 'Town', 'gal', 1, 1, 0);
INSERT INTO bills VALUES (7, 3, '2026-01', 12.5, 'hi', 'manual', '7.pdf');
INSERT INTO notes VALUES ('2026-01', 'Leak');
"""


def test_everything_moves_to_the_first_household(tmp_path):
    path = tmp_path / "jarvis.db"
    old = sqlite3.connect(path)
    old.executescript(OLD)
    old.close()
    for _ in range(2):  # opening it again changes nothing
        db = Database(path)
        assert db.households() == [{"id": 1, "name": "Home", "description": "", "currency": "€", "place": None}]
        assert db.one("SELECT sheets FROM households")["sheets"] == '["https://example.com"]'
        assert db.query("SELECT * FROM services") == [
            {"id": 3, "household_id": 1, "name": "Water", "kind": "water", "provider": "Town", "unit": "gal",
             "lag": 1, "utility": 1, "active": 0},
        ]
        assert db.query("SELECT id, service_id, file FROM bills") == [{"id": 7, "service_id": 3, "file": "7.pdf"}]
        assert db.query("SELECT * FROM notes") == [{"household_id": 1, "month": "2026-01", "text": "Leak"}]
        assert db.query("SELECT key FROM settings") == [{"key": "started"}]
        assert db.query("PRAGMA foreign_key_check") == []
    db.execute("DELETE FROM households")
    assert db.query("SELECT * FROM bills") == []  # bills still follow the rebuilt table
    backup = sqlite3.connect(tmp_path / "jarvis-before-households.db")
    assert backup.execute("SELECT amount FROM bills").fetchall() == [(12.5,)]
