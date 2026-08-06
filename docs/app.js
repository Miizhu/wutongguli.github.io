// 手机端点击“☰”时，切换导航菜单的 open 状态；对应外观在 style.css 的手机媒体查询中。
document.querySelector('.nav-toggle')?.addEventListener('click', () => {
  document.querySelector('.site-header nav').classList.toggle('open');
});

// 带 data-confirm 的删除表单提交前弹出确认框。
// 【可修改】具体提示文字写在各 EJS 页面里的 data-confirm 属性中。
document.querySelectorAll('[data-confirm]').forEach(form => {
  form.addEventListener('submit', event => {
    if (!confirm(form.dataset.confirm)) event.preventDefault();
  });
});
