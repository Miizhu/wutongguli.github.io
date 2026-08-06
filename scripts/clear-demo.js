// 清除演示数据脚本：只删除 is_demo=1 的帖子，不影响真实内容。
const { openDatabase } = require('../src/db');
const db = openDatabase();
// 评论和点赞通过数据库外键级联删除。
const result = db.prepare('DELETE FROM posts WHERE is_demo=1').run();
console.log(`已清除 ${result.changes} 篇演示帖子（关联评论与点赞一并清除）。`);
db.close();
