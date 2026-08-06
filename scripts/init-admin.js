// 首次管理员初始化脚本，由 `npm run init-admin` 调用。
const { openDatabase } = require('../src/db');
const { hashPassword, validateAdminPassword } = require('../src/security');

(async () => {
  // 从环境变量读取编号、姓名和密码，避免把密码写进代码或命令历史。
  const memberNo = process.env.ADMIN_MEMBER_NO || 'admin';
  const displayName = process.env.ADMIN_DISPLAY_NAME || '社区管理员';
  const password = process.env.ADMIN_PASSWORD;
  // 缺少密码或格式不正确时立即停止，不会写入任何账号。
  if (!password) throw new Error('请先设置环境变量 ADMIN_PASSWORD（不要把密码写入命令或文件），再运行 npm run init-admin');
  const error = validateAdminPassword(password);
  if (error) throw new Error(error);
  // 检查编号唯一后写入管理员；must_change_password=1 强制首次登录改密。
  const db = openDatabase();
  if (db.prepare('SELECT 1 FROM users WHERE member_no=? COLLATE NOCASE').get(memberNo)) throw new Error(`成员编号 ${memberNo} 已存在，未做任何修改`);
  db.prepare("INSERT INTO users(member_no,display_name,password_hash,role,must_change_password) VALUES(?,?,?,'developer',0)").run(memberNo, displayName, await hashPassword(password));
  console.log(`开发者 ${memberNo} 已创建。`);
  db.close();
// 集中显示清楚的中文错误，并用非零退出码告诉 PowerShell 操作失败。
})().catch(err => { console.error(`初始化失败：${err.message}`); process.exitCode = 1; });
