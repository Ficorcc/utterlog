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
  // 只回显请求里真的带着的参数。
  //
  // validateSearch 一旦补出请求里没有的键，路由器就会认为当前 URL 不是
  // 规范形式，把它改写成带这些键的样子 —— 于是 /films 会 307 到
  // /films?page=1&video_type=&year=&region=（四个参数里三个是空值）。
  // 后果是：凭空多一次跳转；sitemap 里收录的 /films 成了一个重定向 URL，
  // 爬虫要多走一跳才拿到真正的那页。
  //
  // 缺省值在取数那一侧兜（空筛选视为不筛、缺页码视为第 1 页），所以这里
  // 不补默认值也不会影响筛选与分页。
  validateSearch: (search: Record<string, unknown>) => {
    const echo: Record<string, unknown> = {};
    if (search.page !== undefined) echo.page = Math.max(1, Number(search.page) || 1);
    if (search.video_type !== undefined) echo.video_type = searchText(search.video_type);
    if (search.year !== undefined) echo.year = searchText(search.year);
    if (search.region !== undefined) echo.region = searchText(search.region);
    return echo;
  },
  loaderDeps: ({ search }) => search,
  loader: ({ deps, preload }) => loadPublicPage({
    kind: 'films',
    page: deps.page as number | undefined,
    videoType: deps.video_type as string | undefined,
    year: deps.year as string | undefined,
    region: deps.region as string | undefined,
  }, preload),
  head: ({ loaderData }) => publicPageHead(loaderData),
  component: FilmsPage,
});

function FilmsPage() {
  return <PublicPage data={Route.useLoaderData()} />;
}
