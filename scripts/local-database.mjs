import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { open, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const { Client, Pool } = pg;
export const LOCAL_DB_HOST = '127.0.0.1';
export const LOCAL_DB_PORT = 55439;
const WORK_ID = /^[a-f0-9]{32}$/;
const DATABASE_NAME = /^hibiki_work_[a-f0-9]{32}$/;

export function localPaths(env = process.env) {
  if (!env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is required for local development');
  const root = join(env.LOCALAPPDATA, 'Hibiki', 'local-dev');
  return {
    root,
    database: join(root, 'database'),
    snapshots: join(root, 'snapshots'),
    working: join(root, 'working'),
    staging: join(root, 'staging'),
    state: join(root, 'state.json'),
    lock: join(root, 'operation.lock')
  };
}

export function postgresBin(env = process.env) {
  const directory = env.HIBIKI_PG_BIN ||
    join(env.LOCALAPPDATA || '', 'Programs', 'PostgreSQL', '18.7-edb-binaries', 'pgsql', 'bin');
  return name => join(directory, name + '.exe');
}

function run(binary, args, { env = process.env, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error(`Unable to start ${binary.split(/[\\/]/).pop()}`)));
    child.once('close', code => {
      if (code === 0 || allowFailure) resolve(code);
      else reject(new Error(`${binary.split(/[\\/]/).pop()} failed with exit code ${code}`));
    });
  });
}

