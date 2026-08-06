// 密码安全模块：集中处理哈希、验证和密码格式规则。
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

// 为每个密码生成随机盐，再使用 scrypt 得到不可逆哈希；数据库不会保存明文密码。
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

// 登录时用同样方式计算哈希，再用 timingSafeEqual 防止时序侧信道。
async function verifyPassword(password, stored) {
  const [algorithm, salt, hash] = String(stored).split('$');
  if (algorithm !== 'scrypt' || !salt || !hash) return false;
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}

// 普通成员密码规则。【可修改规则时】页面提示和自动化测试也要同步更新。
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 10) return '密码至少需要 10 个字符';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return '密码必须同时包含字母和数字';
  return null;
}

// 管理员密码规则：当前按需求固定为 6 位半角数字。
function validateAdminPassword(password) {
  if (typeof password !== 'string' || !/^\d{6}$/.test(password)) return '管理员密码必须是恰好 6 位数字';
  return null;
}

module.exports = { hashPassword, verifyPassword, validatePassword, validateAdminPassword };
