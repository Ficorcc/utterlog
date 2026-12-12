import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { restoreDatabase } from '../backup/restore-database';
import { stageRestoreFiles } from '../backup/restore-files';
import { crc32, extractBackupZip, readBackupZipEntries } from '../backup/zip-safety';
import { dirSize, shouldIncludeUploads } from '../backup/uploads-inclusion';
import { config } from '../config';
import { sql } from '../db/client';
import { nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import { publicStorageUrl, putStorageObject, storageSettings } from '../media/storage';

const backupDir = process.env.BACKUP_DIR || 'backups';
const backupLock = 'utterlog:backup';

async function withBackupLock<T>(run: () => Promise<T>): Promise<T> {
  const connection = await sql.reserve();
  try {
    const [{ locked }] = await connection<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext(${backupLock})) as locked`;
    if (!locked) throw new BackupServiceError(409, 'BACKUP_BUSY', '已有备份任务正在运行');
    try {
      return await run();
    } finally {
      await connection`select pg_advisory_unlock(hashtext(${backupLock}))`.catch((error) => {
        console.error('Failed to release backup advisory lock:', error);
      });
    }
  } finally {
    connection.release();
  }
}

async function backupTimestamp(date = new Date()) {
  const timeZone = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(date);
    const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}${get('month')}${get('day')}-${get('hour')}${get('minute')}${get('second')}`;
  } catch {
    return date.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  }
}

async function runCommand(cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PGPASSWORD: config.dbPassword } });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function safeBackupPath(filename?: string) {
  if (!filename) return '';
  const clean = basename(filename);
  if (!clean || clean !== filename || !clean.endsWith('.zip')) return '';
  return join(backupDir, clean);
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function fileCount(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (stat.isFile()) return 1;
  if (!stat.isDirectory()) return 0;
  return readdirSync(path).reduce((sum, name) => sum + fileCount(join(path, name)), 0);
}

function dosDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = Math.max(1, date.getDate());
  const month = date.getMonth() + 1;
  const year = Math.max(1980, date.getFullYear()) - 1980;
  return { time, date: (year << 9) | (month << 5) | day };
}

function collectZipFiles(root: string, prefix: string, files: { name: string; data: Buffer }[]) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    const zipName = `${prefix}/${entry.name}`.replaceAll('\\', '/');
    if (entry.isDirectory()) collectZipFiles(full, zipName, files);
    else if (entry.isFile()) files.push({ name: zipName, data: readFileSync(full) });
  }
}

