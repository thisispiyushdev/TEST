import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "./src/worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, ".local-data");
const DEFAULT_DB_PATH = path.join(DATA_DIR, "redhat-cbt.sqlite");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

/**
 * Wraps Node 22 built-in `node:sqlite` DatabaseSync into a Cloudflare D1-compatible interface.
 */
export function createD1Adapter(sqliteDb) {
  sqliteDb.exec("PRAGMA foreign_keys = ON;");

  class BoundStatement {
    constructor(sql, params) {
      this.sql = sql;
      this.params = params;
    }

    bind(...args) {
      const normalized = args.map((v) => {
        if (v === undefined) return null;
        if (typeof v === "boolean") return v ? 1 : 0;
        return v;
      });
      return new BoundStatement(this.sql, normalized);
    }

    async first(colName) {
      const stmt = sqliteDb.prepare(this.sql);
      const row = stmt.get(...this.params);
      if (!row) return null;
      if (colName) return row[colName];
      return { ...row };
    }

    async all() {
      const stmt = sqliteDb.prepare(this.sql);
      const rows = stmt.all(...this.params).map((r) => ({ ...r }));
      return { results: rows, success: true, meta: {} };
    }

    async run() {
      const stmt = sqliteDb.prepare(this.sql);
      const info = stmt.run(...this.params);
      return {
        success: true,
        meta: {
          changes: Number(info.changes || 0),
          last_row_id: Number(info.lastInsertRowid || 0)
        }
      };
    }
  }

  return {
    prepare(sql) {
      return new BoundStatement(sql, []);
    },
    async batch(statements) {
      sqliteDb.exec("BEGIN IMMEDIATE");
      try {
        const out = [];
        for (const s of statements) {
          const upper = s.sql.trim().toUpperCase();
          if (upper.startsWith("SELECT")) {
            out.push(await s.all());
          } else {
            out.push(await s.run());
          }
        }
        sqliteDb.exec("COMMIT");
        return out;
      } catch (err) {
        try {
          sqliteDb.exec("ROLLBACK");
        } catch {
          // ignore rollback failure
        }
        throw err;
      }
    },
    async exec(sql) {
      sqliteDb.exec(sql);
      return { count: 1, duration: 0 };
    }
  };
}

export function createLocalEnv(options = {}) {
  const dbPath = options.dbPath || DEFAULT_DB_PATH;
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqliteDb = new DatabaseSync(dbPath);
  return {
    sqliteDb,
    env: {
      DB: createD1Adapter(sqliteDb),
      TEACHER_ID: options.teacherId || process.env.TEACHER_ID || "teacher",
      TEACHER_PASSWORD: options.teacherPassword || process.env.TEACHER_PASSWORD || "",
      AUTH_SECRET: options.authSecret || process.env.AUTH_SECRET || "",
      PORTAL_TITLE: "Red Hat CBT Assessment Portal",
      __LOCAL_SQLITE: true,
      ASSETS: {
        async fetch(request) {
          const url = new URL(request.url);
          let relPath = decodeURIComponent(url.pathname);
          if (relPath === "/") relPath = "/index.html";
          const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
          if (!safePath.startsWith(PUBLIC_DIR)) {
            return new Response("Forbidden", { status: 403 });
          }
          if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
            return new Response("Not Found", { status: 404 });
          }
          const ext = path.extname(safePath).toLowerCase();
          const bytes = fs.readFileSync(safePath);
          return new Response(bytes, {
            status: 200,
            headers: { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" }
          });
        }
      }
    }
  };
}

function loadDevVarsIfPresent() {
  const devVarsPath = path.join(__dirname, ".dev.vars");
  if (!fs.existsSync(devVarsPath)) return;
  const lines = fs.readFileSync(devVarsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function startServer() {
  loadDevVarsIfPresent();
  const port = Number(process.env.PORT || 8787);
  const { env } = createLocalEnv();

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `127.0.0.1:${port}`;
      const fullUrl = `http://${host}${req.url}`;
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      const bodyBuffer = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          headers.set(k, v.join(", "));
        } else if (v !== undefined) {
          headers.set(k, String(v));
        }
      }

      const webReq = new Request(fullUrl, {
        method: req.method,
        headers,
        body: req.method !== "GET" && req.method !== "HEAD" ? bodyBuffer : undefined
      });

      const webRes = await worker.fetch(webReq, env);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") {
          const existing = res.getHeader("Set-Cookie");
          res.setHeader("Set-Cookie", existing ? [].concat(existing, value) : [value]);
        } else {
          res.setHeader(key, value);
        }
      });
      const arrayBuf = await webRes.arrayBuffer();
      res.end(Buffer.from(arrayBuf));
    } catch (err) {
      console.error("Server error:", err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Local server error" }));
    }
  });

  server.listen(port, () => {
    console.log(`\n  Red Hat CBT Portal running locally!`);
    console.log(`  URL:        http://localhost:${port}`);
    console.log(`  Database:   ${DEFAULT_DB_PATH}`);
    console.log(`  Teacher ID: ${env.TEACHER_ID}`);
    console.log(`  Password:   ${env.TEACHER_PASSWORD || "RedHat@124 (default)"}\n`);
  });
}

// Run HTTP server only when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer();
}
