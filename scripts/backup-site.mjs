import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { acquireDataLock } from '../lib/runtime-lock.mjs';
import { openPortfolio } from '../lib/database.mjs';
import { createStorage } from '../lib/storage.mjs';
import { exportBackup } from '../lib/backup.mjs';
import { fileChecksum } from '../lib/offsite-backup.mjs';

// Run with the site's writer stopped. Independent of daily retention, so a
// manual export never rotates the last known recovery point.
export async function backupSite(dataDir, destination) {
  if (!(await lstat(path.join(dataDir,'portfolio.sqlite'))).isFile()) throw Error('未找到站点数据库');
  const release=acquireDataLock(dataDir);
  const name='manual-'+Date.now()+'-'+randomUUID()+'.tar.gz';
  const archive=path.join(destination,name), partial=archive+'.part';
  let db;
  try {
    await mkdir(destination,{recursive:true,mode:0o700});
    db=openPortfolio(dataDir);
    const storage=await createStorage(dataDir,db);
    const stream=createWriteStream(partial,{flags:'wx',mode:0o600});
    stream.set=stream.attachment=()=>stream;
    const done=finished(stream);
    done.catch(()=>{});
    try {
      await exportBackup(dataDir,db.load(),stream,storage);
      await done;
    } catch(error) {
      stream.destroy();
      await done.catch(()=>{});
      throw error;
    }
    const sha256=await fileChecksum(partial);
    await writeFile(archive+'.sha256',sha256+'  '+name+'\n',{flag:'wx',mode:0o600});
    await rename(partial,archive);
    return {name,sha256};
  } finally {
    await unlink(partial).catch(()=>{});
    db?.close();
    release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const {name,sha256}=await backupSite(process.env.DATA_DIR,process.env.BACKUP_DIR);
    console.log('完整备份文件 '+name+'\nSHA-256 '+sha256);
  } catch {
    console.error('备份未完成，请检查数据目录、存储连接、可用空间和文件权限。');
    process.exitCode=1;
  }
}
