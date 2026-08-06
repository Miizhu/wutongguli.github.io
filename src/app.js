// 本文件是网站核心：按“初始化 → 中间件 → 公共页面 → 登录 → 帖子 → 评论 → 后台”的顺序阅读。
// require(...) 用来引入已经安装的库或当前项目中的其他模块。
const express = require('express'); // Express：接收浏览器请求并返回页面。
const session = require('express-session');
const helmet = require('helmet');
const multer = require('multer');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { openDatabase } = require('./db');
const { hashPassword, verifyPassword, validatePassword, validateAdminPassword } = require('./security');
const { savePostImages, removeImageFile } = require('./uploads');

const ROLE_LABELS = {
  developer: '开发者', admin: '管理员', agent: '代理人', organization_member: '组织成员',
  verified_member: '官方认证成员', alumni: '校友', unverified: '未认证账号'
};
const ROLE_RANK = { unverified: 1, alumni: 2, organization_member: 3, verified_member: 3, agent: 4, admin: 5, developer: 6 };
const MANAGEMENT_ROLES = new Set(['developer', 'admin', 'agent']);

// 创建一套完整的网站应用。options 主要供自动化测试传入临时数据库和目录。
function createApp(options = {}) {
  // 第一组配置：数据库、图片开关、图片目录和上传限制。
  const db = options.db || openDatabase(options.databasePath);
  const postImagesEnabled = options.postImagesEnabled ?? process.env.ENABLE_POST_IMAGES === 'true';
  const uploadDir = path.resolve(options.uploadDir || process.env.UPLOAD_DIR || './data/uploads');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 6 } });
  // 创建 Express 应用，并指定 EJS 模板所在位置。
  const app = express();
  app.locals.db = db;
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  // 通用中间件会按书写顺序执行：安全响应头 → 表单解析 → 图片解析 → 静态文件。
  // 【可修改】100kb 是普通表单最大体积；图片有单独的 5MB 限制。
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => req.is('multipart/form-data') ? upload.any()(req, res, next) : next());
  app.use(express.static(path.join(__dirname, 'public')));
  fs.mkdirSync(uploadDir, { recursive: true });
  app.use('/uploads', express.static(uploadDir, { fallthrough: false, maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0 }));
  // 登录会话配置。Cookie 只允许浏览器发送，前端 JavaScript 无法读取。
  // 生产环境启用 secure，表示 Cookie 只能通过 HTTPS 传输。
  app.use(session({
    secret: options.sessionSecret || process.env.SESSION_SECRET || 'development-only-change-this-secret',
    resave: false, saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 3600 * 1000 }
  }));

  // 每次请求都读取当前用户，并把 user、提示消息和时间格式化工具交给页面模板。
  app.use((req, res, next) => {
    req.user = req.session.userId ? db.prepare('SELECT id,member_no,display_name,role,parent_user_id,status,must_change_password FROM users WHERE id=?').get(req.session.userId) : null;
    if (req.user?.status === 'disabled') { req.session.destroy(() => {}); req.user = null; }
    res.locals.user = req.user;
    res.locals.postImagesEnabled = postImagesEnabled;
    res.locals.roleLabels = ROLE_LABELS;
    res.locals.csrfToken = req.session.csrfToken ||= crypto.randomBytes(24).toString('hex');
    res.locals.message = req.session.message || null;
    delete req.session.message;
    res.locals.formatTime = value => value ? new Date(value.replace(' ', 'T') + 'Z').toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '';
    next();
  });

  // CSRF 校验防止其他网站冒用已登录身份提交表单。所有写操作都必须带正确令牌。
  app.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.body?._csrf !== req.session.csrfToken) return res.status(403).render('error', { title: '请求已失效', message: '安全校验失败，请返回刷新页面后重试。' });
    next();
  });

  // 以下是路由共用的小工具：临时提示、登录检查、管理员检查、文本清理和图片筛选。
  const flash = (req, type, text) => { req.session.message = { type, text }; };
  const requireLogin = (req, res, next) => {
    if (!req.user) { flash(req, 'error', '请先登录'); return res.redirect('/login'); }
    if (req.user.role !== 'developer' && req.user.must_change_password && req.path !== '/change-password' && req.path !== '/logout') return res.redirect('/change-password');
    next();
  };
  const requireAdmin = (req, res, next) => {
    if (!req.user || !MANAGEMENT_ROLES.has(req.user.role)) return res.status(403).render('error', { title: '无权访问', message: '此操作仅限开发者、管理员或代理人。' });
    if (req.user.must_change_password) return res.redirect('/change-password');
    next();
  };
  const isManager = user => !!user && MANAGEMENT_ROLES.has(user.role);
  const canAssignRole = (actor, role) => role in ROLE_RANK && (actor.role === 'developer' || ROLE_RANK[role] <= ROLE_RANK[actor.role]);
  const validatePasswordForRole = (role, password) => role === 'developer'
    ? (typeof password === 'string' && password.length >= 16 ? null : '开发者密码至少需要 16 个字符')
    : MANAGEMENT_ROLES.has(role) ? validateAdminPassword(password) : validatePassword(password);
  const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  const postImageFiles = req => (req.files || []).filter(file => file.fieldname === 'images');
  const loadBoards = userId => db.prepare(`SELECT b.*, COUNT(CASE WHEN p.status='published' THEN 1 END) post_count,
    CASE WHEN b.slug='announcements' AND ? > 0 THEN (SELECT COUNT(*) FROM posts up LEFT JOIN post_reads r ON r.post_id=up.id AND r.user_id=? WHERE up.board_id=b.id AND up.status='published' AND r.post_id IS NULL) ELSE 0 END unread_count
    FROM boards b LEFT JOIN posts p ON p.board_id=b.id WHERE b.active=1 GROUP BY b.id ORDER BY b.sort_order`).all(userId || 0, userId || 0);

  // ===== 公共浏览页面 =====
  // GET /：查询启用板块和最近 8 篇帖子，然后渲染首页。
  app.get('/', (req, res) => {
    const boards = loadBoards(req.user?.id);
    const posts = db.prepare(`SELECT p.*, b.name board_name, u.display_name author_name, (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='published') comment_count, (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) like_count FROM posts p JOIN boards b ON b.id=p.board_id JOIN users u ON u.id=p.author_id WHERE b.active=1 AND p.status='published' ORDER BY p.created_at DESC LIMIT 8`).all();
    res.render('home', { title: '首页', boards, posts });
  });
  // GET /boards：显示全部启用板块和各板块帖子数。
  app.get('/boards', (req, res) => {
    const boards = loadBoards(req.user?.id);
    res.render('boards', { title: '板块列表', boards });
  });
  // GET /boards/:slug：冒号表示动态参数，例如 /boards/discussion。
  app.get('/boards/:slug', (req, res) => {
    const board = db.prepare('SELECT * FROM boards WHERE slug=? AND active=1').get(req.params.slug);
    if (!board) return res.status(404).render('error', { title: '板块不存在', message: '该板块不存在或已停用。' });
    const posts = db.prepare(`SELECT p.*,u.display_name author_name,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id AND c.status='published') comment_count,(SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) like_count,
      CASE WHEN ? > 0 AND NOT EXISTS(SELECT 1 FROM post_reads r WHERE r.post_id=p.id AND r.user_id=?) THEN 1 ELSE 0 END unread
      FROM posts p JOIN users u ON u.id=p.author_id WHERE p.board_id=? AND p.status='published' ORDER BY p.created_at DESC`).all(req.user?.id || 0, req.user?.id || 0, board.id);
    const canPostToBoard = !!req.user && (isManager(req.user) || board.slug === 'discussion');
    res.render('board', { title: board.name, board, posts, canPostToBoard });
  });
  // GET /posts/new：打开发帖表单；普通成员只会拿到“讨论”板块。
  app.get('/posts/new', requireLogin, (req, res) => {
    const boards = db.prepare('SELECT * FROM boards WHERE active=1 ORDER BY sort_order').all().filter(b => isManager(req.user) || b.slug === 'discussion');
    res.render('post-form', { title: '发布帖子', boards, post: null, images: [] });
  });
  // GET /posts/:id：显示帖子、已公开评论、图片和当前用户的点赞状态。
  app.get('/posts/:id', (req, res) => {
    const post = db.prepare(`SELECT p.*,b.name board_name,b.slug board_slug,u.display_name author_name,(SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) like_count FROM posts p JOIN boards b ON b.id=p.board_id JOIN users u ON u.id=p.author_id WHERE p.id=? AND b.active=1 AND (p.status='published' OR p.author_id=? OR ?=1)`).get(req.params.id, req.user?.id || 0, isManager(req.user) ? 1 : 0);
    if (!post) return res.status(404).render('error', { title: '帖子不存在', message: '没有找到该帖子。' });
    if (req.user && post.board_slug === 'announcements' && post.status === 'published') db.prepare('INSERT OR IGNORE INTO post_reads(user_id,post_id) VALUES(?,?)').run(req.user.id, post.id);
    const comments = db.prepare(`SELECT c.*,u.display_name author_name,u.role author_role,u.display_label author_label FROM comments c JOIN users u ON u.id=c.author_id WHERE c.post_id=? AND c.status='published' ORDER BY c.created_at ASC,c.id ASC`).all(post.id);
    const images = db.prepare('SELECT * FROM post_images WHERE post_id=? ORDER BY id').all(post.id);
    const liked = req.user ? !!db.prepare('SELECT 1 FROM likes WHERE post_id=? AND user_id=?').get(post.id, req.user.id) : false;
    res.render('post', { title: post.title, post, comments, images, liked });
  });

  // ===== 登录与密码 =====
  // 已登录用户访问登录页时直接返回首页。
  app.get('/login', (req, res) => req.user ? res.redirect('/') : res.render('login', { title: '登录' }));
  // POST /login：验证编号、密码和账号状态；成功后重新生成会话以防会话固定攻击。
  app.post('/login', async (req, res) => {
    const memberNo = clean(req.body.member_no, 40);
    const user = db.prepare('SELECT * FROM users WHERE member_no=? COLLATE NOCASE').get(memberNo);
    if (!user || !(await verifyPassword(String(req.body.password || ''), user.password_hash))) { flash(req, 'error', '成员编号或密码错误'); return res.redirect('/login'); }
    if (user.status !== 'active') { flash(req, 'error', '账号已停用，请联系管理员'); return res.redirect('/login'); }
    req.session.regenerate(err => {
      if (err) return res.status(500).render('error', { title: '登录失败', message: '会话创建失败，请重试。' });
      req.session.userId = user.id; req.session.csrfToken = crypto.randomBytes(24).toString('hex');
      res.redirect(user.role !== 'developer' && user.must_change_password ? '/change-password' : '/');
    });
  });
  // 退出时彻底销毁服务端会话。
  app.post('/logout', requireLogin, (req, res) => req.session.destroy(() => res.redirect('/')));
  app.get('/change-password', requireLogin, (req, res) => res.render('change-password', { title: '修改密码' }));
  // 修改密码：先验证旧密码，再根据角色执行不同的新密码规则。
  app.post('/change-password', requireLogin, async (req, res) => {
    const full = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!(await verifyPassword(String(req.body.current_password || ''), full.password_hash))) { flash(req, 'error', '当前密码不正确'); return res.redirect('/change-password'); }
    const error = validatePasswordForRole(req.user.role, req.body.new_password);
    if (error) { flash(req, 'error', error); return res.redirect('/change-password'); }
    if (req.body.new_password !== req.body.confirm_password) { flash(req, 'error', '两次输入的新密码不一致'); return res.redirect('/change-password'); }
    db.prepare('UPDATE users SET password_hash=?,must_change_password=0,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(await hashPassword(req.body.new_password), req.user.id);
    flash(req, 'success', '密码已更新'); res.redirect('/');
  });

  // ===== 帖子管理 =====
  // 创建帖子：服务器再次检查板块权限，不能只依靠页面隐藏选项。
  app.post('/posts', requireLogin, (req, res) => {
    const board = db.prepare('SELECT * FROM boards WHERE id=? AND active=1').get(req.body.board_id);
    if (!board || (!isManager(req.user) && board.slug !== 'discussion')) return res.status(403).render('error', { title: '不能发帖', message: '普通成员只能在“讨论”板块发帖。' });
    const title = clean(req.body.title, 120), subtitle = clean(req.body.subtitle, 120), description = clean(req.body.description, 500), body = clean(req.body.body, 10000);
    if (title.length < 2 || body.length < 2) { flash(req, 'error', '标题和正文均至少需要 2 个字符'); return res.redirect('/posts/new'); }
    if (!postImagesEnabled && (req.files || []).length) { flash(req, 'error', '帖子图片功能当前未启用'); return res.redirect('/posts/new'); }
    const status = req.user.role === 'unverified' ? 'pending' : 'published';
    const result = db.prepare('INSERT INTO posts(board_id,author_id,title,subtitle,description,body,status) VALUES(?,?,?,?,?,?,?)').run(board.id, req.user.id, title, subtitle, description, body, status);
    const files = postImageFiles(req);
    if ((req.files || []).length !== files.length) { db.prepare('DELETE FROM posts WHERE id=?').run(result.lastInsertRowid); flash(req, 'error', '上传字段不正确'); return res.redirect('/posts/new'); }
    try { savePostImages(db, uploadDir, Number(result.lastInsertRowid), files); }
    catch (error) { db.prepare('DELETE FROM posts WHERE id=?').run(result.lastInsertRowid); flash(req, 'error', error.message); return res.redirect('/posts/new'); }
    if (status === 'pending') flash(req, 'success', '内容已提交，管理员审核通过后会公开显示');
    res.redirect(`/posts/${result.lastInsertRowid}`);
  });
  // 打开编辑页：普通成员只能编辑自己的讨论帖，管理员可以编辑全部帖子。
  app.get('/posts/:id/edit', requireLogin, (req, res) => {
    const post = db.prepare('SELECT p.*,b.slug board_slug FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.id=?').get(req.params.id);
    if (!post) return res.status(404).render('error', { title: '帖子不存在', message: '没有找到该帖子。' });
    if (!isManager(req.user) && (post.author_id !== req.user.id || post.board_slug !== 'discussion')) return res.status(403).render('error', { title: '无权编辑', message: '普通成员只能管理自己的讨论帖。' });
    const boards = db.prepare('SELECT * FROM boards WHERE active=1 ORDER BY sort_order').all().filter(b => isManager(req.user) || b.slug === 'discussion');
    const images = db.prepare('SELECT * FROM post_images WHERE post_id=? ORDER BY id').all(post.id);
    res.render('post-form', { title: '编辑帖子', boards, post, images });
  });
  // 保存编辑：重新检查归属、板块、内容长度和图片数量。
  app.post('/posts/:id/edit', requireLogin, (req, res) => {
    const post = db.prepare('SELECT p.*,b.slug board_slug FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.id=?').get(req.params.id);
    if (!post || (!isManager(req.user) && (post.author_id !== req.user.id || post.board_slug !== 'discussion'))) return res.status(403).render('error', { title: '无权编辑', message: '普通成员只能管理自己的讨论帖。' });
    const board = db.prepare('SELECT * FROM boards WHERE id=? AND active=1').get(req.body.board_id);
    if (!board || (!isManager(req.user) && board.slug !== 'discussion')) return res.status(403).render('error', { title: '不能修改', message: '板块权限不符合要求。' });
    const title = clean(req.body.title, 120), subtitle = clean(req.body.subtitle, 120), description = clean(req.body.description, 500), body = clean(req.body.body, 10000);
    if (title.length < 2 || body.length < 2) { flash(req, 'error', '标题和正文均至少需要 2 个字符'); return res.redirect(`/posts/${post.id}/edit`); }
    if (!postImagesEnabled && (req.files || []).length) { flash(req, 'error', '帖子图片功能当前未启用'); return res.redirect(`/posts/${post.id}/edit`); }
    const files = postImageFiles(req);
    if ((req.files || []).length !== files.length) { flash(req, 'error', '上传字段不正确'); return res.redirect(`/posts/${post.id}/edit`); }
    const imageCount = db.prepare('SELECT COUNT(*) count FROM post_images WHERE post_id=?').get(post.id).count;
    if (imageCount + files.length > 6) { flash(req, 'error', '每篇帖子最多保留 6 张图片，请先删除已有图片'); return res.redirect(`/posts/${post.id}/edit`); }
    try { savePostImages(db, uploadDir, post.id, files); }
    catch (error) { flash(req, 'error', error.message); return res.redirect(`/posts/${post.id}/edit`); }
    db.prepare("UPDATE posts SET board_id=?,title=?,subtitle=?,description=?,body=?,status=CASE WHEN ?='unverified' THEN 'pending' ELSE status END,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(board.id, title, subtitle, description, body, req.user.role, post.id); res.redirect(`/posts/${post.id}`);
  });
  // 删除单张图片。图片功能默认关闭，因此通常不会进入这里。
  app.post('/posts/:postId/images/:imageId/delete', requireLogin, (req, res) => {
    if (!postImagesEnabled) return res.status(404).render('error', { title: '功能未启用', message: '帖子图片功能当前未启用。' });
    const post = db.prepare('SELECT p.*,b.slug board_slug FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.id=?').get(req.params.postId);
    if (!post || (!isManager(req.user) && (post.author_id !== req.user.id || post.board_slug !== 'discussion'))) return res.status(403).render('error', { title: '无权删除', message: '普通成员只能管理自己的讨论帖图片。' });
    const item = db.prepare('SELECT * FROM post_images WHERE id=? AND post_id=?').get(req.params.imageId, post.id);
    if (!item) { flash(req, 'error', '图片不存在'); return res.redirect(`/posts/${post.id}/edit`); }
    db.prepare('DELETE FROM post_images WHERE id=?').run(item.id);
    removeImageFile(uploadDir, item.filename);
    flash(req, 'success', '图片已删除'); res.redirect(`/posts/${post.id}/edit`);
  });
  // 删除帖子时，数据库级联删除评论、点赞和图片记录，并清理磁盘图片文件。
  app.post('/posts/:id/delete', requireLogin, (req, res) => {
    const post = db.prepare('SELECT p.*,b.slug board_slug FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.id=?').get(req.params.id);
    if (!post || (!isManager(req.user) && (post.author_id !== req.user.id || post.board_slug !== 'discussion'))) return res.status(403).render('error', { title: '无权删除', message: '普通成员只能管理自己的讨论帖。' });
    const files = db.prepare('SELECT filename FROM post_images WHERE post_id=?').all(post.id);
    db.prepare('DELETE FROM posts WHERE id=?').run(post.id);
    files.forEach(item => removeImageFile(uploadDir, item.filename));
    flash(req, 'success', '帖子已删除'); res.redirect('/boards');
  });
  // ===== 评论与点赞 =====
  // 公告评论先进入 pending，其他板块评论直接 published。
  app.post('/posts/:id/comments', requireLogin, (req, res) => {
    const post = db.prepare('SELECT p.id,b.slug board_slug FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.id=? AND b.active=1').get(req.params.id);
    const body = clean(req.body.body, 2000);
    if (!post || body.length < 1) { flash(req, 'error', '评论不能为空'); return res.redirect(`/posts/${req.params.id}`); }
    const status = post.board_slug === 'announcements' || req.user.role === 'unverified' ? 'pending' : 'published';
    db.prepare('INSERT INTO comments(post_id,author_id,body,status) VALUES(?,?,?,?)').run(post.id, req.user.id, body, status);
    if (status === 'pending') flash(req, 'success', '评论已提交，管理员审核通过后会公开显示');
    res.redirect(`/posts/${post.id}#comments`);
  });
  // 评论作者能删除自己的评论，管理员能删除任意评论。
  app.post('/comments/:id/delete', requireLogin, (req, res) => {
    const comment = db.prepare('SELECT * FROM comments WHERE id=?').get(req.params.id);
    if (!comment || (!isManager(req.user) && comment.author_id !== req.user.id)) return res.status(403).render('error', { title: '无权删除', message: '你只能删除自己的评论。' });
    db.prepare('DELETE FROM comments WHERE id=?').run(comment.id); res.redirect(`/posts/${comment.post_id}#comments`);
  });
  // 点赞是“切换”操作：已有记录就删除，没有记录就新增。
  app.post('/posts/:id/like', requireLogin, (req, res) => {
    if (!db.prepare('SELECT 1 FROM posts WHERE id=?').get(req.params.id)) return res.status(404).json({ error: '帖子不存在' });
    const old = db.prepare('SELECT 1 FROM likes WHERE post_id=? AND user_id=?').get(req.params.id, req.user.id);
    if (old) db.prepare('DELETE FROM likes WHERE post_id=? AND user_id=?').run(req.params.id, req.user.id);
    else db.prepare('INSERT INTO likes(post_id,user_id) VALUES(?,?)').run(req.params.id, req.user.id);
    const count = db.prepare('SELECT COUNT(*) count FROM likes WHERE post_id=?').get(req.params.id).count;
    if (req.accepts('json') && !req.accepts('html')) return res.json({ liked: !old, count });
    res.redirect(`/posts/${req.params.id}`);
  });

  // ===== 管理后台 =====
  // 后台首页只统计数量；requireAdmin 会阻止普通成员进入。
  app.get('/admin', requireAdmin, (req, res) => {
    const stats = { users: db.prepare('SELECT COUNT(*) n FROM users').get().n, posts: db.prepare('SELECT COUNT(*) n FROM posts').get().n, comments: db.prepare('SELECT COUNT(*) n FROM comments').get().n };
    res.render('admin/index', { title: '管理后台', stats });
  });
  // 成员管理列表及创建账号。
  app.get('/admin/users', requireAdmin, (req, res) => res.render('admin/users', { title: '成员管理', users: db.prepare('SELECT u.id,u.member_no,u.display_name,u.role,u.display_label,u.parent_user_id,u.status,u.must_change_password,u.created_at,p.display_name parent_name FROM users u LEFT JOIN users p ON p.id=u.parent_user_id ORDER BY u.id DESC').all(), verifiedMembers: db.prepare("SELECT id,member_no,display_name FROM users WHERE role='verified_member' AND status='active' ORDER BY display_name").all(), assignableRoles: Object.keys(ROLE_RANK).filter(role => canAssignRole(req.user, role)), roleRanks: ROLE_RANK }));
  app.post('/admin/users', requireAdmin, async (req, res) => {
    const memberNo = clean(req.body.member_no, 40), name = clean(req.body.display_name, 40), password = String(req.body.password || '');
    const role = String(req.body.role || 'unverified');
    if (!canAssignRole(req.user, role)) { flash(req, 'error', '不能创建同级或更高层级的账号'); return res.redirect('/admin/users'); }
    const parentUserId = role === 'alumni' ? Number(req.body.parent_user_id) : null;
    if (role === 'alumni' && !db.prepare("SELECT 1 FROM users WHERE id=? AND role='verified_member' AND status='active'").get(parentUserId)) { flash(req, 'error', '校友必须挂靠在有效的官方认证成员之下'); return res.redirect('/admin/users'); }
    const error = validatePasswordForRole(role, password);
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(memberNo) || name.length < 1 || error) { flash(req, 'error', error || '成员编号仅可包含字母、数字、下划线和连字符'); return res.redirect('/admin/users'); }
    try { db.prepare('INSERT INTO users(member_no,display_name,password_hash,role,parent_user_id,must_change_password) VALUES(?,?,?,?,?,?)').run(memberNo, name, await hashPassword(password), role, parentUserId, role === 'developer' ? 0 : 1); flash(req, 'success', role === 'developer' ? '开发者账号已创建' : '成员已创建，首次登录必须修改密码'); }
    catch { flash(req, 'error', '成员编号已存在'); }
    res.redirect('/admin/users');
  });
  // 停用/恢复账号。管理员不能停用自己，避免把自己锁在后台外。
  app.post('/admin/users/:id/status', requireAdmin, (req, res) => {
    const target = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!target || target.id === req.user.id || (req.user.role !== 'developer' && ROLE_RANK[target.role] > ROLE_RANK[req.user.role])) { flash(req, 'error', '不能停用当前账号或更高层级账号'); return res.redirect('/admin/users'); }
    db.prepare('UPDATE users SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(target.status === 'active' ? 'disabled' : 'active', target.id); res.redirect('/admin/users');
  });
  // 调整角色；角色变化后强制成员按新角色规则修改密码。
  app.post('/admin/users/:id/role', requireAdmin, (req, res) => {
    const target = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!target || target.id === req.user.id) { flash(req, 'error', '不能修改当前登录账号的角色'); return res.redirect('/admin/users'); }
    const role = String(req.body.role || 'unverified');
    if ((req.user.role !== 'developer' && ROLE_RANK[target.role] > ROLE_RANK[req.user.role]) || !canAssignRole(req.user, role)) { flash(req, 'error', '不能调整更高层级账号'); return res.redirect('/admin/users'); }
    const parentUserId = role === 'alumni' ? Number(req.body.parent_user_id) : null;
    if (role === 'alumni' && !db.prepare("SELECT 1 FROM users WHERE id=? AND role='verified_member' AND status='active'").get(parentUserId)) { flash(req, 'error', '校友必须挂靠在有效的官方认证成员之下'); return res.redirect('/admin/users'); }
    const mustChangePassword = role === 'developer' ? 0 : (role !== target.role ? 1 : target.must_change_password);
    db.prepare('UPDATE users SET role=?,parent_user_id=?,must_change_password=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(role, parentUserId, mustChangePassword, target.id);
    if (role !== target.role) flash(req, 'success', '角色已调整；该成员下次登录必须按新角色规则修改密码');
    res.redirect('/admin/users');
  });
  // 高层级管理账号可为严格低于自身层级的账号设置评论外显标签；留空恢复默认账号类型。
  app.post('/admin/users/:id/label', requireAdmin, (req, res) => {
    const target = db.prepare('SELECT id,role FROM users WHERE id=?').get(req.params.id);
    if (!target || ROLE_RANK[target.role] >= ROLE_RANK[req.user.role]) { flash(req, 'error', '只能修改低层级账号的外显标签'); return res.redirect('/admin/users'); }
    const label = clean(req.body.display_label, 20);
    db.prepare('UPDATE users SET display_label=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(label || null, target.id);
    flash(req, 'success', label ? '外显标签已更新' : '已恢复默认账号类型标签');
    res.redirect('/admin/users');
  });
  // 重置密码后把 must_change_password 设为 1，用户下次登录必须改密。
  app.post('/admin/users/:id/reset-password', requireAdmin, async (req, res) => {
    const target = db.prepare('SELECT role FROM users WHERE id=?').get(req.params.id);
    if (!target) { flash(req, 'error', '成员不存在'); return res.redirect('/admin/users'); }
    if (req.user.role !== 'developer' && ROLE_RANK[target.role] > ROLE_RANK[req.user.role]) { flash(req, 'error', '不能重置更高层级账号的密码'); return res.redirect('/admin/users'); }
    const error = validatePasswordForRole(target.role, req.body.password);
    if (error) { flash(req, 'error', error); return res.redirect('/admin/users'); }
    db.prepare('UPDATE users SET password_hash=?,must_change_password=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(await hashPassword(req.body.password), target.role === 'developer' ? 0 : 1, req.params.id); flash(req, 'success', target.role === 'developer' ? '开发者密码已重置' : '密码已重置，该成员下次登录必须修改密码'); res.redirect('/admin/users');
  });
  // 内容管理同时列出帖子和最近 100 条评论。
  app.get('/admin/content', requireAdmin, (req, res) => res.render('admin/content', { title: '内容管理', posts: db.prepare(`SELECT p.*,b.name board_name,u.display_name author_name FROM posts p JOIN boards b ON b.id=p.board_id JOIN users u ON u.id=p.author_id ORDER BY p.created_at DESC`).all(), comments: db.prepare(`SELECT c.*,u.display_name author_name,p.title post_title FROM comments c JOIN users u ON u.id=c.author_id JOIN posts p ON p.id=c.post_id ORDER BY c.created_at DESC LIMIT 100`).all() }));
  app.post('/admin/posts/:id/approve', requireAdmin, (req, res) => {
    const result = db.prepare("UPDATE posts SET status='published',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(req.params.id);
    flash(req, result.changes ? 'success' : 'error', result.changes ? '帖子已审核通过并公开显示' : '帖子不存在或已处理');
    res.redirect('/admin/content');
  });
  // 管理员通过公告评论后，将状态从 pending 改为 published。
  app.post('/admin/comments/:id/approve', requireAdmin, (req, res) => {
    const result = db.prepare("UPDATE comments SET status='published' WHERE id=? AND status='pending'").run(req.params.id);
    flash(req, result.changes ? 'success' : 'error', result.changes ? '评论已审核通过并公开显示' : '评论不存在或已处理');
    res.redirect('/admin/content');
  });
  // 板块管理：修改显示名称、简介、顺序和启用状态。
  app.get('/admin/boards', requireAdmin, (req, res) => res.render('admin/boards', { title: '板块管理', boards: db.prepare('SELECT * FROM boards ORDER BY sort_order').all() }));
  app.post('/admin/boards', requireAdmin, (req, res) => {
    if (req.user.role !== 'developer') return res.status(403).render('error', { title: '无权新建板块', message: '只有开发者可以新建板块。' });
    const slug = clean(req.body.slug, 50).toLowerCase(), name = clean(req.body.name, 40), description = clean(req.body.description, 200), sort = Number.parseInt(req.body.sort_order, 10);
    if (!/^[a-z0-9-]{2,50}$/.test(slug) || !name) { flash(req, 'error', '板块标识仅可使用小写字母、数字和连字符，且名称不能为空'); return res.redirect('/admin/boards'); }
    try { db.prepare('INSERT INTO boards(slug,name,description,sort_order) VALUES(?,?,?,?)').run(slug, name, description, Number.isFinite(sort) ? sort : 0); flash(req, 'success', '板块已创建'); }
    catch { flash(req, 'error', '板块标识或名称已存在'); }
    res.redirect('/admin/boards');
  });
  app.post('/admin/boards/:id', requireAdmin, (req, res) => {
    const name = clean(req.body.name, 40), description = clean(req.body.description, 200), sort = Number.parseInt(req.body.sort_order, 10);
    if (!name) { flash(req, 'error', '板块名称不能为空'); return res.redirect('/admin/boards'); }
    db.prepare('UPDATE boards SET name=?,description=?,sort_order=?,active=? WHERE id=?').run(name, description, Number.isFinite(sort) ? sort : 0, req.body.active === '1' ? 1 : 0, req.params.id); res.redirect('/admin/boards');
  });

  // 所有正常路由之后仍未匹配，就显示 404；最后一个中间件统一处理程序错误。
  app.use((req, res) => res.status(404).render('error', { title: '页面不存在', message: '没有找到你访问的页面。' }));
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? '单张图片不能超过 5MB' : err.code === 'LIMIT_FILE_COUNT' ? '每次最多上传 6 张图片' : '图片上传失败，请检查文件后重试';
      return res.status(400).render('error', { title: '图片上传失败', message });
    }
    console.error(err); res.status(500).render('error', { title: '服务器错误', message: '操作未能完成，请稍后重试。' });
  });
  return app;
}

module.exports = { createApp };
