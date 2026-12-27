// SQLite owns its column buffers. Copy across the ABI before stepping or finalizing.
#include <sqlite3.h>
#include <stdint.h>
#include <string.h>
#include <limits.h>
#include <fcntl.h>
#include <unistd.h>

uintptr_t tot_open(const char *path) {
    if (strcmp(path, ":memory:") == 0) {
        sqlite3 *memory = NULL;
        if (sqlite3_open(path, &memory) == SQLITE_OK) return (uintptr_t)memory;
        sqlite3_close(memory);
        return 0;
    }
    int fd = open(path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return 0;
    close(fd);
    sqlite3 *db = NULL;
    if (sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW, NULL) != SQLITE_OK) {
        sqlite3_close(db);
        return 0;
    }
    return (uintptr_t)db;
}

int tot_exec(uintptr_t db, const char *sql) {
    return sqlite3_exec((sqlite3 *)db, sql, NULL, NULL, NULL);
}

uintptr_t tot_prepare(uintptr_t db, const unsigned char *sql, size_t n) {
    sqlite3_stmt *stmt = NULL;
    if (n > INT_MAX || sqlite3_prepare_v2((sqlite3 *)db, (const char *)sql, (int)n, &stmt, NULL) != SQLITE_OK)
        return 0;
    return (uintptr_t)stmt;
}

int tot_bind(uintptr_t stmt, int index, const unsigned char *s, size_t n) {
    return sqlite3_bind_text64((sqlite3_stmt *)stmt, index, n ? (const char *)s : "", n, SQLITE_TRANSIENT, SQLITE_UTF8);
}

int tot_bind_blob(uintptr_t stmt, int index, const unsigned char *s, size_t n) {
    return sqlite3_bind_blob64((sqlite3_stmt *)stmt, index, s, n, SQLITE_TRANSIENT);
}

int tot_copy(uintptr_t handle, int column, unsigned char *out, size_t len) {
    sqlite3_stmt *stmt = (sqlite3_stmt *)handle;
    const void *s = sqlite3_column_type(stmt, column) == SQLITE_BLOB
        ? sqlite3_column_blob(stmt, column) : sqlite3_column_text(stmt, column);
    if (!s || (size_t)sqlite3_column_bytes(stmt, column) != len) return SQLITE_ERROR;
    if (len) memcpy(out, s, len);
    return SQLITE_OK;
}

// Open an existing store for reading only. SQLite may still create its shared
// memory file, but it never checkpoints or changes the database or its log.
uintptr_t tot_open_source(const char *path) {
    sqlite3 *db = NULL;
    if (sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW, NULL) != SQLITE_OK ||
        sqlite3_db_config(db, SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, 1, NULL) != SQLITE_OK) {
        sqlite3_close(db);
        return 0;
    }
    return (uintptr_t)db;
}

// Copy pages, not rows: search tables link to content by rowid.
int tot_backup(uintptr_t source, uintptr_t target) {
    sqlite3_backup *copy = sqlite3_backup_init((sqlite3 *)target, "main", (sqlite3 *)source, "main");
    if (!copy) return sqlite3_errcode((sqlite3 *)target);
    int step = sqlite3_backup_step(copy, -1);
    int done = sqlite3_backup_finish(copy);
    return step == SQLITE_DONE ? done : step ? step : SQLITE_ERROR;
}