export async function ensureLocalPostgres(paths = localPaths(), env = process.env) {
  await mkdir(paths.root, { recursive: true });
  await mkdir(paths.database, { recursive: true });
  const bin = postgresBin(env);
  const versionFile = join(paths.database, 'PG_VERSION');
  try {
    await readFile(versionFile, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const contents = await readdir(paths.database);
    if (contents.length) throw new Error('Local PostgreSQL data directory is incomplete; inspect it before retrying');
    await run(bin('initdb'), [
      '--username=hibiki_local',
      '--encoding=UTF8',
      '--auth-local=trust',
      '--auth-host=trust',
      '--no-instructions',
      '--pgdata', paths.database
    ]);
    await writeFile(join(paths.database, 'postgresql.conf'),
      "\nlisten_addresses = '127.0.0.1'\nport = " + LOCAL_DB_PORT + '\n',
      { flag: 'a' });
  }

  const status = await run(bin('pg_ctl'), ['--pgdata', paths.database, 'status'], { allowFailure: true });
  if (status !== 0) {
    await run(bin('pg_ctl'), [
      '--pgdata', paths.database,
      '--log', join(paths.root, 'postgres.log'),
      '--options', `-h ${LOCAL_DB_HOST} -p ${LOCAL_DB_PORT}`,
      '--wait', 'start'
    ]);
  }

  const client = new Client({
    host: LOCAL_DB_HOST, port: LOCAL_DB_PORT, database: 'postgres', user: 'hibiki_local',
    connectionTimeoutMillis: 5000, application_name: 'hibiki-local-check'
  });
  try {
    await client.connect();
    const { rows: [settings] } = await client.query(
      "SELECT current_database() AS database, current_user AS role, current_setting('listen_addresses') AS listen_addresses, current_setting('port') AS port"
    );
    if (settings.database !== 'postgres' || settings.role !== 'hibiki_local' ||
        settings.listen_addresses !== LOCAL_DB_HOST || Number(settings.port) !== LOCAL_DB_PORT)
      throw new Error('Local PostgreSQL identity or loopback binding is not verified');
  } finally {
    await client.end();
  }
  return { bin, host: LOCAL_DB_HOST, port: LOCAL_DB_PORT };
}

export function createLocalPool(databaseName) {
  if (!DATABASE_NAME.test(databaseName)) throw new Error('Invalid local database name');
  return new Pool({
    host: LOCAL_DB_HOST, port: LOCAL_DB_PORT, database: databaseName, user: 'hibiki_local',
    max: 5, connectionTimeoutMillis: 5000, application_name: 'hibiki-dev-local'
  });
}

export function createSqlTag(pool) {
  const execute = (query, values) => pool.query(query, values).then(result => result.rows);
  const sql = (parts, ...values) => {
    const query = parts.reduce((text, part, index) => text + (index ? '$' + index : '') + part, '');
    return { query, values, then(resolve, reject) { return execute(query, values).then(resolve, reject); } };
  };
  sql.query = execute;
  sql.transaction = async queries => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (const query of queries) results.push((await client.query(query.query, query.values)).rows);
      await client.query('COMMIT');
      return results;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  return sql;
}

export function databaseName(workId) {
  if (!WORK_ID.test(workId)) throw new Error('Invalid local working ID');
  return 'hibiki_work_' + workId;
}

export function newWorkId() {
  return randomUUID().replaceAll('-', '');
}

export async function createDatabase(name) {
  if (!DATABASE_NAME.test(name)) throw new Error('Invalid local database name');
  const client = new Client({
    host: LOCAL_DB_HOST, port: LOCAL_DB_PORT, database: 'postgres', user: 'hibiki_local',
    connectionTimeoutMillis: 5000, application_name: 'hibiki-local-admin'
  });
  try {
    await client.connect();
    await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
}

export async function dropDatabase(name, { missingOk = true } = {}) {
  if (!DATABASE_NAME.test(name)) throw new Error('Invalid local database name');
  const client = new Client({
    host: LOCAL_DB_HOST, port: LOCAL_DB_PORT, database: 'postgres', user: 'hibiki_local',
    connectionTimeoutMillis: 5000, application_name: 'hibiki-local-admin'
  });
  try {
    await client.connect();
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name]);
    if (!rows.length) {
      if (missingOk) return;
      throw new Error('Local database does not exist');
    }
    await client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

export async function restoreDatabase(dumpPath, name, env = process.env) {
  const bin = postgresBin(env);
  await createDatabase(name);
  await run(bin('pg_restore'), [
    '--exit-on-error', '--no-owner', '--no-acl', '--dbname', name, dumpPath
  ], {
    env: {
      ...process.env,
      PGHOST: LOCAL_DB_HOST,
      PGPORT: String(LOCAL_DB_PORT),
      PGUSER: 'hibiki_local',
      PGAPPNAME: 'hibiki-local-restore'
    }
  });
}

export async function readDatabaseManifest(name) {
  if (!DATABASE_NAME.test(name)) throw new Error('Invalid local database name');
  const client = new Client({
    host: LOCAL_DB_HOST, port: LOCAL_DB_PORT, database: name, user: 'hibiki_local',
    connectionTimeoutMillis: 5000, application_name: 'hibiki-local-verify'
  });
  try {
    await client.connect();
    await client.query("SET TIME ZONE 'UTC'");
    const episodes = await client.query('SELECT to_jsonb(e) AS row FROM episodes e ORDER BY id');
    const jobs = await client.query('SELECT to_jsonb(j) AS row FROM render_jobs j ORDER BY id');
    return { episodes: episodes.rows.map(row => row.row), jobs: jobs.rows.map(row => row.row) };
  } finally {
    await client.end();
  }
}

export async function readLocalState(paths = localPaths()) {
  let state;
  try {
    state = JSON.parse(await readFile(paths.state, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Local state is invalid; inspect it before continuing');
  }
  if (state?.version !== 1 || !WORK_ID.test(state.snapshotId) || !WORK_ID.test(state.workingId))
    throw new Error('Local state is invalid; inspect it before continuing');
  return state;
}

export async function writeLocalState(paths, state) {
  const temporary = paths.state + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
  try {
    await rename(temporary, paths.state);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function acquireLocalLock(paths, operation) {
  await mkdir(paths.root, { recursive: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(paths.lock, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, operation, token }) + '\n');
      return async () => {
        await handle.close();
        try {
          const current = JSON.parse(await readFile(paths.lock, 'utf8'));
          if (current.token === token) await rm(paths.lock, { force: true });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let existing;
      try {
        existing = JSON.parse(await readFile(paths.lock, 'utf8'));
      } catch {
        throw new Error('A local operation is already in progress; inspect operation.lock before retrying');
      }
      if (!Number.isInteger(existing.pid) || existing.pid === process.pid)
        throw new Error('A local operation is already in progress');
      try {
        process.kill(existing.pid, 0);
        throw new Error('A local operation is already in progress');
      } catch (probeError) {
        if (probeError.code !== 'ESRCH') throw probeError;
      }
      await rm(paths.lock, { force: true });
    }
  }
  throw new Error('Unable to acquire the local operation lock');
}
