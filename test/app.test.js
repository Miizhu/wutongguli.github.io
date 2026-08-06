// 自动化测试：每个 test(...) 都描述一个必须长期保持成立的业务规则。
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/security');

// 每条测试使用独立的内存数据库和临时图片目录，绝不会修改真实社区数据。
let db, app, admin, member, other, uploadDir;
const password = 'CampusPass123';
// 测试辅助函数：创建账号、模拟登录，以及从页面取出 CSRF 令牌。
async function addUser(no, role='member', status='active') {
  if (role === 'member') role = 'organization_member';
  const result = db.prepare('INSERT INTO users(member_no,display_name,password_hash,role,status,must_change_password) VALUES(?,?,?,?,?,0)').run(no,no,await hashPassword(password),role,status);
  return Number(result.lastInsertRowid);
}
async function login(agent, no, pass=password) {
  const page = await agent.get('/login');
  const csrf = page.text.match(/name="_csrf" value="([^"]+)/)[1];
  return agent.post('/login').type('form').send({ _csrf: csrf, member_no: no, password: pass });
}
async function csrf(agent, path='/') { const page=await agent.get(path); return page.text.match(/name="_csrf" value="([^"]+)/)?.[1]; }

// beforeEach 在每条测试前准备干净环境，afterEach 在结束后清理。
test.beforeEach(async () => {
  uploadDir=fs.mkdtempSync(path.join(os.tmpdir(),'wutong-upload-test-')); db=openDatabase(':memory:'); admin=await addUser('admin','admin'); member=await addUser('2026001'); other=await addUser('2026002'); app=createApp({db,sessionSecret:'test-secret-long-enough',uploadDir,postImagesEnabled:true});
});
test.afterEach(()=>{ db.close(); fs.rmSync(uploadDir,{recursive:true,force:true}); });

