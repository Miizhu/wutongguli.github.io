// 初始化最高权限开发者账号，由 `npm run init-developer` 调用。
const { openDatabase } = require('../src/db');
const { hashPassword } = require('../src/security');

(async () => {
  const memberNo = process.env.DEVELOPER_MEMBER_NO || 'developer';
  const displayName = process.env.DEVELOPER_DISPLAY_NAME || '网站开发者';
  const password = process.env.DEVELOPER_PASSWORD;

  if (!password) throw new Error('请先设置环境变量 DEVELOPER_PASSWORD，再运行 npm run init-developer');
  if (password.length < 16) throw new Error('开发者密码至少需要 16 个字符');
  const db = openDatabase();
  try {
    if (db.prepare('SELECT 1 FROM users WHERE member_no=? COLLATE NOCASE').get(memberNo)) {
      throw new Error(`成员编号 ${memberNo} 已存在，未做任何修改`);
    }
    db.prepare("INSERT INTO users(member_no,display_name,password_hash,role,must_change_password) VALUES(?,?,?,'developer',0)")
      .run(memberNo, displayName, await hashPassword(password));
    console.log(`开发者 ${memberNo} 已创建。`);
  } finally {
    db.close();
  }
})().catch(err => { console.error(`初始化失败：${err.message}`); process.exitCode = 1; });
