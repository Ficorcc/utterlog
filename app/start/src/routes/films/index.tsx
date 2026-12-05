import { createFileRoute } from '@tanstack/react-router';
import { PublicPage } from '../../components/PublicPage';
import { loadPublicPage, publicPageHead } from '../../lib/public-route';

function searchText(value: unknown) {
  return typeof value === 'string' ? value : '';
}

// 同 categories/index.tsx：上游 v3.0.0 把 films.tsx 挪进 films/index.tsx，
// $slug 与本页变成平级路由，「影视详情页显示成列表页」的 bug 随之修好，
// 本站原先那套 <Outlet/> + useRouterState 的判断不再需要。
export const Route = createFileRoute('/films/')({
  validateSearch: (search: Record<string, unknown>) => ({
    page: Math.max(1, Number(search.page) || 1),
    video_type: searchText(search.video_type),
    year: searchText(search.year),
    region: searchText(search.region),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps, preload }) => loadPublicPage({
    kind: 'films',
    page: deps.page,
    videoType: deps.video_type,
    year: deps.year,
    region: deps.region,
  }, preload),
  head: ({ loaderData }) => publicPageHead(loaderData),
  component: FilmsPage,
});

function FilmsPage() {
  return <PublicPage data={Route.useLoaderData()} />;
}