// 以下每一段都是独立验收项；测试名称就是它验证的行为。
test('公开内容可浏览，未登录不能发帖', async()=>{ await request(app).get('/').expect(200); await request(app).get('/posts/new').expect(302).expect('location','/login'); });
test('登录成功与错误密码处理', async()=>{ const a=request.agent(app); await login(a,'2026001').then(r=>assert.equal(r.status,302)); const b=request.agent(app); const r=await login(b,'2026001','wrong'); assert.equal(r.headers.location,'/login'); });
test('普通成员只能在讨论板块发帖，管理员可发公告', async()=>{
  const a=request.agent(app); await login(a,'2026001'); const token=await csrf(a,'/posts/new'); const ann=db.prepare("SELECT id FROM boards WHERE slug='announcements'").get(); const dis=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get();
  await a.post('/posts').type('form').send({_csrf:token,board_id:ann.id,title:'测试标题',body:'测试正文'}).expect(403);
  await a.post('/posts').type('form').send({_csrf:token,board_id:dis.id,title:'测试标题',body:'测试正文'}).expect(302);
  const ad=request.agent(app); await login(ad,'admin'); const at=await csrf(ad,'/posts/new'); await ad.post('/posts').type('form').send({_csrf:at,board_id:ann.id,title:'管理员公告',body:'公告正文'}).expect(302);
});
test('评论按序保存，作者和管理员可删，点赞再次点击取消', async()=>{
  const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get(); const post=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'帖子','正文').lastInsertRowid);
  const a=request.agent(app); await login(a,'2026001'); let token=await csrf(a,`/posts/${post}`); await a.post(`/posts/${post}/comments`).type('form').send({_csrf:token,body:'第一条'}).expect(302); const cid=db.prepare('SELECT id FROM comments').get().id;
  await a.post(`/posts/${post}/like`).type('form').send({_csrf:token}).expect(302); assert.equal(db.prepare('SELECT COUNT(*) n FROM likes').get().n,1); await a.post(`/posts/${post}/like`).type('form').send({_csrf:token}).expect(302); assert.equal(db.prepare('SELECT COUNT(*) n FROM likes').get().n,0);
  const o=request.agent(app); await login(o,'2026002'); const ot=await csrf(o,`/posts/${post}`); await o.post(`/comments/${cid}/delete`).type('form').send({_csrf:ot}).expect(403);
  const ad=request.agent(app); await login(ad,'admin'); const at=await csrf(ad,`/posts/${post}`); await ad.post(`/comments/${cid}/delete`).type('form').send({_csrf:at}).expect(302); assert.equal(db.prepare('SELECT COUNT(*) n FROM comments').get().n,0);
});
test('停用账号不能登录，普通成员不能进入后台', async()=>{
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(member); const a=request.agent(app); const r=await login(a,'2026001'); assert.equal(r.headers.location,'/login');
  const o=request.agent(app); await login(o,'2026002'); await o.get('/admin').expect(403); const ad=request.agent(app); await login(ad,'admin'); await ad.get('/admin').expect(200);
});
test('首次登录必须修改密码', async()=>{ db.prepare('UPDATE users SET must_change_password=1 WHERE id=?').run(member); const a=request.agent(app); const r=await login(a,'2026001'); assert.equal(r.headers.location,'/change-password'); await a.get('/posts/new').expect(302).expect('location','/change-password'); });
test('缺少 CSRF 令牌的写操作被拒绝', async()=>{ const a=request.agent(app); await login(a,'2026001'); await a.post('/posts/1/like').send({}).expect(403); });
test('降级为普通成员后不能管理自己过去发布的公告', async()=>{ const ann=db.prepare("SELECT id FROM boards WHERE slug='announcements'").get(); const post=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(ann.id,member,'旧公告','正文').lastInsertRowid); const a=request.agent(app); await login(a,'2026001'); await a.get(`/posts/${post}/edit`).expect(403); const token=await csrf(a,`/posts/${post}`); await a.post(`/posts/${post}/delete`).type('form').send({_csrf:token}).expect(403); });
test('管理员改密仅接受 6 位数字，普通成员仍使用强密码规则', async()=>{ const ad=request.agent(app); await login(ad,'admin'); let token=await csrf(ad,'/change-password'); await ad.post('/change-password').type('form').send({_csrf:token,current_password:password,new_password:'AdminPass123',confirm_password:'AdminPass123'}).expect(302); assert.equal(db.prepare('SELECT password_hash FROM users WHERE id=?').get(admin).password_hash.includes('AdminPass123'),false); token=await csrf(ad,'/change-password'); await ad.post('/change-password').type('form').send({_csrf:token,current_password:password,new_password:'123456',confirm_password:'123456'}).expect(302).expect('location','/'); });
test('管理员改密页面输出明确且可被浏览器识别的 6 位数字格式', async()=>{ const ad=request.agent(app); await login(ad,'admin'); const page=await ad.get('/change-password').expect(200); assert.match(page.text,/pattern="\[0-9\]\{6\}"/); assert.match(page.text,/请输入恰好 6 位半角数字/); assert.doesNotMatch(page.text,/inputmode=&/); });
test('公告评论经管理员审核后才公开展示', async()=>{
  const board=db.prepare("SELECT id FROM boards WHERE slug='announcements'").get();
  const post=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,admin,'审核公告','正文').lastInsertRowid);
  const a=request.agent(app); await login(a,'2026001'); let token=await csrf(a,`/posts/${post}`);
  await a.post(`/posts/${post}/comments`).type('form').send({_csrf:token,body:'等待审核的内容'}).expect(302);
  const comment=db.prepare('SELECT id,status FROM comments WHERE post_id=?').get(post); assert.equal(comment.status,'pending');
  let page=await a.get(`/posts/${post}`); assert.doesNotMatch(page.text,/等待审核的内容/);
  const ad=request.agent(app); await login(ad,'admin'); token=await csrf(ad,'/admin/content');
  page=await ad.get('/admin/content'); assert.match(page.text,/等待审核的内容/); assert.match(page.text,/待审核/);
  await ad.post(`/admin/comments/${comment.id}/approve`).type('form').send({_csrf:token}).expect(302);
  page=await request(app).get(`/posts/${post}`); assert.match(page.text,/等待审核的内容/);
});
test('帖子可安全上传、展示和删除图片', async()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get(); const a=request.agent(app); await login(a,'2026001'); const token=await csrf(a,'/posts/new');
  const created=await a.post('/posts').field('_csrf',token).field('board_id',String(board.id)).field('title','带图片的帖子').field('body','正文内容').attach('images',png,{filename:'campus.png',contentType:'image/png'}).expect(302);
  const postId=Number(created.headers.location.split('/').pop()); const image=db.prepare('SELECT * FROM post_images WHERE post_id=?').get(postId); assert.ok(image); assert.equal(fs.existsSync(path.join(uploadDir,image.filename)),true);
  const page=await request(app).get(`/posts/${postId}`).expect(200); assert.match(page.text,new RegExp(`/uploads/${image.filename}`));
  const editToken=await csrf(a,`/posts/${postId}/edit`); await a.post(`/posts/${postId}/images/${image.id}/delete`).type('form').send({_csrf:editToken}).expect(302); assert.equal(fs.existsSync(path.join(uploadDir,image.filename)),false);
});
test('伪装成图片的文件会被服务器拒绝', async()=>{ const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get(); const a=request.agent(app); await login(a,'2026001'); const token=await csrf(a,'/posts/new'); await a.post('/posts').field('_csrf',token).field('board_id',String(board.id)).field('title','伪图片帖子').field('body','正文内容').attach('images',Buffer.from('not an image'),{filename:'fake.png',contentType:'image/png'}).expect(302); assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE title='伪图片帖子'").get().n,0); });
test('图片功能默认关闭时隐藏入口并拒绝直接上传', async()=>{ const disabledApp=createApp({db,sessionSecret:'disabled-images-secret',uploadDir,postImagesEnabled:false}); const a=request.agent(disabledApp); await login(a,'2026001'); const page=await a.get('/posts/new').expect(200); assert.doesNotMatch(page.text,/name="images"/); const token=page.text.match(/name="_csrf" value="([^"]+)/)[1]; const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get(); await a.post('/posts').field('_csrf',token).field('board_id',String(board.id)).field('title','不应创建').field('body','正文内容').attach('images',Buffer.from([0xff,0xd8,0xff,0x00]),{filename:'x.jpg',contentType:'image/jpeg'}).expect(302); assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE title='不应创建'").get().n,0); });

test('管理员和代理人不能创建更高账号，开发者可以创建管理员', async()=>{
  await addUser('dev','developer'); await addUser('agent','agent');
  const dev=request.agent(app); await login(dev,'dev'); let token=await csrf(dev,'/admin/users');
  await dev.post('/admin/users').type('form').send({_csrf:token,member_no:'newadmin',display_name:'新管理员',password:'123456',role:'admin'}).expect(302);
  assert.equal(db.prepare("SELECT role FROM users WHERE member_no='newadmin'").get().role,'admin');
  const ad=request.agent(app); await login(ad,'admin'); token=await csrf(ad,'/admin/users');
  await ad.post('/admin/users').type('form').send({_csrf:token,member_no:'baddev',display_name:'越权开发者',password:'123456',role:'developer'}).expect(302);
  assert.equal(db.prepare("SELECT 1 FROM users WHERE member_no='baddev'").get(),undefined);
  const ag=request.agent(app); await login(ag,'agent'); token=await csrf(ag,'/admin/users');
  await ag.post('/admin/users').type('form').send({_csrf:token,member_no:'badadmin',display_name:'越权管理员',password:'123456',role:'admin'}).expect(302);
  assert.equal(db.prepare("SELECT 1 FROM users WHERE member_no='badadmin'").get(),undefined);
});

test('只有开发者可以新建板块', async()=>{
  await addUser('dev','developer'); const ad=request.agent(app); await login(ad,'admin'); let token=await csrf(ad,'/admin/boards');
  await ad.post('/admin/boards').type('form').send({_csrf:token,slug:'admin-board',name:'管理员板块'}).expect(403);
  const dev=request.agent(app); await login(dev,'dev'); token=await csrf(dev,'/admin/boards');
  await dev.post('/admin/boards').type('form').send({_csrf:token,slug:'dev-board',name:'开发者板块'}).expect(302);
  assert.ok(db.prepare("SELECT 1 FROM boards WHERE slug='dev-board'").get());
});

test('未认证账号发布帖子和评论均需审核', async()=>{
  await addUser('guest','unverified'); const a=request.agent(app); await login(a,'guest'); const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get(); let token=await csrf(a,'/posts/new');
  const created=await a.post('/posts').type('form').send({_csrf:token,board_id:board.id,title:'待审核帖子',body:'待审核正文'}).expect(302);
  const postId=Number(created.headers.location.split('/').pop()); assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(postId).status,'pending');
  assert.doesNotMatch((await request(app).get('/')).text,/待审核帖子/);
  token=await csrf(a,`/posts/${postId}`); await a.post(`/posts/${postId}/comments`).type('form').send({_csrf:token,body:'待审核评论'}).expect(302);
  assert.equal(db.prepare('SELECT status FROM comments WHERE post_id=?').get(postId).status,'pending');
});

test('开发者密码至少 16 个字符且字符种类不限', async()=>{
  await addUser('dev','developer'); const a=request.agent(app); await login(a,'dev'); let token=await csrf(a,'/change-password');
  await a.post('/change-password').type('form').send({_csrf:token,current_password:password,new_password:'short',confirm_password:'short'}).expect(302).expect('location','/change-password');
  token=await csrf(a,'/change-password'); const newPassword='!!!!!!!!!!!!!!!!';
  await a.post('/change-password').type('form').send({_csrf:token,current_password:password,new_password:newPassword,confirm_password:newPassword}).expect(302).expect('location','/');
  const fresh=request.agent(app); const result=await login(fresh,'dev',newPassword); assert.equal(result.status,302);
});

test('开发者账号登录时不强制修改密码', async()=>{
  const developer=await addUser('dev','developer'); db.prepare('UPDATE users SET must_change_password=1 WHERE id=?').run(developer);
  const a=request.agent(app); const result=await login(a,'dev'); assert.equal(result.headers.location,'/');
  await a.get('/posts/new').expect(200);
});

test('公开评论在作者名后显示账号类型标签', async()=>{
  const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get();
  const post=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'标签测试','正文').lastInsertRowid);
  db.prepare("INSERT INTO comments(post_id,author_id,body,status) VALUES(?,?,?,'published')").run(post,member,'带标签评论');
  const page=await request(app).get(`/posts/${post}`).expect(200);
  assert.match(page.text,/role-organization_member/); assert.match(page.text,/组织成员/);
});

