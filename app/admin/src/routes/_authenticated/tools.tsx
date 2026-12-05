import { createFileRoute, redirect } from '@tanstack/react-router';

// 本站把「工具」整页收进「设置 → 工具」子标签，/plugins 同样是重定向
// （见 routes/_authenticated/plugins.tsx）。上游 v3.0.0 把 /tools 改成了
// 带 ?tab= 的独立页，但那套写法要求 Tools 组件是受控的（activeTab /
// onTabChange 由路由驱动），而合并后的 Settings.tsx 仍是以 initialTab
// 的方式把 Tools 挂进去的 —— 两边只能留一种，本站的这套保持不变。
export const Route = createFileRoute('/_authenticated/tools')({
  beforeLoad: () => { throw redirect({ to: '/settings', hash: 'tools', replace: true }); },
});
