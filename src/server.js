// 程序启动入口。第一行读取项目根目录的 .env，并且不会覆盖系统中已经存在的同名变量。
require('node:fs').existsSync('.env') && require('node:fs').readFileSync('.env', 'utf8').split(/\r?\n/).forEach(line => { const i=line.indexOf('='); if(i>0 && !process.env[line.slice(0,i)]) process.env[line.slice(0,i)]=line.slice(i+1); });
// 创建应用并监听端口。【可修改】端口优先读取 .env 的 PORT，默认是 3000。
const { createApp } = require('./app');
const port = Number(process.env.PORT) || 3000;
createApp().listen(port, () => console.log(`梧桐故里已启动：http://localhost:${port}`));
