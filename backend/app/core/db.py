"""
DB Abstraction Layer — PostgreSQL Optimized.

This module provides a simple abstraction layer over SQLAlchemy
for executing raw SQL queries with PostgreSQL compatibility.
"""
from sqlalchemy import text
from .session import SessionLocal, DATABASE_URL


_IS_POSTGRES = DATABASE_URL.startswith("postgresql")


def fetchall(sql: str, params: dict | list | None = None):
    """Execute SELECT query and return all rows as list of dicts"""
    with SessionLocal() as sess:
        rows = sess.execute(text(sql), params or {}).mappings().all()
        return [dict(r) for r in rows]


def fetchone(sql: str, params: dict | list | None = None):
    """Execute SELECT query and return single row as dict or None"""
    with SessionLocal() as sess:
        row = sess.execute(text(sql), params or {}).mappings().first()
        if row is None:
            return None
        return dict(row)


def fetchone_commit(sql: str, params: dict | list | None = None):
    """Execute INSERT/UPDATE ... RETURNING, commit, return row dict or None.

    Dùng cho mọi câu ghi có RETURNING: fetchone() thường không commit nên
    transaction bị rollback khi đóng session (lỗi GPS 2026-12-16).
    """
    with SessionLocal() as sess:
        try:
            row = sess.execute(text(sql), params or {}).mappings().first()
            result = dict(row) if row is not None else None
            sess.commit()
            return result
        except Exception:
            sess.rollback()
            raise


def fetchall_commit(sql: str, params: dict | list | None = None):
    """Execute INSERT/UPDATE/DELETE ... RETURNING, commit, return list of dicts."""
    with SessionLocal() as sess:
        try:
            rows = sess.execute(text(sql), params or {}).mappings().all()
            result = [dict(r) for r in rows]
            sess.commit()
            return result
        except Exception:
            sess.rollback()
            raise


def execute(sql: str, params: dict | list | None = None):
    """Execute INSERT/UPDATE/DELETE and commit"""
    with SessionLocal() as sess:
        try:
            sess.execute(text(sql), params or {})
            sess.commit()
        except Exception:
            sess.rollback()
            raise


def insert(sql: str, params: dict | list | None = None):
    """
    Execute INSERT and return the new row's ID.

    For PostgreSQL with RETURNING clause, we fetch the returned value
    before committing.
    """
    with SessionLocal() as sess:
        result = sess.execute(text(sql), params or {})
        rows = result.fetchall()
        sess.commit()

        if rows:
            first_row = rows[0]
            if hasattr(first_row, '_mapping'):
                items = dict(first_row._mapping)
            else:
                items = dict(first_row)

            if 'id' in items:
                return items['id']

        return None


def execute_many(sql: str, seq_params: list[dict | list]):
    """Execute the same SQL statement with multiple parameter sets"""
    with SessionLocal() as sess:
        try:
            for params in seq_params:
                sess.execute(text(sql), params)
            sess.commit()
        except Exception:
            sess.rollback()
            raise
