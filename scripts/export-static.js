// 将当前公开内容导出为 GitHub Pages 可托管的只读静态快照。
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/app');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'docs');
const app = createApp({ postImagesEnabled: false, sessionSecret: 'static-export-only-not-used-publicly' });
const db = app.locals.db;

function staticHtml(html) {
  return html
    .replace('<main>', '<main><div class="static-notice">当前为 GitHub Pages 只读演示站：可浏览现有内容，登录、发帖、评论、点赞与管理功能将在接入免费动态后端后开放。 <a href="/deployment.html">查看部署说明</a></div>')
    .replaceAll('href="/login"', 'href="/deployment.html"')
    .replaceAll('>成员登录</a>', '>动态功能说明</a>')
    .replaceAll('>登录后点赞与评论</a>', '>查看动态功能说明</a>');
}

function write(relativePath, content) {
  const target = path.join(output, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

async function exportRoute(route, relativePath) {
  const response = await request(app).get(route);
  if (response.status !== 200) throw new Error(`${route} 导出失败：HTTP ${response.status}`);
  write(relativePath, staticHtml(response.text));
}

(async () => {
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output, { recursive: true });
  for (const filename of ['style.css', 'textarea.css', 'app.js']) {
    fs.copyFileSync(path.join(root, 'src', 'public', filename), path.join(output, filename));
  }
  fs.appendFileSync(path.join(output, 'style.css'), '\n.static-notice{max-width:1120px;margin:18px auto 0;padding:12px 18px;border:1px solid #d8c8e1;border-radius:10px;background:#f5edf9;color:#59376b;text-align:center}.static-notice a{text-decoration:underline;font-weight:700}\n', 'utf8');
  write('.nojekyll', '');

  await exportRoute('/', 'index.html');
  await exportRoute('/boards', path.join('boards', 'index.html'));
  const boards = db.prepare("SELECT slug FROM boards WHERE active=1 ORDER BY sort_order").all();
  for (const board of boards) await exportRoute(`/boards/${board.slug}`, path.join('boards', board.slug, 'index.html'));
  const posts = db.prepare("SELECT p.id FROM posts p JOIN boards b ON b.id=p.board_id WHERE p.status='published' AND b.active=1 ORDER BY p.id").all();
  for (const post of posts) await exportRoute(`/posts/${post.id}`, path.join('posts', String(post.id), 'index.html'));

  write('deployment.html', `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>动态功能部署说明｜梧桐故里</title><link rel="stylesheet" href="/style.css"></head><body><header class="site-header"><a class="brand" href="/"><span class="logo-slot">梧</span><span>梧桐故里<small>校园成员社区</small></span></a></header><main><section class="narrow"><div class="form-card"><h1>动态功能部署说明</h1><p>当前 GitHub Pages 版本为零费用只读演示，不收集账号或密码，也不能执行登录、发帖、评论、点赞、审核和成员管理。</p><p>仓库完整保留 Express 与 SQLite 后端接口。后续可选择 Render、Railway、Koyeb 等 Node.js 托管平台运行服务，并接入 Neon、Supabase 等托管 PostgreSQL；也可在支持持久磁盘的平台继续使用 SQLite。</p><p>正式开放动态功能前，需要配置服务端环境变量、持久数据库、HTTPS 会话和备份策略。</p><a class="btn primary" href="/">返回演示站</a></div></section></main></body></html>`);
  write('404.html', `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>页面不存在｜梧桐故里</title><link rel="stylesheet" href="/style.css"></head><body><main><section class="error-page"><h1>页面不存在</h1><p>这是只读演示站，该地址没有对应的静态页面。</p><a class="btn primary" href="/">返回首页</a></section></main></body></html>`);
  console.log(`已导出 ${boards.length} 个板块、${posts.length} 篇公开帖子到 docs/`);
  db.close();
})().catch(error => { console.error(error); if (db.open) db.close(); process.exitCode = 1; });
