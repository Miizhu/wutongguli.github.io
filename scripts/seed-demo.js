// 演示数据脚本：为三个预置板块各加入一篇容易识别的帖子。
const { openDatabase } = require('../src/db');
const db = openDatabase();
// 演示帖子需要一个真实管理员作为作者，因此必须先初始化管理员。
const admin = db.prepare("SELECT id FROM users WHERE role IN ('developer','admin') ORDER BY CASE role WHEN 'developer' THEN 0 ELSE 1 END,id LIMIT 1").get();
if (!admin) { console.error('请先运行管理员初始化。'); process.exitCode = 1; db.close(); }
else {
  // 【可修改】可调整演示标题和正文；保留“【演示】”前缀便于识别。
  const items = [
    ['announcements','【演示】梧桐故里社区使用说明','这是演示公告，用于检查公告板块的展示效果。管理员可在内容管理中删除，或运行清除演示数据命令。'],
    ['discussion','【演示】分享一件最近的校园小事','这是演示讨论帖。登录成员可以在这里测试评论和点赞功能。'],
    ['alumni','【演示】前辈故事：从校园走向远方','这是演示风采内容，用于呈现前辈故事板块的排版效果。']
  ];
  // transaction 保证三篇帖子一起成功；is_demo=1 让清理脚本能准确找到它们。
  const insert = db.prepare('INSERT INTO posts(board_id,author_id,title,body,is_demo) SELECT id,?,?,?,1 FROM boards WHERE slug=?');
  const run = db.transaction(() => items.forEach(([slug,title,body]) => insert.run(admin.id,title,body,slug)));
  run(); console.log('已加入 3 篇带有【演示】标记的内容。'); db.close();
}
