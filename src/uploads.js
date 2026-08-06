// 图片上传模块目前由 ENABLE_POST_IMAGES 开关关闭，但保留供以后接入图库或对象存储。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// 每种格式同时声明扩展名、允许的 MIME 和真实文件头判断，防止只改后缀伪装图片。
const formats = [
  { ext: '.jpg', mime: ['image/jpeg'], matches: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: '.png', mime: ['image/png'], matches: b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) },
  { ext: '.gif', mime: ['image/gif'], matches: b => b.length >= 6 && ['GIF87a','GIF89a'].includes(b.subarray(0, 6).toString()) },
  { ext: '.webp', mime: ['image/webp'], matches: b => b.length >= 12 && b.subarray(0,4).toString()==='RIFF' && b.subarray(8,12).toString()==='WEBP' }
];

// 检查单个上传文件并返回可信格式。
function detectImage(file) {
  const format = formats.find(item => item.matches(file.buffer));
  if (!format || !format.mime.includes(file.mimetype)) throw new Error(`“${file.originalname}”不是有效的 JPEG、PNG、WebP 或 GIF 图片`);
  return format;
}

// 把验证后的图片以随机 UUID 文件名写入磁盘，并记录到 post_images 表。
// 中途失败时会删除本轮已经写入的文件和记录，避免留下残缺数据。
function savePostImages(db, uploadDir, postId, files = []) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const saved = [];
  try {
    for (const file of files) {
      const format = detectImage(file);
      const filename = `${crypto.randomUUID()}${format.ext}`;
      fs.writeFileSync(path.join(uploadDir, filename), file.buffer, { flag: 'wx' });
      db.prepare('INSERT INTO post_images(post_id,filename,original_name) VALUES(?,?,?)').run(postId, filename, String(file.originalname).slice(0, 200));
      saved.push(filename);
    }
  } catch (error) {
    for (const filename of saved) fs.rmSync(path.join(uploadDir, filename), { force: true });
    db.prepare(`DELETE FROM post_images WHERE filename IN (${saved.map(() => '?').join(',') || "''"})`).run(...saved);
    throw error;
  }
}

// 删除图片前再次限制文件名格式，避免路径穿越删除任意文件。
function removeImageFile(uploadDir, filename) {
  if (/^[0-9a-f-]+\.(jpg|png|gif|webp)$/.test(filename)) fs.rmSync(path.join(uploadDir, filename), { force: true });
}

module.exports = { savePostImages, removeImageFile };
