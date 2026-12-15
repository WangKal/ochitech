
const session = require("express-session");

class MySQLSessionStore extends session.Store {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  // Read a session; expiry values in MySQL DATETIME are interpreted as UTC.
  async get(sessionId, callback) {
    let data = null;

    try {
      const [rows] = await this.pool.execute(
        `SELECT
           session_data,
           DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s') AS expires_at_utc
         FROM user_sessions
         WHERE session_id = ?
         LIMIT 1`,
        [sessionId]
      );

      if (rows.length) {
        const expiryText = rows[0].expires_at_utc;

        if (typeof expiryText !== "string") {
          throw new Error("Invalid session expiry timestamp");
        }

        const expiresAt = new Date(
          `${expiryText.replace(" ", "T")}Z`
        );

        if (
          !Number.isFinite(expiresAt.getTime()) ||
          expiresAt <= new Date()
        ) {
          await this.pool.execute(
            "DELETE FROM user_sessions WHERE session_id = ?",
            [sessionId]
          );
        } else {
          data =
            typeof rows[0].session_data === "string"
              ? JSON.parse(rows[0].session_data)
              : rows[0].session_data;
        }
      }
    } catch (error) {
      return callback(error);
    }

    return callback(null, data);
  }

  // Save a session using a UTC DATETIME string.
  async set(sessionId, sessionData, callback = () => {}) {
    try {
      const expiresAt = sessionData.cookie?.expires
        ? new Date(sessionData.cookie.expires)
        : new Date(Date.now() + 8 * 60 * 60 * 1000);

      if (
        !Number.isFinite(expiresAt.getTime()) ||
        expiresAt <= new Date()
      ) {
        await this.pool.execute(
          "DELETE FROM user_sessions WHERE session_id = ?",
          [sessionId]
        );
      } else {
        const expiresAtUtc = expiresAt
          .toISOString()
          .slice(0, 19)
          .replace("T", " ");

        await this.pool.execute(
          `INSERT INTO user_sessions
             (session_id, session_data, expires_at)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE
             session_data = VALUES(session_data),
             expires_at = VALUES(expires_at)`,
          [sessionId, JSON.stringify(sessionData), expiresAtUtc]
        );
      }
    } catch (error) {
      return callback(error);
    }

    return callback(null);
  }

  // Refresh expiry without replacing session data.
  async touch(sessionId, sessionData, callback = () => {}) {
    try {
      const expiresAt = sessionData.cookie?.expires
        ? new Date(sessionData.cookie.expires)
        : new Date(Date.now() + 8 * 60 * 60 * 1000);

      if (
        !Number.isFinite(expiresAt.getTime()) ||
        expiresAt <= new Date()
      ) {
        await this.pool.execute(
          "DELETE FROM user_sessions WHERE session_id = ?",
          [sessionId]
        );
      } else {
        const expiresAtUtc = expiresAt
          .toISOString()
          .slice(0, 19)
          .replace("T", " ");

        await this.pool.execute(
          `UPDATE user_sessions
           SET expires_at = ?
           WHERE session_id = ?`,
          [expiresAtUtc, sessionId]
        );
      }
    } catch (error) {
      return callback(error);
    }

    return callback(null);
  }

  // Delete one session.
  async destroy(sessionId, callback = () => {}) {
    try {
      await this.pool.execute(
        "DELETE FROM user_sessions WHERE session_id = ?",
        [sessionId]
      );
    } catch (error) {
      return callback(error);
    }

    return callback(null);
  }

  // Remove sessions that have expired according to UTC.
  async clearExpired() {
    await this.pool.execute(
      "DELETE FROM user_sessions WHERE expires_at <= UTC_TIMESTAMP()"
    );
  }
}

module.exports = MySQLSessionStore;
