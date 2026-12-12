import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 目录占用的字节数（递归）。
 *
 * 目录不存在算 0，单个文件算它自己的大小，其余类型（软链、管道等）算 0。
 */
export function dirSize(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  return readdirSync(path).reduce((sum, name) => sum + dirSize(join(path, name)), 0);
}

/**
 * 附件要不要打进备份。
 *
 * 判据是「**附件本身存在哪**」，不是「备份自己传到哪」。
 *
 * 以前按备份目的地判断：备份传到 S3/R2 就不带 uploads。但附件本来就存在
 * 服务器本地磁盘上（数据库里每条媒体记录都指向 /uploads/...），这份备份
 * 一旦恢复到别处、或者磁盘出问题，文章和评论都回来了，图片却一张都没有，
 * 而且**没有任何报错**：数据库正常、页面正常，只是图全 404。
 *
 * 所以只要本地磁盘上还有附件，就必须打进备份 —— 备份传到云端也不例外。
 * 本地磁盘上什么都没有，说明附件在对象存储里，本来就不在磁盘里，没什么可打的。
 */
export function shouldIncludeUploads(uploadDir: string): boolean {
  return dirSize(uploadDir) > 0;
}