function buildZip(files: { name: string; data: Buffer }[]) {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const stamp = dosDateTime();
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // Names are UTF-8.
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, file.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.data.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + file.data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function backupDestinationValue(value: string): 'local' | 's3' | 'r2' {
  return value === 's3' || value === 'r2' ? value : 'local';
}

async function configuredBackupDestination() {
  return backupDestinationValue((await optionValue('backup_destination', 'local')).trim().toLowerCase());
}

async function createBackupArchive(options: { includeUploads?: boolean } = {}) {
  const includeUploads = options.includeUploads !== false;
  mkdirSync(backupDir, { recursive: true });
  const ts = await backupTimestamp();
  const filename = `utterlog-backup-${ts}.zip`;
  const dbDumpPath = join(backupDir, `db-${ts}.sql`);
  // PG_DUMP_BIN 可以指定另一个 pg_dump —— 宿主机的客户端比数据库服务端旧时，
  // 指向一个版本匹配的二进制就行（PG19 客户端在 /usr/lib/postgresql/19/bin/）。
  const dump = await runCommand([
    process.env.PG_DUMP_BIN || 'pg_dump',
    '-h', config.dbHost,
    '-p', String(config.dbPort),
    '-U', config.dbUser,
    '-d', config.dbName,
    '--encoding=UTF8',
    '--no-owner',
    '--no-acl',
    '-f', dbDumpPath,
  ]);
  if (dump.code !== 0) {
    rmSync(dbDumpPath, { force: true });
    const detail = (dump.stderr || '').trim();
    // pg_dump 拒绝给比自己新的服务端做备份，这句英文报错不说该怎么修。
    if (/server version mismatch/i.test(detail)) {
      const versions = /server version: ([^;]+); pg_dump version: ([^;\n]+)/.exec(detail);
      throw new Error(
        `pg_dump 版本比数据库旧，导不出来：服务端 ${versions?.[1]?.trim() || '未知'}，`
        + `客户端 ${versions?.[2]?.trim() || '未知'}。请在服务器上装与服务端同大版本的客户端`
        + `（apt.postgresql.org 的 postgresql-client-<大版本>），`
        + '或用 PG_DUMP_BIN 指向一个版本匹配的 pg_dump。',
      );
    }
    throw new Error(detail || '数据库导出失败');
  }
  const files: { name: string; data: Buffer }[] = [{ name: 'database.sql', data: readFileSync(dbDumpPath) }];
  if (includeUploads) collectZipFiles(config.uploadDir, 'uploads', files);
  collectZipFiles(config.contentDir, 'content', files);
  const zipPath = join(backupDir, filename);
  writeFileSync(zipPath, buildZip(files));
  rmSync(dbDumpPath, { force: true });
  const stat = statSync(zipPath);
  return {
    filename,
    path: zipPath,
    size: stat.size,
    url: `${config.appUrl.replace(/\/$/, '')}/api/v1/backup/download/${encodeURIComponent(filename)}`,
    created: ts,
  };
}

async function syncBackupToCloud(backup: Awaited<ReturnType<typeof createBackupArchive>>, destination: 's3' | 'r2') {
  const baseSettings = await storageSettings();
  const settings = { ...baseSettings, driver: destination };
  const objectKey = `backups/${backup.filename}`;
  await putStorageObject(settings, objectKey, readFileSync(backup.path), 'application/zip');
  return {
    driver: destination,
    key: objectKey,
    url: publicStorageUrl(settings, objectKey),
  };
}

async function createConfiguredBackup() {
  return withBackupLock(async () => {
    const destination = await configuredBackupDestination();
    // 附件（uploads）要不要打进备份，取决于**附件本身存在哪**，而不是备份传到哪。
    //
    // 以前是按「备份目的地」判断的：备份传到云端就不带附件。但附件是存在服务器
    // 本地磁盘上的（UPLOAD_DIR），数据库里每条媒体记录都指向 /uploads/... ——
    // 这份备份一旦恢复到别处（或磁盘丢了），文章、评论都回来了，图片却一张都
    // 没有，而且**没有任何报错**：数据库正常、页面正常，只是图全 404。
    //
    // 所以判据改成「本地磁盘上有没有附件」：有就一定要打进备份（备份传到哪
    // 不影响），没有说明附件在 S3/R2 上，本来就不在磁盘里，也没什么可打的。
    const uploadsOnDisk = shouldIncludeUploads(config.uploadDir);
    const backup = await createBackupArchive({ includeUploads: uploadsOnDisk });
    if (destination === 's3' || destination === 'r2') {
      const cloud = await syncBackupToCloud(backup, destination);
      return { ...backup, destination, cloud, uploads_included: uploadsOnDisk };
    }
    return { ...backup, destination, uploads_included: uploadsOnDisk };
  });
}

let backupSchedulerStarted = false;
let backupJobRunning = false;

function cleanupOldBackups(keep: number) {
  if (!Number.isFinite(keep) || keep <= 0 || !existsSync(backupDir)) return 0;
  const backups = readdirSync(backupDir)
    .filter((name) => name.endsWith('.zip'))
    .map((name) => ({ name, path: join(backupDir, name), mtime: statSync(join(backupDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const stale = backups.slice(keep);
  for (const item of stale) rmSync(item.path, { force: true });
  return stale.length;
}

async function backupKeepLimit() {
  const value = Number(await optionValue('backup_keep', '10'));
  return Number.isFinite(value) && value >= 0 ? value : 10;
}

async function runScheduledBackup() {
  if (backupJobRunning) return;
  const schedule = (await optionValue('backup_schedule', 'off')).trim().toLowerCase();
  if (!['daily', 'weekly', 'monthly'].includes(schedule)) return;
  const interval = schedule === 'daily' ? 86400 : schedule === 'weekly' ? 7 * 86400 : 30 * 86400;
  const now = nowUnix();
  const last = Number(await optionValue('backup_last_run_at', '0')) || 0;
  if (last > 0 && now - last < interval) return;

  backupJobRunning = true;
  try {
    const backup = await createConfiguredBackup();
    const keep = await backupKeepLimit();
    const deleted = cleanupOldBackups(keep);
    await Promise.all([
      saveOption('backup_last_run_at', String(now)),
      saveOption('backup_last_status', `ok: ${backup.filename}, destination=${backup.destination}, deleted=${deleted}`),
    ]);
    console.log(`[backup-scheduler] created=${backup.filename} destination=${backup.destination} deleted=${deleted}`);
  } catch (err) {
    if (err instanceof BackupServiceError && err.code === 'BACKUP_BUSY') return;
    const message = err instanceof Error ? err.message : 'backup failed';
    await saveOption('backup_last_status', `error: ${message.slice(0, 240)}`).catch(() => {});
    console.error('[backup-scheduler] error', err);
  } finally {
    backupJobRunning = false;
  }
}

function startBackupScheduler() {
  if (backupSchedulerStarted) return;
  backupSchedulerStarted = true;
  const run = () => runScheduledBackup().catch((err) => console.error('[backup-scheduler] error', err));
  setTimeout(run, 5 * 60_000).unref();
  setInterval(run, 60 * 60_000).unref();
}

export { createConfiguredBackup, formatBytes, backupDir, cleanupOldBackups, backupKeepLimit, startBackupScheduler };

export class BackupServiceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function backupStatsPayload() {
  mkdirSync(backupDir, { recursive: true });
  const dbSize = await one<{ size: string }>(`select pg_size_pretty(pg_database_size($1)) as size`, [config.dbName]).catch(() => null);
  const backups = readdirSync(backupDir).filter((name) => name.endsWith('.zip'));
  const uploadsBytes = dirSize(config.uploadDir);
  const contentBytes = dirSize(config.contentDir);
  // 附件存哪：local = 磁盘上（备份必须带上）；s3 / r2 = 对象存储里（不必重复打包）
  const media = await storageSettings().catch(() => null);
  // 权威判据：和创建备份用的是同一个函数。后台那行「备份包含」要按它显示，
  // 不能按 media_driver —— 站点可以在磁盘上传的同时把部分目录指到云端，
  // 两个判据会给出相反的结论，那就等于没有依据。
  const uploadsIncluded = shouldIncludeUploads(config.uploadDir);
  return { db_size: dbSize?.size || '', uploads_size: formatBytes(uploadsBytes), uploads_bytes: uploadsBytes,
    content_size: formatBytes(contentBytes), content_bytes: contentBytes, backup_count: backups.length,
    media_driver: media?.driver || 'local', uploads_included: uploadsIncluded };
}

export async function backupListPayload() {
  mkdirSync(backupDir, { recursive: true });
  const timeZone = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  const formatTime = (date: Date) => {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      }).formatToParts(date);
      const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
      return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
    } catch {
      return date.toISOString().replace('T', ' ').slice(0, 19);
    }
  };
  return readdirSync(backupDir).filter((name) => name.endsWith('.zip')).map((name) => {
    const path = join(backupDir, name);
    const stat = statSync(path);
    return { filename: name, size: stat.size, created: formatTime(stat.mtime),
      url: `${config.appUrl.replace(/\/$/, '')}/api/v1/backup/download/${encodeURIComponent(name)}` };
  }).sort((a, b) => b.created.localeCompare(a.created));
}

export async function createBackupPayload() {
  try {
    const backup = await createConfiguredBackup();
    const keep = await backupKeepLimit();
    const deleted = cleanupOldBackups(keep);
    await saveOption('backup_last_status', `ok: ${backup.filename}, destination=${backup.destination}, deleted=${deleted}`);
    return { ...backup, deleted_old_backups: deleted };
  } catch (error) {
    if (error instanceof BackupServiceError) throw error;
    throw new BackupServiceError(500, 'DUMP_ERROR', error instanceof Error ? error.message : '数据库导出失败');
  }
}

export function importBackupFile(uploaded: File) {
  return withBackupLock(() => restoreBackup(uploaded));
}

async function restoreBackup(uploaded: File) {
  let workDir: string | undefined;
  try {
    let zip: ReturnType<typeof readBackupZipEntries>;
    try {
      zip = readBackupZipEntries(Buffer.from(await uploaded.arrayBuffer()));
    } catch (error) {
      throw new BackupServiceError(400, 'ZIP_UNSAFE', error instanceof Error ? error.message : '备份文件不安全');
    }
    await mkdir(backupDir, { recursive: true });
    workDir = await mkdtemp(join(backupDir, '.import-'));
    try {
      await extractBackupZip(zip, workDir);
    } catch (error) {
      throw new BackupServiceError(400, 'ZIP_ERROR', error instanceof Error ? error.message : '无效的备份文件');
    }

    const entries = zip.map(({ name }) => name);
    let dump: string | undefined;
    if (entries.includes('database.sql')) {
      dump = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(join(workDir, 'database.sql')));
    }
    const files = await stageRestoreFiles(workDir, entries);
    let publishedTransaction: string | undefined;
    let emptiedTables: string[] = [];
    try {
      if (dump === undefined) {
        files.publish();
      } else {
        await sql.begin(async (tx) => {
          const outcome = await restoreDatabase(tx, dump);
          emptiedTables = outcome.emptied;
          const [{ id }] = await tx<{ id: string }[]>`select pg_current_xact_id()::text as id`;
          files.publish();
          publishedTransaction = id;
        });
      }
    } catch (error) {
      const transactionId = publishedTransaction;
      if (transactionId) {
        // A dropped connection can hide the result of COMMIT from the client.
        const outcome = await sql<{ status: string | null }[]>`
          select pg_xact_status(${transactionId}::xid8) as status`.catch(() => []);
        const status = outcome[0]?.status;
        if (status === 'committed') {
          await files.cleanup();
          return { restored: true, db_restored: true, files: entries.length, emptied_tables: emptiedTables };
        }
        if (status !== 'aborted') {
          console.error('Backup restore commit result unknown:', transactionId, files.workDirs, error);
          throw new BackupServiceError(500, 'RESTORE_OUTCOME_UNKNOWN', '无法确认数据库是否已提交。请保留恢复暂存目录并查看服务日志');
        }
      }
      try { files.rollback(); }
      catch (rollbackError) {
        console.error('Backup restore rollback failed:', rollbackError);
        throw new BackupServiceError(500, 'RESTORE_ERROR', (rollbackError as Error).message);
      }
      await files.cleanup();
      throw error;
    }
    await files.cleanup();
    // emptied_tables：备份里没有、恢复时被一起清空的表。如实报出来 —— 恢复
    // 就是「回到备份时点」，这些表不再保留恢复前的新数据，但要知道清了什么。
    if (emptiedTables.length) {
      console.log('Backup restore emptied tables absent from the backup:', emptiedTables.join(', '));
    }
    return { restored: true, db_restored: dump !== undefined, files: entries.length, emptied_tables: emptiedTables };
  } catch (error) {
    if (error instanceof BackupServiceError) throw error;
    console.error('Backup restore failed:', error);
    throw new BackupServiceError(500, 'RESTORE_ERROR', '恢复备份失败，请查看服务日志');
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function backupDownloadResponse(filename: string) {
  const path = safeBackupPath(filename);
  if (!path || !existsSync(path)) throw new BackupServiceError(404, 'NOT_FOUND', '备份文件不存在');
  return new Response(Bun.file(path), { headers: {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${basename(path)}"`,
  } });
}

export async function deleteBackupFile(filename: string) {
  const path = safeBackupPath(filename);
  if (!path) throw new BackupServiceError(400, 'BAD_REQUEST', '无效的文件名');
  await rm(path, { force: true }).catch(() => {});
}
