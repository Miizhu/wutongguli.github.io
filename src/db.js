// 数据库模块：负责创建 SQLite 文件、建立数据表和预置三个板块。
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

// 【可修改】默认数据库位置由 DATABASE_PATH 控制；不要直接修改生产数据库文件。
function openDatabase(filename = process.env.DATABASE_PATH || './data/community.db') {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  const db = new Database(filename);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  // 建表语句只会创建不存在的表，不会清空已有数据。
  // REFERENCES 表示表之间的归属关系，ON DELETE CASCADE 表示删除帖子时自动删除其子数据。
  db.exec(`
    -- 成员表：保存编号、显示名、密码哈希、角色和账号状态。
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'unverified' CHECK(role IN ('developer','admin','agent','organization_member','verified_member','alumni','unverified')),
      display_label TEXT,
      parent_user_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
      must_change_password INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- 板块表：slug 用于网址，name 是页面显示名称。
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    -- 帖子表：通过 board_id 和 author_id 关联板块与作者。
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL REFERENCES boards(id),
      author_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('pending','published')),
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- 评论表：pending 表示公告评论待审核，published 表示公开。
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('pending','published')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- 点赞表使用复合主键，保证同一个成员对同一帖子最多一条记录。
    CREATE TABLE IF NOT EXISTS likes (
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(post_id, user_id)
    );
    -- 图片表为以后启用图片功能预留，只保存随机文件名和归属。
    CREATE TABLE IF NOT EXISTS post_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      filename TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- 公告阅读记录：每个账号打开公告后写入一条记录，用于计算未读数量。
    CREATE TABLE IF NOT EXISTS post_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, post_id)
    );
    -- 索引让按板块、时间查询帖子和评论更快。
    CREATE INDEX IF NOT EXISTS idx_posts_board_created ON posts(board_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_post_reads_user ON post_reads(user_id, post_id);
  `);
  // 兼容只有 member/admin 的旧版成员表。旧普通成员迁移为“组织成员”，旧管理员保留原角色。
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql || '';
  if (usersSql.includes("'member','admin'")) {
    db.pragma('foreign_keys = OFF');
    db.exec(`
      BEGIN;
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        member_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'unverified' CHECK(role IN ('developer','admin','agent','organization_member','verified_member','alumni','unverified')),
        display_label TEXT,
        parent_user_id INTEGER REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
        must_change_password INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO users_new(id,member_no,display_name,password_hash,role,status,must_change_password,created_at,updated_at)
        SELECT id,member_no,display_name,password_hash,CASE role WHEN 'member' THEN 'organization_member' WHEN 'admin' THEN 'developer' ELSE role END,status,must_change_password,created_at,updated_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      COMMIT;
    `);
    db.pragma('foreign_keys = ON');
  }
  // 兼容旧数据库：如果旧版 comments 没有 status 字段，就自动补上。
  const commentColumns = db.prepare('PRAGMA table_info(comments)').all();
  if (!commentColumns.some(column => column.name === 'status')) {
    db.exec("ALTER TABLE comments ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('pending','published'))");
  }
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some(column => column.name === 'display_label')) {
    db.exec('ALTER TABLE users ADD COLUMN display_label TEXT');
  }
  const postColumns = db.prepare('PRAGMA table_info(posts)').all();
  if (!postColumns.some(column => column.name === 'subtitle')) {
    db.exec("ALTER TABLE posts ADD COLUMN subtitle TEXT NOT NULL DEFAULT ''");
  }
  if (!postColumns.some(column => column.name === 'description')) {
    db.exec("ALTER TABLE posts ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  }
  if (!postColumns.some(column => column.name === 'status')) {
    db.exec("ALTER TABLE posts ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('pending','published'))");
  }
  // 首次运行时预置三个板块；INSERT OR IGNORE 避免重复创建。
  // 【可修改】第三个参数是板块简介，第四个参数是显示顺序。
  const insert = db.prepare('INSERT OR IGNORE INTO boards (slug,name,description,sort_order) VALUES (?,?,?,?)');
  insert.run('announcements', '公告通知', '校园与社区的重要消息', 1);
  insert.run('discussion', '讨论', '成员交流、经验分享与互助', 2);
  insert.run('alumni', '前辈风采展示', '记录优秀前辈的故事与风采', 3);
  return db;
}

module.exports = { openDatabase };
