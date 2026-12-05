import { createFileRoute } from '@tanstack/react-router';
import { PublicPage } from '../../components/PublicPage';
import { loadPublicPage, publicPageHead } from '../../lib/public-route';

// 上游 v3.0.0 把 categories.tsx 挪进 categories/index.tsx（路由 id 从
// '/categories' 变成 '/categories/'）。这一步同时修掉了「分类详情页显示成
// 列表页」的 bug：文件挪进目录后，$slug 不再是本页的子路由，两者是平级
// 路由（见 start/src/routeTree.gen.ts 里两者都挂在 root 下），详情页自然
// 不会被总览页盖住。
//
// 本站原先的修法是在这里渲染 <Outlet/> 并用 useRouterState 判断有没有
// 命中 $slug；上游改成平级路由后那套判断永远命中不到，属于死代码，
// 按上游的做法删掉。
export const Route = createFileRoute('/categories/')({
  loader: ({ preload }) => loadPublicPage({ kind: 'categories' }, preload),
  head: ({ loaderData }) => publicPageHead(loaderData),
  component: CategoriesPage,
});

function CategoriesPage() {
  return <PublicPage data={Route.useLoaderData()} />;
}