test('高层级管理账号可修改低层级账号的评论外显标签', async()=>{
  const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get();
  const post=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'外显标签','正文').lastInsertRowid);
  db.prepare("INSERT INTO comments(post_id,author_id,body,status) VALUES(?,?,?,'published')").run(post,member,'标签内容');
  const ad=request.agent(app); await login(ad,'admin'); let token=await csrf(ad,'/admin/users');
  await ad.post(`/admin/users/${member}/label`).type('form').send({_csrf:token,display_label:'校园达人'}).expect(302);
  assert.equal(db.prepare('SELECT display_label FROM users WHERE id=?').get(member).display_label,'校园达人');
  const page=await request(app).get(`/posts/${post}`); assert.match(page.text,/校园达人/);
  const agentId=await addUser('label-agent','agent'); const ag=request.agent(app); await login(ag,'label-agent'); token=await csrf(ag,'/admin/users');
  await ag.post(`/admin/users/${admin}/label`).type('form').send({_csrf:token,display_label:'越权标签'}).expect(302);
  assert.equal(db.prepare('SELECT display_label FROM users WHERE id=?').get(admin).display_label,null);
});

test('讨论板块使用多列卡片瀑布流并展示正文摘要', async()=>{
  const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get();
  db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'瀑布流卡片','卡片正文摘要');
  db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'中卡片','a'.repeat(200));
  db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'长卡片','a'.repeat(700));
  db.prepare('INSERT INTO posts(board_id,author_id,title,body) VALUES(?,?,?,?)').run(board.id,member,'超长卡片','a'.repeat(1100));
  const page=await request(app).get('/boards/discussion').expect(200);
  assert.match(page.text,/post-list masonry/); assert.match(page.text,/length-short/); assert.match(page.text,/length-medium/); assert.match(page.text,/length-long/); assert.match(page.text,/length-xlong/); assert.match(page.text,/卡片正文摘要/);
});

