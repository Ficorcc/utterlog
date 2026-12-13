import Header from './Header';
import Footer from './Footer';

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="blog-shell azure-shell">
      <Header />
      <main className="blog-main azure-main">
        {/* 正文容器是 skip-link 的落点：id 用来对锚点，tabIndex=-1 让
            浏览器把焦点挪进来（否则只是滚动过去，焦点还留在链接上）。
            id 与 StartThemeShell 里的 MAIN_CONTENT_ID 保持一致。 */}
        <div className="azure-frame" id="main-content" tabIndex={-1}>
          {children}
        </div>
        <Footer />
      </main>
    </div>
  );
}
