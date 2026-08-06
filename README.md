# 梧桐故里

温暖校园风的成员社区第一版。公开内容无需登录即可浏览；互动与后台操作由服务器端进行身份、状态与角色校验。

## 在线演示

- GitHub Pages：<https://miizhu.github.io/>
- 当前版本是零费用只读快照，可查看板块、帖子和公开评论。
- GitHub Pages 不能运行 Node.js、Express 或 SQLite，因此登录、发帖、评论、点赞、审核和成员管理暂不在线开放。
- 本地执行 `npm run export-static` 可将最新公开内容重新导出到 `docs/`，推送后由 GitHub Actions 自动更新演示站。

## 测试账号说明

代码仓库不公开任何现有账号密码，也不提交包含密码哈希的 SQLite 数据库。公开高权限密码会导致任何访客接管网站；未来接入动态后端时，应创建单独的低权限演示账号，并使用服务端机密安全保存管理账号凭据。

当前测试账号名称包括：`代理人test`、`组织成员test`、`官方认证成员test`、`校友test`、`未认证账号test`。这些账号仅存在于本地开发数据库中。

## 零费用与未来动态部署接口

- 当前：GitHub Pages，托管 `docs/` 静态快照，完全免费。
- Node.js 后端可部署到 Render、Railway 或 Koyeb 等平台。
- 持久数据库可迁移到 Neon 或 Supabase PostgreSQL；支持持久磁盘的平台也可继续使用 SQLite。
- 需要配置的接口环境变量保留在 `.env.example`，包括 `PORT`、`SESSION_SECRET`、`DATABASE_PATH`、`NODE_ENV` 和图片开关。

## 技术方案

- Node.js 22+、Express 5、EJS 服务端模板
- SQLite + `better-sqlite3`；数据表和 SQL 约束可平滑迁移至 PostgreSQL/MySQL
- Node.js `scrypt` 加盐密码哈希，不保存或记录明文密码。管理员密码格式固定为 6 位数字；普通成员密码至少 10 位并包含字母和数字
- 响应式 CSS，无前端构建步骤
- 帖子图片代码已保留但默认关闭；设置 `ENABLE_POST_IMAGES=true` 后，可为帖子上传最多 6 张本地图片，每张不超过 5MB

## 初学者本地运行

### 1. 安装准备

安装 [Node.js LTS](https://nodejs.org/)（建议 22 或更高版本）。在项目文件夹打开 PowerShell：

```powershell
npm install
Copy-Item .env.example .env
```

用文本编辑器打开 `.env`，把 `SESSION_SECRET` 改成至少 32 位的随机字符串。可用下面的命令生成：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 2. 首次初始化开发者

开发者拥有最高权限。密码通过当前 PowerShell 进程的环境变量传入，不写进项目文件或日志；开发者密码至少需要 16 个字符，字符种类不限：

```powershell
$env:DEVELOPER_MEMBER_NO='developer'
$env:DEVELOPER_DISPLAY_NAME='网站开发者'
$env:DEVELOPER_PASSWORD=Read-Host '请输入开发者初始密码'
npm run init-developer
Remove-Item Env:DEVELOPER_PASSWORD
```

成员编号和显示名称可以自行修改；省略时分别使用 `developer` 和“网站开发者”。开发者登录后不会被强制修改初始密码，重复执行不会覆盖已有账号。

### 3. 加入可清除的演示内容（可选）

```powershell
npm run seed-demo
```

演示帖标题带有“【演示】”，数据库中也有独立标记。清除命令：

```powershell
npm run clear-demo
```

### 4. 启动与访问

```powershell
npm run dev
```

浏览器访问 <http://localhost:3000>。后台地址为 <http://localhost:3000/admin>。

停止服务：回到运行服务的 PowerShell 窗口，按 `Ctrl+C`。

正式方式启动可使用 `npm start`。默认数据库在 `data/community.db`。图片功能默认关闭；以后启用时，图片保存在 `data/uploads`，备份时必须同时备份数据库和该目录。

## 测试

```powershell
npm test
```

覆盖公开/登录权限、首次改密、板块发帖权限、评论归属与管理员删除、点赞切换与唯一性、账号停用、后台权限和 CSRF 防护。

## 互联网发布前准备清单（本次未部署）

- 选择支持 Node.js 的托管平台，并将数据库迁移至托管 PostgreSQL；通过迁移脚本维护表结构。
- 将 `data/uploads` 迁移到具备访问控制和备份能力的对象存储（例如 S3 兼容服务），不要依赖临时容器磁盘。
- 配置强随机 `SESSION_SECRET`、生产数据库连接等平台机密，绝不提交 `.env`。
- 使用 HTTPS 和反向代理；设置 `NODE_ENV=production`，确认安全 Cookie 生效。
- 将会话存储从默认内存存储换成 Redis 或数据库会话存储，以支持重启和多实例。
- 增加登录速率限制、审计日志、数据库自动备份/恢复演练和监控告警。
- 配置可信域名、代理头、安全响应头策略，并执行依赖安全扫描。
- 在真实生产配置下运行测试，完成数据与隐私合规检查。

## 当前边界

不包含图片上传、公开注册、评论回复、私信或通知。评论为单层并按发布时间正序；公告评论须经管理员在内容管理中审核通过后才公开展示。第一版图标位使用“梧”字占位，品牌采用“梧桐故里”文字标识。