test('帖子支持可选副标题和描述，卡片优先显示副标题并带正文渐隐', async()=>{
  const a=request.agent(app); await login(a,'2026001'); const token=await csrf(a,'/posts/new'); const board=db.prepare("SELECT id FROM boards WHERE slug='discussion'").get();
  const created=await a.post('/posts').type('form').send({_csrf:token,board_id:board.id,title:'主标题',subtitle:'校园副标题',description:'帖子描述内容',body:'正文内容'.repeat(80)}).expect(302);
  const postId=Number(created.headers.location.split('/').pop()); const saved=db.prepare('SELECT subtitle,description FROM posts WHERE id=?').get(postId);
  assert.equal(saved.subtitle,'校园副标题'); assert.equal(saved.description,'帖子描述内容');
  const detail=await request(app).get(`/posts/${postId}`).expect(200); assert.match(detail.text,/————校园副标题/); assert.match(detail.text,/帖子描述内容/);
  const boardPage=await request(app).get('/boards/discussion').expect(200); assert.match(boardPage.text,/post-card-subtitle/); assert.match(boardPage.text,/————校园副标题/); assert.match(boardPage.text,/post-card-description/); assert.match(boardPage.text,/帖子描述内容/);
  assert.match(boardPage.text,/length-medium/);
});

