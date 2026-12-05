import { createFileRoute } from '@tanstack/react-router';
import { PublicPage } from '../../components/PublicPage';
import { loadPublicPage, publicPageHead } from '../../lib/public-route';

// 同 categories/index.tsx：上游 v3.0.0 把 tags.tsx 挪进 tags/index.tsx，
// $slug 与本页变成平级路由，「标签详情页显示成列表页」的 bug 随之修好，
// 本站原先那套 <Outlet/> + useRouterState 的判断不再需要。
export const Route = createFileRoute('/tags/')({
  loader: ({ preload }) => loadPublicPage({ kind: 'tags' }, preload),
  head: ({ loaderData }) => publicPageHead(loaderData),
  component: TagsPage,
});

function TagsPage() {
  return <PublicPage data={Route.useLoaderData()} />;
}