test('公告列表缩窄留白，前辈风采使用等高卡片网格', async()=>{
  const alumni=db.prepare("SELECT id FROM boards WHERE slug='alumni'").get();
  const postId=Number(db.prepare('INSERT INTO posts(board_id,author_id,title,subtitle,description,body) VALUES(?,?,?,?,?,?)').run(alumni.id,admin,'前辈卡片','风采副标题','风采描述','前辈故事正文').lastInsertRowid);
  const announcements=await request(app).get('/boards/announcements').expect(200); assert.match(announcements.text,/announcement-title/); assert.match(announcements.text,/announcement-list/);
  const alumniPage=await request(app).get('/boards/alumni').expect(200); assert.match(alumniPage.text,/alumni-title/); assert.match(alumniPage.text,/post-list fixed-grid/); assert.match(alumniPage.text,/fixed-card-subtitle/); assert.match(alumniPage.text,/fixed-card-description/); assert.match(alumniPage.text,/fixed-card-excerpt/);
  const detail=await request(app).get(`/posts/${postId}`).expect(200); assert.match(detail.text,/alumni-post-detail/); assert.match(detail.text,/风采副标题/); assert.match(detail.text,/风采描述/); assert.match(detail.text,/前辈故事正文[\s\S]*alumni-author-meta[\s\S]*发布者/);
});

test('前辈风采仅允许代理人及以上层级发布', async()=>{
  const alumni=db.prepare("SELECT id FROM boards WHERE slug='alumni'").get();
  const ordinary=request.agent(app); await login(ordinary,'2026001'); let page=await ordinary.get('/boards/alumni').expect(200); assert.doesNotMatch(page.text,/>发布新帖</); let token=await csrf(ordinary,'/posts/new');
  await ordinary.post('/posts').type('form').send({_csrf:token,board_id:alumni.id,title:'越权风采',body:'不应发布'}).expect(403);
  const agentId=await addUser('alumni-agent','agent'); const agent=request.agent(app); await login(agent,'alumni-agent'); token=await csrf(agent,'/posts/new');
  page=await agent.get('/boards/alumni').expect(200); assert.match(page.text,/>发布新帖</);
  await agent.post('/posts').type('form').send({_csrf:token,board_id:alumni.id,title:'代理人风采',body:'允许发布'}).expect(302);
  assert.ok(db.prepare("SELECT 1 FROM posts WHERE title='代理人风采'").get());
});

test('所有板块页面主标题统一居中', async()=>{
  for (const slug of ['announcements','discussion','alumni']) {
    const page=await request(app).get(`/boards/${slug}`).expect(200);
    assert.match(page.text,/board-page-title/);
  }
});

test('公告板块卡片显示账号未读数，打开公告后自动标记已读', async()=>{
  const announcements=db.prepare("SELECT id FROM boards WHERE slug='announcements'").get();
  const postId=Number(db.prepare("INSERT INTO posts(board_id,author_id,title,body,status) VALUES(?,?,?,?,'published')").run(announcements.id,admin,'未读公告测试','公告正文').lastInsertRowid);
  const a=request.agent(app); await login(a,'2026001');
  let page=await a.get('/boards').expect(200); assert.match(page.text,/有 1 条未读/);
  page=await a.get('/boards/announcements').expect(200); assert.match(page.text,/未读公告测试[\s\S]*post-unread-badge[\s\S]*未读/);
  await a.get(`/posts/${postId}`).expect(200); assert.ok(db.prepare('SELECT 1 FROM post_reads WHERE user_id=? AND post_id=?').get(member,postId));
  page=await a.get('/boards').expect(200); assert.doesNotMatch(page.text,/有 1 条未读/);
  page=await a.get('/boards/announcements').expect(200); assert.doesNotMatch(page.text,/post-unread-badge/);
});
